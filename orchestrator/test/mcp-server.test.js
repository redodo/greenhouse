// The in-container MCP server's per-turn tool gate (design/mcp-contract.md §3):
// a `side_question` turn must not be able to submit the branch for review or
// park the task on a clarification, and a work turn has no open question to
// answer. The prompt asks for that; this is what enforces it, early enough that
// the agent gets a normal tool error and can correct itself inside the turn.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// Driven as a real subprocess over real stdio JSON-RPC, so what's tested is the
// server the container actually runs. It's copied to a temp dir first because
// it's CommonJS while orchestrator/package.json declares "type": "module" —
// in the container it sits at /opt/adoption-agent with no package.json above it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SRC = new URL('../sandbox/mcp-server/server.js', import.meta.url).pathname;
let root; // stands in for /workspace
let serverJs;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'adoption-mcp-test-'));
  serverJs = path.join(root, 'server.js');
  fs.copyFileSync(SRC, serverJs);
  fs.mkdirSync(path.join(root, 'repo', '.agent'), { recursive: true });
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const signalFile = () => path.join(root, 'repo', '.agent', 'signals.jsonl');
const turnFile = () => path.join(root, 'repo', '.agent', 'turn.json');

// What Orchestrator#writeTurnMode drops next to the signal channel each turn.
function setTurn(reason) {
  if (reason === null) fs.rmSync(turnFile(), { force: true });
  else fs.writeFileSync(turnFile(), JSON.stringify({ turn_id: 't1', reason }) + '\n');
}

// One tools/call against a fresh server; resolves { result } or { error }.
function callTool(name, args = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn('node', [serverJs], {
      env: { ...process.env, SIGNAL_FILE: signalFile(), TASK_ID: 'task1' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let buf = '';
    p.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        const msg = JSON.parse(line);
        if (msg.id !== 1) continue;
        p.kill();
        resolve(msg.error ? { error: msg.error } : { result: JSON.parse(msg.result.content[0].text) });
      }
    });
    p.on('error', reject);
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n');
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
