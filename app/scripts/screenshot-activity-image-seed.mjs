// Seeds a throwaway ~/.greenhouse for scripts/screenshot-activity-image.sh: a
// real orchestrator SQLite DB holding one reviewed request, plus that request's
// **activity feed** in the workspace file the orchestrator actually writes.
//
// The feed is not hand-written. It is produced by running the real distiller
// (orchestrator/src/activity.js) over the stream-json events a turn emits —
// including a **visual image read**, whose `tool_result` carries the picture as
// base64 exactly as Claude Code sends it — with the real `storeActivityImage`
// behind it. So the PNG lands in the attachments store, and the item gets its
// `attachment://img/<hash>.png`, through the same two functions a live turn uses;
// the only thing replaced is Claude Code itself.
//
// Usage: node scripts/screenshot-activity-image-seed.mjs <homeDir> [picture.png]
//   Without a picture it seeds just the DB (so the app can be screenshotted for
//   one); with it, the read of that file joins the feed.
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../../orchestrator/src/db.js';
import { distillCtx, distillEvent } from '../../orchestrator/src/activity.js';
import { storeActivityImage } from '../../orchestrator/src/attachments.js';

const [home, pictureFile] = process.argv.slice(2);
if (!home) {
  console.error('usage: node scripts/screenshot-activity-image-seed.mjs <homeDir> [picture.png]');
  process.exit(1);
}
const dir = path.join(home, '.greenhouse');
const attachments = path.join(dir, 'attachments');
const REPO = path.resolve(import.meta.dirname, '..', '..');
const TASK = 'task-actimg';
const TURN = 'turn-actimg';
const workspace = path.join(dir, 'tasks', TASK);
fs.mkdirSync(attachments, { recursive: true });
fs.mkdirSync(workspace, { recursive: true });

const now = Date.parse('2026-08-18T14:20:00Z');

