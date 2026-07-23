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

// --- image attachment pre-validation (mcp-contract.md §7) -------------------
// An agent attaches an image by saving it to a file and referencing it with a
// plain Markdown image at its **absolute** container path (e.g.
// `![shot](/workspace/repo/.agent/shot.png)` or `/tmp/shot.png`). At signal time
// the host copies each referenced file out of the container. This server runs
// in-container, so it can pre-check every referenced file EXISTS before writing
// the signal — a missing file, a non-absolute path, or a leftover
// data:/sandbox-file:/attachment: reference all come back as a normal tool error
// the agent fixes and retries within the same turn, instead of landing as a
// broken image the human only discovers later.
const ATTACHMENT_EXT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};
const ATTACHMENT_MAX_BYTES = 15 * 1024 * 1024;
const REPO_ROOT = path.resolve(path.dirname(SIGNAL_FILE), '..');

// A Markdown image `![alt](src ...)` — captures the src (the first token, or a
// `<...>`-wrapped one), tolerating an optional title after it.
const MD_IMAGE_RE = /!\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)[^)]*\)/g;
// The one src the host leaves untouched: an external http(s) link (never
// fetched by the review UI — rendered as a literal link). Everything else must
// be an absolute path to a file in the agent's own container. `attachment:` is
// deliberately NOT here: it's Greenhouse's internal scheme for already-stored
// attachments, so letting an agent pass one through would let it embed some
// other conversation's attachment — rejectReservedImageSrc catches it.
const PASSTHROUGH_SRC_RE = /^https?:/i;

// Reserved schemes an agent must not use as an image src. data:/sandbox-file:
// are the removed inline mechanisms; attachment: is internal to Greenhouse.
// Reject with a hint rather than letting the host try to read a bogus "file".
function rejectReservedImageSrc(src) {
  if (/^data:/i.test(src)) {
    throw {
      code: -32602,
      message:
        'attachment error: inline data: images are no longer supported — save the image to a file ' +
        'and reference it with a plain Markdown image at its absolute container path, e.g. ' +
        '![shot](/tmp/shot.png)',
    };
  }
  if (/^sandbox-file:/i.test(src)) {
    throw {
      code: -32602,
      message:
        'attachment error: the sandbox-file: prefix is gone — use the plain absolute container ' +
        `path, e.g. ![shot](${src.replace(/^sandbox-file:/i, '')})`,
    };
  }
  if (/^attachment:/i.test(src)) {
    throw {
      code: -32602,
      message:
        'attachment error: attachment: URLs are internal to Greenhouse — reference your own image ' +
        'by its absolute container path, e.g. ![shot](/tmp/shot.png)',
    };
  }
}

// Validate one referenced image file inside the container. The src must be an
// absolute container path (e.g. /workspace/repo/.agent/shot.png or /tmp/shot.png)
// — the host copies straight out of the container, so any absolute path works
// and there's no workspace-only restriction. Throws an MCP error the agent sees.
function checkContainerImageFile(src) {
  if (!path.isAbsolute(src)) {
    throw {
      code: -32602,
      message:
        `attachment error: image path "${src}" must be absolute — give the full path to the file ` +
        'in your container, e.g. /workspace/repo/.agent/shot.png or /tmp/shot.png',
    };
  }
  const ext = path.extname(src).toLowerCase();
  if (!ATTACHMENT_EXT_MIME[ext]) {
    throw {
      code: -32602,
      message: `attachment error: unsupported image type "${src}" — use png, jpg, gif, webp, or svg`,
    };
  }
  let stat;
  try {
    stat = fs.statSync(src);
  } catch {
    throw {
      code: -32602,
      message:
        `attachment error: image file not found "${src}" — save the screenshot to that absolute ` +
        'path in your container first, then reference it with a plain Markdown image',
    };
  }
  if (!stat.isFile()) {
    throw { code: -32602, message: `attachment error: "${src}" is not a file` };
  }
  if (stat.size > ATTACHMENT_MAX_BYTES) {
    throw { code: -32602, message: `attachment error: file too large "${src}"` };
  }
}

