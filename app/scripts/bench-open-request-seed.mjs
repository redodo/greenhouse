// Seeds a throwaway ~/.greenhouse for scripts/bench-open-request.sh: one project
// holding three requests whose conversations differ only in weight, so opening
// each one measures the same code path over a light, a middling and a heavy
// timeline.
//
// Weight here means what it means in a real install: a conversation is mostly
// the screenshots a human pasted into it, and a paste rides in the message body
// as an inline `data:` URI (design/mcp-contract.md §7 — only an *agent's*
// screenshot is copied out to the attachments store). Measured against this
// repo's own install, the request bodies of a project run about 2 KB at the
// median, 33 KB at the 75th percentile and 1.8 MB at the top, and ~99% of every
// byte past the median is that base64. The three fixtures below sit at those
// three points.
//
// Every request is ADOPTED between two real commits of this repo, so the review
// the pane loads alongside the conversation is a real `git diff` rather than a
// failed lookup — that diff shares the orchestrator's single thread with the
// conversation fetch, which is part of what an open costs.
//
// Usage: node scripts/bench-open-request-seed.mjs <homeDir>   (writes <homeDir>/.greenhouse)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../../orchestrator/src/db.ts';

const home = process.argv[2];
if (!home) {
  console.error('usage: node scripts/bench-open-request-seed.mjs <homeDir>');
  process.exit(1);
}
const REPO = path.resolve(import.meta.dirname, '..', '..');
const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8' }).trim();
const head = git('rev-parse', 'HEAD');
const base = git('rev-parse', 'HEAD~8');

const dir = path.join(home, '.greenhouse');
fs.mkdirSync(dir, { recursive: true });
const dbPath = path.join(dir, 'orchestrator.db');
fs.rmSync(dbPath, { force: true });
const db = await openDb(dbPath);

const now = Date.now();
const PROJECT = 'proj-bench';
db.prepare(
  `INSERT INTO project (id, name, host_gitdir, last_used_branch, created_at, updated_at, sort_order, last_selected_task_id)
   VALUES (?, 'Greenhouse', ?, 'main', ?, ?, 0, NULL)`,
).run(PROJECT, path.join(REPO, '.git'), now - 90 * 86400_000, now);

// Deterministic filler (no Math.random) so two runs seed byte-identical DBs.
const prose = (n, seed) => {
  let s = '';
  for (let i = 0; s.length < n; i++) s += `line ${i} of message ${seed} — what changed and why it reads the way it does.\n`;
  return s.slice(0, n);
};
const pastedScreenshot = (kb) => `\n\n![pasted](data:image/png;base64,${'A'.repeat(kb * 1024)})\n`;

// [name, label, messages, KB of pasted screenshot, which message it is pasted into]
// A paste lands in ONE message rather than being spread over several, because
// that is the shape the heavy end of a real install takes: a reviewer answers a
// round with several screenshots at once, and that single message is then most
// of the conversation's bytes.
//
// Each weight is seeded TWICE, as `<name>-a` and `<name>-b`. The pane is what
// the bench switches between, and switching costs both requests: App defers the
// detail pane behind `useDeferredValue` so the sidebar highlight stays instant,
// which re-renders the request being *left* once or twice before the new one
// takes over. A pair of the same weight is what makes that visible instead of
// hiding it behind whatever the neighbouring fixture happened to weigh.
const FIXTURES = [
  ['bench-light', 'light: a conversation of plain prose', 7, 0, -1],
  ['bench-medium', 'medium: one screenshot pasted into a review', 12, 30, 6],
  ['bench-heavy', 'heavy: a review round answered with screenshots', 20, 1800, 12],
];

const PAIRED = FIXTURES.flatMap(([name, ...rest]) => ['a', 'b'].map((half) => [`${name}-${half}`, ...rest]));

for (const [id, title, messages, pasteKb, pasteInto] of PAIRED) {
  db.prepare(
    `INSERT INTO task (id, title, request_text, base_branch, host_gitdir, project_id, session_id,
                       workspace_dir, lifecycle, run_state, created_at, updated_at,
                       tokens_used, cost_usd, mergeability, head_commit, adopted_sha,
                       adopted_base_sha, adopted_branch)
     VALUES (?, ?, ?, 'main', ?, ?, ?, ?, 'ADOPTED', 'idle', ?, ?, 240000, 3.2, 'CLEAN', ?, ?, ?, ?)`,
  ).run(
    id,
    title,
    prose(1_200, id),
    path.join(REPO, '.git'),
    PROJECT,
    `sess-${id}`,
    path.join(dir, 'tasks', id),
    now - 40 * 3600_000,
    now - 2 * 3600_000,
    head,
    head,
    base,
    `feature/${id}`,
  );
  for (let i = 0; i < messages; i++) {
    const human = i % 2 === 0;
    db.prepare(
      `INSERT INTO message (id, task_id, author, kind, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      `${id}-msg-${i}`,
      id,
      human ? 'human' : 'agent',
      i === 0 ? 'request' : human ? 'review' : 'submission',
      prose(1_500, i) + (i === pasteInto ? pastedScreenshot(pasteKb) : ''),
      now - (messages - i) * 60_000,
    );
  }
}

fs.writeFileSync(
  path.join(dir, 'settings.json'),
  JSON.stringify({ lastProjectId: PROJECT, theme: 'blue', mode: 'dark' }),
);
db.close();
console.error(`seeded ${dbPath} (${(fs.statSync(dbPath).size / 1024 / 1024).toFixed(1)} MB)`);
