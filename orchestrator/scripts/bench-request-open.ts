#!/usr/bin/env node
// Cost bench for opening a request, before and after a human's pasted screenshot
// moved out of the message and into the attachments store (mcp-contract.md §7).
//
// Opening a request reads its conversation out of SQLite, serializes it to the
// app over the stdio protocol, and hands each body to marked. A pasted
// screenshot used to sit in the body as a `data:image/...;base64,…` URI, so all
// three paid for the picture: the row held it, every `task:updated` that row
// rides on re-sent it, and the tokenizer walked it.
//
// This builds a synthetic install at the size distribution measured on the
// install that motivated the change — 370 requests, bodies of ~2 KB at the
// median, 33 KB at p75, 190 KB at p90 and 1.85 MB at the top, with almost every
// byte past the median being base64 — then reports the same three costs before
// and after `migrateInlineScreenshots` has moved those pictures into the store.
//
//   node scripts/bench-request-open.ts [requests]
//
// The pictures are random bytes rather than real PNGs, which is the honest shape
// for this: base64 of incompressible data is what a screenshot's base64 is, and
// nothing here decodes one. What it does NOT model is the app's own IPC leg
// (Electron's structured clone into the renderer), so the transfer figure is the
// orchestrator→main half alone and the real saving is larger.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Orchestrator } from '../src/orchestrator.ts';
import type { MessageRow } from '../src/rows.ts';

const N = Number(process.argv[2] || 370);

// marked is app/'s dependency, not this project's — the tokenize is the
// renderer's half of the same open, so measure it when app/node_modules is
// there and say so when it isn't.
let marked = null;
try {
  ({ marked } = await import(new URL('../../app/node_modules/marked/lib/marked.esm.js', import.meta.url).href));
} catch {
  /* not installed; the two other legs still measure */
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-bench-open-'));
const dbPath = path.join(home, 'db.sqlite');
const attachmentsDir = path.join(home, 'attachments');
const newOrch = async () => {
  const orch = await Orchestrator.open({ dbPath, tasksRoot: path.join(home, 'tasks'), attachmentsDir });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  orch.tick = () => {};
  return orch;
};

let orch = await newOrch();
const repo = path.join(home, 'repo');
fs.mkdirSync(repo, { recursive: true });
execFileSync('git', ['-C', repo, 'init', '-q']);
const project = orch.createProject({ name: 'repo', hostGitDir: path.join(repo, '.git') });

// One pasted screenshot of roughly `kb` kilobytes, as the Markdown it used to be
// stored as. base64 is 4 bytes per 3, so ask for three quarters of the target.
const shot = (kb: number) =>
  `![screenshot](data:image/png;base64,${randomBytes(Math.round(kb * 1024 * 0.75)).toString('base64')})`;

// The measured distribution, as body kilobytes at four percentiles: prose alone
// up to the median, and past it a pasted screenshot growing to 1.85 MB at the
// top. Interpolated between those points, so the bench's own percentile readout
// reproduces the numbers it was built from.
const PROSE = 'Here is what I want, and why. '.repeat(68); // ~2 KB
const KB_AT = [[50, 2], [75, 33], [90, 190], [100, 1850]];
const bodyKb = (pct: number) => {
  if (pct <= 50) return 2;
  const i = KB_AT.findIndex(([p]) => pct <= p);
  const [p0, k0] = KB_AT[i - 1];
  const [p1, k1] = KB_AT[i];
  return k0 + ((k1 - k0) * (pct - p0)) / (p1 - p0);
};
const bodyFor = (i: number) => {
  const kb = bodyKb((i / (N - 1)) * 100);
  return kb <= 2 ? PROSE : `${PROSE}\n\n${shot(kb - 2)}`;
};

const ids = [];
for (let i = 0; i < N; i++) {
  const body = bodyFor(i);
  const id = orch.createTask({
    projectId: project.id, title: `request ${i}`, requestText: body, baseBranch: 'main',
  });
  // createTask files the request as the conversation's first message itself.
  orch.addMessage(id, { author: 'agent', kind: 'submission', body: 'Done — take a look.' });
  ids.push(id);
}
const heaviest = ids[ids.length - 1];

// The bytes an open ships: the conversation, as the reply JSON the app parses.
const openPayload = (o: Orchestrator, taskId: string) => JSON.stringify({ type: 'reply', result: o.getConversation(taskId) });

// Serialize → through a real pipe → parse, which is the leg the app pays on the
// far side of bin/server.ts's stdout. Averaged over `runs` passes.
function transferMs(payload: string, runs = 20) {
  const file = path.join(home, 'pipe.json');
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < runs; i++) {
    fs.writeFileSync(file, payload);
    JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  return Number(process.hrtime.bigint() - t0) / 1e6 / runs;
}

const parseMs = (o: Orchestrator, taskId: string, runs = 20) => {
  if (!marked) return null;
  const bodies = o.getConversation(taskId).messages.map((m: MessageRow) => m.body);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < runs; i++) for (const b of bodies) marked.parse(b);
  return Number(process.hrtime.bigint() - t0) / 1e6 / runs;
};