// Every Markdown image in every free-text field must point at a real container
// file (see checkContainerImageFile). serve_preview's bare `poster` src is
// validated separately in validateServePreview.
function validateImages(args) {
  if (!args) return;
  for (const value of Object.values(args)) {
    if (typeof value !== 'string' || !value.includes('![')) continue;
    for (const [, rawSrc] of value.matchAll(MD_IMAGE_RE)) {
      const src = rawSrc.replace(/^<|>$/g, '').trim();
      if (!src || PASSTHROUGH_SRC_RE.test(src)) continue;
      rejectReservedImageSrc(src);
      checkContainerImageFile(src);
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
            'Optional: why you are blocked. May include a screenshot as a plain Markdown image ' +
            'pointing at an absolute path to an image in your container — ' +
            '`![state](/workspace/repo/.agent/state.png)` or `![state](/tmp/state.png)`; the ' +
            'orchestrator copies it out as an attachment.',
        },
      },
    },
  },
  {
    name: 'submit_for_review',
    description:
      'Hand off the branch for review. Put your sign-off message to the human in the `reply` ' +
      'field here, along with any review artifact that lets them judge the change in place: a ' +
      'screenshot or an animated gif (reference the saved file with a plain Markdown image at its ' +
      'absolute container path — a gif is the better pick for an animation or a short multi-step ' +
      'flow), or — for a change ' +
      'whose interactivity is the whole point — a live demo advertised beforehand with ' +
      'serve_preview. Terminal: this ends your turn — stop immediately after it returns, and do ' +
      'not call it (or any other tool) again.',
    inputSchema: {
      type: 'object',
      required: ['base_branch', 'reason'],
      properties: {
        reply: {
          type: 'string',
          description:
            'Short conversational reply (1–3 sentences) addressed directly to the human, ' +
            'posted as your comment in the request conversation. Speak to them ("I did X ' +
            'because Y — take a look at Z"). Keep it brief; the diff and commits speak for ' +
            'themselves. May include a screenshot or animated gif as a plain Markdown image ' +
            'pointing at an absolute path to an image in your container — ' +
            '`![before](/workspace/repo/.agent/before.png)` or `![before](/tmp/before.png)`; the ' +
            'orchestrator copies it out as an attachment.',
        },
        base_branch: { type: 'string' },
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
            'Optional screenshot shown until launched. An absolute path to an image file in your ' +
            'container (e.g. `/workspace/repo/.agent/poster.png` or `/tmp/poster.png`); the ' +
            'orchestrator copies it out as an attachment. Just the path — not Markdown image syntax.',
        },
      },
    },
  },
  {
    name: 'suggest_task',
    description:
      'Propose filing a separate follow-up request for work you intentionally left out of scope ' +
      '(too big to fold into this one, or a tangent worth its own review). This creates NOTHING — ' +
      'the human sees a button with your title/description pre-filled and decides whether to ' +
      'create it, edit it first, or ignore it. Non-terminal: keep working, or call your terminal ' +
      'tool, right after.',
    inputSchema: {
      type: 'object',
      required: ['title', 'request_text'],
      properties: {
        title: { type: 'string', description: 'Short title for the follow-up request.' },
        request_text: {
          type: 'string',
          description:
            'The description that pre-fills the follow-up\'s form — write it as if filing the ' +
            'request yourself. No image attachments here (unlike other free-text fields) — this ' +
            'text is only ever a starting draft, not a message shown as-is.',
        },
        base_branch: {
          type: 'string',
          description: 'Base branch for the follow-up. Defaults to this task\'s own base branch.',
        },
        comment_id: {
          type: 'string',
          description:
            'If this follows up on a specific review comment, its comment_id — the suggestion ' +
            'then renders inline in that comment thread instead of the general conversation.',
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
            'May include a screenshot as a plain Markdown image pointing at an absolute path to ' +
            'an image in your container — `![state](/workspace/repo/.agent/state.png)` or `/tmp/state.png`.',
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
            'Short Markdown reasoning — a sentence or two. May include a screenshot as a plain ' +
            'Markdown image pointing at an absolute path to an image in your container — ' +
            '`![state](/workspace/repo/.agent/state.png)` or `/tmp/state.png`.',
        },
      },
    },
  },
  {
    name: 'resolve_comment',
    description:
      'Mark a review comment as addressed by your latest changes. This does NOT resolve the ' +
      "thread — only the human can do that; it just tells them you've handled it. The commits " +
      'you make appear on their own in the conversation timeline, so you no longer report SHAs ' +
      'here. Non-terminal.',
    inputSchema: {
      type: 'object',
      required: ['comment_id', 'text'],
      properties: {
        comment_id: { type: 'string' },
        text: {
          type: 'string',
          description:
            'Short Markdown explanation of the fix — a sentence or two. May include a ' +
            'before/after screenshot as a plain Markdown image pointing at an absolute path to ' +
            'an image in your container — `![after](/workspace/repo/.agent/after.png)` or `/tmp/after.png`.',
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
  // The poster is a bare image src (not Markdown), so validateImages doesn't see
  // it — check it here the same way: a real container file, no legacy scheme.
  if (typeof args.poster === 'string' && args.poster.trim() && !PASSTHROUGH_SRC_RE.test(args.poster.trim())) {
    const poster = args.poster.trim();
    rejectReservedImageSrc(poster);
    checkContainerImageFile(poster);
  }
}

function callTool(name, args) {
  if (!TOOL_NAMES.has(name)) {
    throw { code: -32602, message: `unknown tool: ${name}` };
  }
  if (name === 'serve_preview') validateServePreview(args);
  validateImages(args);
  writeSignal(name, args || {});
  const result = TERMINAL.has(name)
    ? {
        status: name === 'ask_human' ? 'parked' : 'submitted',
        end_turn: true,
        note: 'Your turn is over. Stop now — do not call this or any other tool again until the human responds.',
      }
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
