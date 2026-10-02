// The in-container MCP server's per-turn tool gate (design/mcp-contract.md §3):
// a `side_question` turn must not be able to submit the branch for review or
// park the task on a clarification, and a work turn has no open question to
// answer. The prompt asks for that; this is what enforces it, early enough that
// the agent gets a normal tool error and can correct itself inside the turn.
//
// Plus `find_requests` (§4.7), the one tool that *answers* rather than signals:
// it searches the request snapshot the host leaves on the bind mount, so its
// behaviour lives entirely in here.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// Driven as a real subprocess over real stdio JSON-RPC, so what's tested is the
// server the container actually runs. It's copied to a temp dir first because
// it's CommonJS while orchestrator/package.json declares "type": "module" —
// in the container it sits at /opt/greenhouse-agent with no package.json above it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IndexedRequest } from '../src/request-index.ts';

const SRC = new URL('../sandbox/mcp-server/server.js', import.meta.url).pathname;
let root: string; // stands in for /workspace
let serverJs: string;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-mcp-test-'));
  serverJs = path.join(root, 'server.js');
  fs.copyFileSync(SRC, serverJs);
  fs.mkdirSync(path.join(root, 'repo', '.agent'), { recursive: true });
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const signalFile = () => path.join(root, 'repo', '.agent', 'signals.jsonl');
const turnFile = () => path.join(root, 'repo', '.agent', 'turn.json');

// What Orchestrator#writeTurnMode drops next to the signal channel each turn.
function setTurn(reason: string | null) {
  if (reason === null) fs.rmSync(turnFile(), { force: true });
  else fs.writeFileSync(turnFile(), JSON.stringify({ turn_id: 't1', reason }) + '\n');
}