function sample(label: string) {
  const payload = openPayload(orch, heaviest);
  // Percentiles over the human's own request messages, which is the population
  // the distribution above models (an agent's reply is a sentence either way).
  const bodies = orch.db
    .prepare<{ n: number }>(`SELECT length(body) AS n FROM message WHERE kind='request' ORDER BY n`)
    .all()
    .map((r) => r.n);
  const at = (p: number) => bodies[Math.round(((bodies.length - 1) * p) / 100)];
  // Fold the WAL back in, so the file size is the file rather than how recently
  // it was written to.
  orch.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  return {
    label,
    db: fs.statSync(dbPath).size,
    bodies: bodies.reduce((a, b) => a + b, 0),
    p50: at(50), p75: at(75), p90: at(90), max: bodies[bodies.length - 1],
    open: payload.length,
    transfer: transferMs(payload),
    parse: parseMs(orch, heaviest),
  };
}

const before = sample('before');

// The migration runs at openDb, so reopen the install to apply it.
orch.db.close();
const t0 = process.hrtime.bigint();
orch = await newOrch();
const migrateMs = Number(process.hrtime.bigint() - t0) / 1e6;
const after = sample('after');

const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
const ms = (n: number | null) => (n == null ? '—' : `${n.toFixed(1)} ms`);
const row = (name: string, f: keyof typeof before, fmt: (n: any) => string) => `${name.padEnd(26)} ${fmt(before[f]).padStart(12)} ${fmt(after[f]).padStart(12)}`;
console.log(`${N} requests, two messages each; the heaviest holds a 1.85 MB screenshot.\n`);
console.log(`${''.padEnd(26)} ${'before'.padStart(12)} ${'after'.padStart(12)}`);
console.log(row('request bytes, all rows', 'bodies', kb));
console.log(row('  median request', 'p50', kb));
console.log(row('  p75 request', 'p75', kb));
console.log(row('  p90 request', 'p90', kb));
console.log(row('  heaviest request', 'max', kb));
console.log(row('open payload (heaviest)', 'open', kb));
console.log(row('  serialize+pipe+parse', 'transfer', ms));
console.log(row('  marked tokenize', 'parse', ms));
// No VACUUM after the migration (db.ts says why), so the file keeps the pages
// it freed for SQLite to reuse rather than shrinking.
console.log(row('database file', 'db', kb));
console.log(`\nmigration: ${migrateMs.toFixed(0)} ms once, ${kb(
  fs.readdirSync(attachmentsDir).reduce((a, f) => a + fs.statSync(path.join(attachmentsDir, f)).size, 0),
)} in ${fs.readdirSync(attachmentsDir).length} stored files.`);
if (!marked) console.log('marked not resolvable (run `bun install` in app/) — tokenize not measured.');
fs.rmSync(home, { recursive: true, force: true });
