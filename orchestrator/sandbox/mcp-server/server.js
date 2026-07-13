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
    name: 'report_progress',
    description: 'Cosmetic status ping. Non-terminal; keep working.',
    inputSchema: {
      type: 'object',
      required: ['state'],
      properties: {
        state: { type: 'string' },
        note: { type: 'string' },
        pct: { type: 'number', description: 'Completion 0–100 (percent). Optional.' },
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
      'Mark a comment resolved with the commits that addressed it. Non-terminal.',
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
        commits: { type: 'array', items: { type: 'string' } },
      },
    },
  },
];
const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

function callTool(name, args) {
  if (!TOOL_NAMES.has(name)) {
    throw { code: -32602, message: `unknown tool: ${name}` };
  }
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