// One tools/call against a fresh server; resolves { result } or { error }.
function callTool(name: string, args: any = {}) {
  return new Promise<any>((resolve, reject) => {
    const p = spawn('node', [serverJs], {
      env: { ...process.env, SIGNAL_FILE: signalFile(), TASK_ID: 'task1' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let buf = '';
    p.stdout!.on('data', (d: Buffer) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop()!;
      for (const line of lines) {
        const msg = JSON.parse(line);
        if (msg.id !== 1) continue;
        p.kill();
        resolve(msg.error ? { error: msg.error } : { result: JSON.parse(msg.result.content[0].text) });
      }
    });
    p.on('error', reject);
    p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
}

const signalTypes = () =>
  fs.existsSync(signalFile())
    ? fs.readFileSync(signalFile(), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).type)
    : [];

test('a side-question turn cannot submit for review or ask_human', async () => {
  fs.rmSync(signalFile(), { force: true });
  setTurn('side_question');

  for (const tool of ['submit_for_review', 'ask_human']) {
    const { error } = await callTool(tool, { base_branch: 'main', reason: 'initial', questions: [] });
    assert.ok(error, `${tool} must be refused during a side question`);
    assert.match(error.message, /not available during a side question/);
    assert.match(error.message, /answer_side_question/, 'points at the tool that does end this turn');
  }
  // Refused before the signal is written: the task's state is never touched.
  assert.deepEqual(signalTypes(), []);

  // …and the tool that does belong to the turn goes through.
  const { result } = await callTool('answer_side_question', { question_id: 'q1', answer: 'because X' });
  assert.equal(result.end_turn, true);
  assert.deepEqual(signalTypes(), ['answer_side_question']);
});

test('a work turn cannot answer a side question, and still ends normally', async () => {
  fs.rmSync(signalFile(), { force: true });
  setTurn('review_batch');

  const { error } = await callTool('answer_side_question', { question_id: 'q1', answer: 'x' });
  assert.match(error.message, /only available on a side-question turn \(this one is "review_batch"\)/);
  assert.deepEqual(signalTypes(), []);

  const { result } = await callTool('submit_for_review', { base_branch: 'main', reason: 'addressed_comments' });
  assert.equal(result.end_turn, true);
  assert.deepEqual(signalTypes(), ['submit_for_review']);
});

// --- find_requests (§4.7) ---------------------------------------------------

const indexFile = () => path.join(root, 'repo', '.agent', 'requests.json');

const REQUESTS = [
  {
    id: 'bbbb2222', title: 'Add a sqlite migration for project settings', status: 'MERGED',
    base: 'main', branch: 'main', created: 2000, updated: 2000,
    request: 'store the toggle on the project row', summary: 'Added the column and the toggle.',
    commits: ['b'.repeat(40), 'b5b5b5b' + 'c'.repeat(33)],
  },
  {
    id: 'aaaa1111', title: 'Teach the scroll container to shrink its header', status: 'MERGED',
    base: 'main', branch: 'main', created: 1000, updated: 1000,
    request: 'the sticky header jitters while scrolling', summary: 'Measured it: 4ms of recalc.',
    commits: ['a'.repeat(40)],
  },
  {
    id: 'cccc3333', title: 'In review', status: 'AWAITING_REVIEW', base: 'main', branch: null,
    created: 3000, updated: 3000, request: 'a passing mention of the header here', summary: '',
    commits: [],
  },
];

function setIndex(requests: ({ id: string; title: string; status: string; base: string; branch: string; created: number; updated: number; request: string; summary: string; commits: string[]; } | { id: string; title: string; status: string; base: string; branch: null; created: number; updated: number; request: string; summary: string; commits: never[]; })[] | null) {
  if (requests === null) fs.rmSync(indexFile(), { force: true });
  else fs.writeFileSync(indexFile(), JSON.stringify({ project: 'p1', self: 'task1', requests }));
}

test('find_requests searches the snapshot: words, id, and commit', async () => {
  fs.rmSync(signalFile(), { force: true });
  setTurn('initial');
  setIndex(REQUESTS);

  // Every word must appear, and a title hit outranks a passing mention.
  const words = await callTool('find_requests', { query: 'header' });
  assert.equal(words.result.total, 2);
  assert.deepEqual(words.result.requests.map((r: IndexedRequest) => r.id), ['aaaa1111', 'cccc3333']);
  assert.equal(words.result.searched, 3);
  assert.equal((await callTool('find_requests', { query: 'header nonesuch' })).result.total, 0);

  // A commit resolves to the request that landed it, abbreviated or not.
  const byCommit = await callTool('find_requests', { commit: 'b5b5b5b' });
  assert.deepEqual(byCommit.result.requests.map((r: IndexedRequest) => r.id), ['bbbb2222']);
  assert.match((await callTool('find_requests', { commit: 'b5' })).error.message, /at least 4/);

  // A single hit comes back with more of its text than a list does, and dates
  // read as dates rather than epoch milliseconds.
  const byId = await callTool('find_requests', { id: 'aaaa' });
  assert.equal(byId.result.requests[0].summary, 'Measured it: 4ms of recalc.');
  assert.equal(byId.result.requests[0].updated, '1970-01-01');

  // No filters at all: the most recently active requests, newest first.
  assert.deepEqual((await callTool('find_requests', {})).result.requests.map((r: IndexedRequest) => r.id),
    ['cccc3333', 'bbbb2222', 'aaaa1111']);
  // `limit` caps the answer and says what it dropped.
  const capped = await callTool('find_requests', { limit: 1 });
  assert.equal(capped.result.requests.length, 1);
  assert.match(capped.result.note, /2 more match/);

  // Read-only, but still audited like every other call (§3) — the six that ran,
  // not the one rejected out of hand.
  assert.deepEqual(signalTypes(), new Array(6).fill('find_requests'));
});

test('no snapshot means the project turned the lookup off, not that nothing matched', async () => {
  fs.rmSync(signalFile(), { force: true });
  setTurn('initial');
  setIndex(null);

  const { error } = await callTool('find_requests', { query: 'header' });
  assert.match(error.message, /not available for this project/);
  assert.match(error.message, /Project settings/);
  assert.deepEqual(signalTypes(), []);

  setIndex(REQUESTS);
});

test('non-terminal tools are never gated, and an unknown turn gates nothing', async () => {
  fs.rmSync(signalFile(), { force: true });
  setTurn('side_question');
  const reply = await callTool('reply_to_comment', { comment_id: 'c1', text: 'noted' });
  assert.equal(reply.result.ok, true);

  // No turn.json (an orchestrator that doesn't write one) → today's behaviour.
  setTurn(null);
  const submit = await callTool('submit_for_review', { base_branch: 'main', reason: 'initial' });
  assert.equal(submit.result.end_turn, true);
  assert.deepEqual(signalTypes(), ['reply_to_comment', 'submit_for_review']);
});

// A call that misses a field the tool's schema requires — most easily by naming
// it slightly differently — is refused with the field named, so the agent fixes
// it inside the turn. Accepting it left the host applying a signal with no text
// in it: a review thread whose agent reply had an empty body.
test('a required argument that is missing (or misnamed) is refused, not accepted empty', async () => {
  fs.rmSync(signalFile(), { force: true });
  setTurn('initial');

  const bad = [
    ['reply_to_comment', { comment_id: 'c1', reply: 'a Nerd Font is a base font plus icons' }, /`text` is required/],
    ['reply_to_comment', { comment_id: 'c1', text: '   ' }, /`text` is required/],
    ['dispute_comment', { comment_id: 'c1' }, /`reasoning` is required/],
    ['ask_human', { questions: [] }, /`questions` is required and must be a non-empty array/],
    ['submit_for_review', { base_branch: 'main' }, /`reason` is required and must be one of/],
    ['suggest_task', { title: 'Do the thing' }, /`request_text` is required/],
  ] as [string, any, RegExp][];
  for (const [name, args, re] of bad) {
    const { error } = await callTool(name, args);
    assert.ok(error, `${name} ${JSON.stringify(args)} must be refused`);
    assert.match(error.message, re);
    // The message names what was actually passed, so a near-miss is obvious.
    for (const key of Object.keys(args)) assert.match(error.message, new RegExp(key));
  }

  // The well-formed call still goes through, and only it reached the host.
  const ok = await callTool('reply_to_comment', { comment_id: 'c1', text: 'noted' });
  assert.deepEqual(ok.result, { ok: true });
  assert.deepEqual(signalTypes(), ['reply_to_comment']);
});

// add_comment (§4.8) — the agent's own note on its diff. Its anchor has to be
// expressed the way the review's own anchors are, so the server refuses a
// malformed one up front rather than letting the host coarsen it silently.
test('add_comment: a coarse anchor passes, a malformed one is refused', async () => {
  fs.rmSync(signalFile(), { force: true });
  setTurn('initial');

  // Whole file, whole commit, and one line of a file — all fine, all
  // non-terminal (the turn goes on).
  for (const args of [
    { file: 'orchestrator/src/git.ts', body: 'this whole file is generated' },
    { body: 'the mechanical half of the rename' },
    { file: 'orchestrator/src/git.ts', line: 12, body: 'this one is load-bearing' },
  ]) {
    const { result } = await callTool('add_comment', args);
    assert.deepEqual(result, { ok: true });
  }

  const bad = [
    [{ file: 'a.js', body: '' }, /body/],
    [{ line: 4, body: 'x' }, /line.*needs a `file`/],
    [{ file: '/workspace/repo/a.js', body: 'x' }, /relative to the repo root/],
    [{ file: '../outside.js', body: 'x' }, /relative to the repo root/],
    [{ file: 'a.js', line: 0, body: 'x' }, /1-based/],
  ] as [any, RegExp][];
  for (const [args, re] of bad) {
    const { error } = await callTool('add_comment', args);
    assert.ok(error, `${JSON.stringify(args)} must be refused`);
    assert.match(error.message, re);
  }
  // Only the accepted calls left a signal — a refused one never reaches the host.
  assert.deepEqual(signalTypes(), ['add_comment', 'add_comment', 'add_comment']);
});

// One tools/list against a fresh server, returning the tools as the CLI reads
// them. `client` is the clientInfo name the CLI sends in `initialize`; without
// one the server answers with the shape it gives Codex.
function listTools(client?: string) {
  return new Promise<any[]>((resolve, reject) => {
    const p = spawn('node', [serverJs], {
      env: { ...process.env, SIGNAL_FILE: signalFile(), TASK_ID: 'task1' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let buf = '';
    p.stdout!.on('data', (d: Buffer) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop()!;
      for (const line of lines) {
        const msg = JSON.parse(line);
        if (msg.id !== 1) continue;
        p.kill();
        resolve(msg.result.tools);
      }
    });
    p.on('error', reject);
    if (client) {
      const clientInfo = { name: client, version: '0.0.0' };
      p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { clientInfo } }) + '\n');
    }
    p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n');
  });
}

// A property description only reaches a Codex model if it is short. Codex runs
// MCP tools in code mode: it renders each tool as a TypeScript declaration for
// its `exec` sandbox with every property description as a `//` comment, and it
// drops the comments from a declaration that comes out too large. On
// codex-cli 0.153.4 the cutoff sits just under 4,900 characters of description
// text for one tool. Claude Code passes property descriptions through
// unchanged, so an over-long description reads fine in a Claude task and
// silently reaches no Codex one: that is exactly how the attachment mechanics, then a 5,198
// character description on submit_for_review's `reply`, came to be invisible to
// every Codex task while the turn prompt told it to attach a review artifact.
// Anything that long belongs in the tool's own description, which is not
// rendered into the declaration and survives whole. The ceiling here is half
// the measured cutoff, so a description growing toward it is caught here rather
// than by a reviewer wondering where the screenshots went.
test('no property description is long enough for Codex to drop the declaration', async () => {
  const tools = await listTools('codex-mcp-client');
  const budget = 2400;
  for (const tool of tools) {
    let total = 0;
    for (const [field, prop] of Object.entries<any>(tool.inputSchema.properties || {})) {
      const len = (prop.description || '').length;
      total += len;
      assert.ok(
        len <= budget,
        `${tool.name}.${field}'s description is ${len} characters; move it to the tool description`,
      );
    }
    assert.ok(
      total <= budget,
      `${tool.name}'s property descriptions total ${total} characters; move them to the tool description`,
    );
  }
});

// Claude Code shortens the other half of a tool: it cuts every MCP tool
// description at 2,048 characters and appends "… [truncated]", measured on
// 2.1.220 through 2.1.287. With the attachment mechanics on submit_for_review's
// description, a Claude task read them up to terminal recordings and never saw
// widgets, live demos or doc links; agents then linked widget bundles as plain
// files and sized them without knowing the box. For Claude Code the mechanics
// are on the `reply` property instead, which it passes through whole.
test('Claude Code gets every tool description whole, and the mechanics on `reply`', async () => {
  const tools = await listTools('claude-code');
  for (const tool of tools) {
    assert.ok(
      tool.description.length <= 2048,
      `${tool.name}'s description is ${tool.description.length} characters; Claude Code truncates past 2048`,
    );
  }
  const submit = tools.find((t) => t.name === 'submit_for_review');
  assert.match(submit.inputSchema.properties.reply.description, /widget:/);
  assert.match(submit.inputSchema.properties.reply.description, /demo:/);
  // Codex is unchanged: the mechanics stay on its tool description.
  const codex = (await listTools('codex-mcp-client')).find((t) => t.name === 'submit_for_review');
  assert.match(codex.description, /widget:/);
  assert.doesNotMatch(codex.inputSchema.properties.reply.description, /widget:/);
});
