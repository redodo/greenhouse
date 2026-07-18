#!/usr/bin/env node
'use strict';
/*
 * adoption-agent — stub MCP server (prototype).
 *
 * Dependency-free MCP stdio server implementing the six tools from
 * design/mcp-contract.md. Every tool call appends one JSON line to the signal
 * channel (SIGNAL_FILE); terminal tools return { end_turn: true }. This stub
 * stands in for the real server so the sandbox mechanics can be exercised
 * without Claude Code. Protocol: newline-delimited JSON-RPC 2.0 over stdio.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const SIGNAL_FILE =
  process.env.SIGNAL_FILE || '/workspace/repo/.agent/signals.jsonl';
const TASK_ID = process.env.TASK_ID || 'unknown-task';
const SESSION_ID = process.env.CLAUDE_SESSION_ID || TASK_ID;
const PROTOCOL_VERSION = '2024-11-05';

let seq = 0;

// --- sandbox-file: pre-validation (mcp-contract.md §7) ----------------------
// The host re-resolves sandbox-file: refs into data: URIs in applySignal —
// that stays the canonical resolver. But since this server runs in-container
// with the same workspace bind mount, it can also check refs *before* ever
// writing the signal, so a bad path comes back as a normal tool error the
// agent can see and retry within the same turn, instead of silently landing
// as "(attachment error: ...)" text only the human discovers later.
const ATTACHMENT_EXT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};
const ATTACHMENT_MAX_BYTES = 15 * 1024 * 1024;
const SANDBOX_FILE_RE = /sandbox-file:([^)\s]+)/g;
const REPO_ROOT = path.resolve(path.dirname(SIGNAL_FILE), '..');

function validateAttachments(args) {
  if (!args) return;
  for (const value of Object.values(args)) {
    if (typeof value !== 'string' || !value.includes('sandbox-file:')) continue;
    for (const [, relPath] of value.matchAll(SANDBOX_FILE_RE)) {
      const mime = ATTACHMENT_EXT_MIME[path.extname(relPath).toLowerCase()];
      if (!mime) {
        throw { code: -32602, message: `attachment error: unsupported file type "${relPath}"` };
      }
      const abs = path.resolve(REPO_ROOT, relPath);
      if (abs !== REPO_ROOT && !abs.startsWith(REPO_ROOT + path.sep)) {
        throw {
          code: -32602,
          message:
            `attachment error: path escapes workspace "${relPath}" — sandbox-file: paths must ` +
            `be relative to the repo root (${REPO_ROOT}), not an absolute path like /tmp/...`,
        };
      }
      let stat;
      try {
        stat = fs.statSync(abs);
      } catch {
        throw {
          code: -32602,
          message: `attachment error: file not found "${relPath}" — save it under the repo checkout first`,
        };
      }
      if (stat.size > ATTACHMENT_MAX_BYTES) {
        throw { code: -32602, message: `attachment error: file too large "${relPath}"` };
      }
    }
  }
}

function writeSignal(type, payload) {
  fs.mkdirSync(path.dirname(SIGNAL_FILE), { recursive: true });
  const line = JSON.stringify({
    task_id: TASK_ID,
    session_id: SESSION_ID,
    seq: seq++,
    ts: null, // host stamps on read
    type,
    payload,
  });
  fs.appendFileSync(SIGNAL_FILE, line + '\n');
}

// Live-preview port range (design/live-preview.md). Kept in sync with
// config.js's previewPortMin/Max; the container publishes exactly this range to
// the host, so a serve_preview on a port outside it would never be reachable.
const PREVIEW_PORT_MIN = 30000;
const PREVIEW_PORT_MAX = 30010;

// --- Tool definitions (schemas mirror design/mcp-contract.md §4) ------------
const TERMINAL = new Set(['ask_human', 'submit_for_review']);

const TOOLS = [
  {
    name: 'ask_human',
    description:
      'Ask the human for clarification and stop. Terminal: end your turn after calling.',
    inputSchema: {
      type: 'object',
      required: ['questions'],
      properties: {
        questions: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'text', 'kind'],
            properties: {
              id: { type: 'string' },
              text: { type: 'string' },
              kind: { enum: ['free', 'choice'] },
              options: { type: 'array', items: { type: 'string' } },
              multi: { type: 'boolean' },
            },
          },
        },
        context: {
          type: 'string',
          description:
            'Optional: why you are blocked. May include a screenshot: fastest is ' +
            '`![state](sandbox-file:relative/path.png)` — a path to a file you already ' +
            'saved in your own workspace — or embed one inline as ' +
            '`![state](data:image/png;base64,...)`.',
        },
      },
    },
  },
  {
    name: 'reply',
    description:
      'Post a quick conversational reply to the human right away, without ending your turn. ' +
      'Optional — not needed before every big change; use it mainly when the request was, or ' +
      "raised, a question you already know the answer to. Non-terminal: keep working.",
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: {
          type: 'string',
          description:
            'Short Markdown reply (1–2 sentences), addressed directly to the human. May include ' +
            'a screenshot: `![caption](sandbox-file:relative/path.png)` for a file already saved ' +
            'in your workspace (fastest), or an inline `data:` URI.',
        },
      },
    },
  },
  {
    name: 'submit_for_review',
    description:
      'Hand off the branch for review. Terminal: end your turn after calling.',
    inputSchema: {
      type: 'object',
      required: ['base_branch', 'head_commit', 'reason'],
      properties: {
        reply: {
          type: 'string',
          description:
            'Short conversational reply (1–3 sentences) addressed directly to the human, ' +
            'posted as your comment in the request conversation. Speak to them ("I did X ' +
            'because Y — take a look at Z"). Keep it brief; the diff and commits speak for ' +
            'themselves. May include a screenshot: `![before](sandbox-file:relative/path.png)` ' +
            'for a file already saved in your workspace (fastest — no need to inline it ' +
            'yourself), or an inline `data:` URI, e.g. `![before](data:image/png;base64,...)`.',
        },
        base_branch: { type: 'string' },
        head_commit: { type: 'string' },
        commits: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              sha: { type: 'string' },
              subject: { type: 'string' },
            },
          },
        },
        reason: { enum: ['initial', 'addressed_comments', 'rebased'] },
      },
    },
  },
  {
    name: 'serve_preview',
    description:
      'Advertise a runnable live preview of your work that the human can launch and interact ' +
      'with from the review (rendered as a click-to-open iframe next to your submission). ' +
      'Non-terminal — call it (once per variant, several are fine, e.g. light/dark) before ' +
      'submit_for_review, then keep working. The container is frozen while the human reviews, ' +
      'so DON\'T rely on a server you started staying up: give a `command` that (re)starts it ' +
      'from scratch, and it MUST bind 0.0.0.0 (not localhost/127.0.0.1) on a `port` in ' +
      `${PREVIEW_PORT_MIN}-${PREVIEW_PORT_MAX} — only that range is published to the host, and a ` +
      'localhost bind is unreachable through the published port. HOST=0.0.0.0 and PORT=<port> ' +
      'are set in the command\'s env for frameworks that read them. Include a `poster` ' +
      'screenshot so the human sees the result even before launching (and after adopt, when the ' +
      'container is gone).',
    inputSchema: {
      type: 'object',
      required: ['label', 'command', 'port'],
      properties: {
        label: {
          type: 'string',
          description: 'Short variant name shown on the card (e.g. "Dashboard", "Dark mode").',
        },
        command: {
          type: 'string',
          description:
            'Shell command run in /workspace/repo that starts the server in the foreground, ' +
            'binding 0.0.0.0:<port> (e.g. `bun run preview --host 0.0.0.0 --port 30000`). It is ' +
            're-run each time the human launches the preview, so it must be repeatable.',
        },
        port: {
          type: 'number',
          description: `Container port the server listens on. Must be ${PREVIEW_PORT_MIN}-${PREVIEW_PORT_MAX}.`,
        },
        path: {
          type: 'string',
          description: 'Initial path the preview opens at (default "/"), e.g. "/dashboard".',
        },
        poster: {
          type: 'string',
          description:
            'Optional screenshot shown until launched: `sandbox-file:relative/path.png` for a ' +
            'file you already saved (fastest), or an inline `data:image/png;base64,...` URI.',
        },
      },
    },
  },
  {
    name: 'reply_to_comment',
    description: 'Thread a reply to a review comment. Non-terminal.',
    inputSchema: {
      type: 'object',
      required: ['comment_id', 'text'],
      properties: {
        comment_id: { type: 'string' },
        text: {
          type: 'string',
          description:
            'Short Markdown reply — a sentence or two, like a human author replying inline. ' +
            'May include a screenshot: `![state](sandbox-file:relative/path.png)` for a file ' +
            'already saved in your workspace (fastest), or an inline `data:` URI.',
        },
      },
    },
  },
  {
    name: 'dispute_comment',
    description: 'Push back on a review comment. Non-terminal.',
    inputSchema: {
      type: 'object',
      required: ['comment_id', 'reasoning'],
      properties: {
        comment_id: { type: 'string' },
        reasoning: {
          type: 'string',
          description:
            'Short Markdown reasoning — a sentence or two. May include a screenshot: ' +
            '`![state](sandbox-file:relative/path.png)` for a file already saved in your ' +
            'workspace (fastest), or an inline `data:` URI.',
        },
      },
    },
  },
  {
    name: 'resolve_comment',
    description:
      'Record the commit(s) that addressed a review comment. This does NOT resolve the ' +
      "thread — only the human can do that; it just tells them what changed. Non-terminal.",
    inputSchema: {
      type: 'object',
      required: ['comment_id', 'text', 'commits'],
      properties: {
        comment_id: { type: 'string' },
        text: {
          type: 'string',
          description:
            'Short Markdown explanation of the fix — a sentence or two. May include a ' +
            'before/after screenshot: `![after](sandbox-file:relative/path.png)` for a file ' +
            'already saved in your workspace (fastest), or an inline `data:` URI.',
        },
        commits: {
          type: 'array',
          items: { type: 'string' },
          description:
            'SHAs of the commit(s) the fix now lives in. Prefer folding the change into ' +
            'the existing commit it belongs in (git commit --amend, or --fixup + ' +
            'rebase --autosquash) and passing that commit\'s new sha here — not a fresh ' +
            '"address review" commit stacked on top of the branch.',
        },
      },
    },
  },
];
const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

function validateServePreview(args) {
  const port = args && args.port;
  if (!Number.isInteger(port) || port < PREVIEW_PORT_MIN || port > PREVIEW_PORT_MAX) {
    throw {
      code: -32602,
      message:
        `serve_preview: port must be an integer in ${PREVIEW_PORT_MIN}-${PREVIEW_PORT_MAX} ` +
        `(only that range is published to the host); got ${JSON.stringify(port)}`,
    };
  }
  if (!args.command || typeof args.command !== 'string' || !args.command.trim()) {
    throw { code: -32602, message: 'serve_preview: `command` is required and must be a non-empty string' };
  }
}

function callTool(name, args) {
  if (!TOOL_NAMES.has(name)) {
    throw { code: -32602, message: `unknown tool: ${name}` };
  }
  if (name === 'serve_preview') validateServePreview(args);
  validateAttachments(args);
  writeSignal(name, args || {});
  const result = TERMINAL.has(name)
    ? { status: name === 'ask_human' ? 'parked' : 'submitted', end_turn: true }
    : { ok: true };
  // MCP tool results are returned as content blocks.
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
}

// --- JSON-RPC plumbing ------------------------------------------------------
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}
function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}
function replyError(id, error) {
  send({ jsonrpc: '2.0', id, error });
}

function handle(msg) {
  const { id, method, params } = msg;
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'adoption-agent', version: '0.0.1-stub' },
      });
    case 'notifications/initialized':
      return; // notification, no response
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: TOOLS });
    case 'tools/call':
      try {
        return reply(id, callTool(params && params.name, params && params.arguments));
      } catch (e) {
        return replyError(id, {
          code: e.code || -32603,
          message: e.message || String(e),
        });
      }
    default:
      if (id !== undefined) {
        return replyError(id, { code: -32601, message: `method not found: ${method}` });
      }
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try {
    msg = JSON.parse(s);
  } catch {
    process.stderr.write(`[stub] bad JSON: ${s}\n`);
    return;
  }
  handle(msg);
});
rl.on('close', () => process.exit(0));
