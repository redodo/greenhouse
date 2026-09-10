// The human's light/dark mode (Configuration → Fonts and theme, `settings.mode`)
// reaches every work turn's prompt as a nudge about the artifacts it attaches
// (design/mcp-contract.md §7). This pins down that it's read live rather than
// snapshotted onto the task, that a garbled value can't produce a third mode,
// and that it doesn't reach a side question (which produces no artifacts).
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';
import { buildSideQuestionPrompt } from '../src/prompts.ts';

// A prompt is wrapped wherever its template in orchestrator/prompts/ is wrapped,
// so assert on what it says, not on where a line happens to break.
const flat = (s: string) => s.replace(/\s+/g, ' ');

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-uimode-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
  });
  orch.watcher.watch = () => {};
  return orch;
}

function seedTask(orch: Orchestrator) {
  const id = 'uimode01';
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,head_commit,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'AWAITING_REVIEW','running', ?, ?, ?)`,
    )
    .run(id, 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1',
         path.join(orch.config.tasksRoot, id), 'headsha', t, t);
  return orch.requireTask(id);
}

test('light by default; every work turn reason states the mode', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  assert.equal(orch.getConfig().settings.mode, 'light');

  for (const [reason, extra] of [
    ['initial', {}],
    ['clarify_answers', { answers: 'yes' }],
    ['review_batch', { comments: 'fix it' }],
    ['rebase', {}],
  ] as [string, any][]) {
    const p = flat(orch.turnPrompt(reason, task, extra));
    assert.match(p, /right now in \*\*light mode\*\*/, reason);
    assert.match(p, /make it suit light mode/, reason);
  }
});

test('flipping the setting steers the next turn, not the ones already built', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  assert.match(flat(orch.turnPrompt('initial', task)), /right now in \*\*light mode\*\*/);

  orch.saveSettings({ mode: 'dark' });
  const p = flat(orch.turnPrompt('initial', task));
  assert.match(p, /right now in \*\*dark mode\*\*/);
  assert.match(p, /make it suit dark mode/);
  assert.doesNotMatch(p, /light mode/);
});

test('an unknown mode reads as light rather than leaking into the sentence', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  orch.saveSettings({ mode: 'sepia' });
  const p = flat(orch.turnPrompt('initial', task));
  assert.match(p, /right now in \*\*light mode\*\*/);
  assert.doesNotMatch(p, /sepia/);
});

test('a side question carries no mode nudge — it attaches nothing', () => {
  const p = flat(buildSideQuestionPrompt({
    question: { id: 'q1', file: 'a.js', start_line: 1, end_line: 1, snippet: 'x' },
    conversation: 'human: what is this?',
  }));
  assert.doesNotMatch(p, /light mode|dark mode/);
});