// ── the request ───────────────────────────────────────────────────────────────
const dbPath = path.join(dir, 'orchestrator.db');
fs.rmSync(dbPath, { force: true });
const db = openDb(dbPath);
db.prepare(
  `INSERT INTO project (id, name, host_gitdir, last_used_branch, created_at, updated_at, sort_order,
                        last_selected_task_id)
   VALUES ('proj-actimg', 'Greenhouse', ?, 'main', ?, ?, 0, ?)`,
).run(path.join(REPO, '.git'), now - 86400_000, now, TASK);
db.prepare(
  `INSERT INTO task (id, title, request_text, base_branch, host_gitdir, project_id, session_id,
                     workspace_dir, lifecycle, run_state, created_at, updated_at, tokens_used,
                     cost_usd, draft_saved, mergeability, head_commit)
   VALUES (?, ?, ?, 'main', ?, 'proj-actimg', 'sess-actimg', ?, 'AWAITING_REVIEW', 'idle', ?, ?,
           68000, 1.4, 0, 'CLEAN', 'deadbeef')`,
).run(
  TASK,
  'visual image reads',
  'When Claude Code does a visual image read, can we extract these images from the container and ' +
    'show them on hover of the paths?',
  path.join(REPO, '.git'),
  workspace,
  now - 3600_000,
  now,
);
db.prepare(
  `INSERT INTO turn (id, task_id, reason, prompt, status, enqueued_at, started_at, ended_at,
                     tokens_used, cost_usd)
   VALUES (?, ?, 'initial', 'seeded', 'done', ?, ?, ?, 68000, 1.4)`,
).run(TURN, TASK, now - 3600_000, now - 3600_000, now - 120_000);
const messages = [
  ['human', 'request', null, 'When Claude Code does a visual image read, can we extract these images from the container and show them on hover of the paths?'],
  ['agent', 'submission', TURN, 'The bytes are already in the stream Claude Code emits, so nothing has to be copied out of the container — the picture now hangs off the path in the activity feed.'],
];
messages.forEach(([author, kind, turn, body], i) => {
  db.prepare(
    `INSERT INTO message (id, task_id, author, kind, body, turn_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(`msg-${i}`, TASK, author, kind, body, turn, now - (messages.length - i) * 60_000);
});
fs.writeFileSync(
  path.join(dir, 'settings.json'),
  JSON.stringify({ lastProjectId: 'proj-actimg', theme: 'gruvbox', mode: 'dark' }),
);

// ── the feed, through the real distiller ──────────────────────────────────────
// The picture the agent looked at is a real capture of the app itself (the shell
// script takes it just before calling this), which is the case this feature is
// for: the agent screenshots what it built and reads the PNG back.
const SHOT = '/workspace/repo/.agent/attachments/screenshot.png';
const assistant = (id, content) => ({ type: 'assistant', message: { id, content } });
const toolUse = (id, name, input) => ({ type: 'tool_use', id, name, input });
const toolResult = (id, content) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content }] },
});
const events = [
  assistant('m1', [
    {
      type: 'text',
      text: "The bytes are already in the stream — Claude Code answers a `Read` of a picture with an `image` content block. So nothing has to be copied out of the container.",
    },
  ]),
  assistant('m2', [toolUse('t1', 'Grep', { pattern: 'distillEvent|tool_result' })]),
  toolResult('t1', 'orchestrator/src/activity.js:51\norchestrator/src/orchestrator.js:4462'),
  assistant('m3', [toolUse('t2', 'Read', { file_path: 'orchestrator/src/activity.js' })]),
  toolResult('t2', '// Distill Claude Code stream-json events into a compact, human-readable activity feed…'),
  assistant('m4', [toolUse('t3', 'Edit', { file_path: 'orchestrator/src/activity.js' })]),
  toolResult('t3', 'The file orchestrator/src/activity.js has been updated.'),
  assistant('m5', [toolUse('t4', 'Edit', { file_path: 'app/src/renderer/src/ActivityPane.tsx' })]),
  toolResult('t4', 'The file app/src/renderer/src/ActivityPane.tsx has been updated.'),
  assistant('m6', [toolUse('t5', 'Bash', { command: 'cd orchestrator && npm test 2>&1 | tail -8' })]),
  toolResult('t5', '# tests 296\n# pass 295\n# fail 0'),
  assistant('m7', [toolUse('t6', 'Bash', { command: 'cd app && bun run test 2>&1 | tail -4' })]),
  toolResult('t6', 'Test Files  95 passed (95)\n     Tests  761 passed (761)'),
  assistant('m8', [{ type: 'text', text: 'Now the visual half: build it and capture the feed with a picture in it.' }]),
  assistant('m9', [toolUse('t7', 'Bash', { command: 'cd app && bun run build && bash scripts/screenshot.sh' })]),
  toolResult('t7', `wrote ${SHOT}`),
];
if (pictureFile) {
  const data = fs.readFileSync(pictureFile).toString('base64');
  events.push(
    assistant('m10', [{ type: 'text', text: 'Let me look at what it captured.' }]),
    assistant('m11', [toolUse('t8', 'Read', { file_path: SHOT })]),
    // Exactly the block Claude Code answers a visual read with (verified against
    // a real turn-<id>.stream.jsonl): the picture, and no text at all.
    toolResult('t8', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }]),
  );
}
events.push(
  assistant('m12', [toolUse('t9', 'Bash', { command: 'git commit -am "app: show a visual image read on hover of its path"' })]),
  toolResult('t9', '[task/f2031550 1a2b3c4] app: show a visual image read on hover of its path\n 7 files changed, 214 insertions(+), 9 deletions(-)'),
);

const ctx = distillCtx({ saveImage: (data, mime) => storeActivityImage(data, mime, attachments) });
const items = [];
for (const ev of events) {
  for (const item of distillEvent(ev, ctx)) {
    items.push({ ...item, ts: now - (40 - items.length * 2) * 30_000, turn: TURN });
  }
}
fs.writeFileSync(
  path.join(workspace, 'activity.jsonl'),
  items.map((i) => JSON.stringify(i)).join('\n') + '\n',
);
db.close();

const picture = items.find((i) => i.image);
console.error(
  `seeded ${items.length} activity steps` +
    (picture ? `, one carrying ${picture.image} (${(fs.statSync(pictureFile).size / 1024).toFixed(0)} KB)` : ''),
);
