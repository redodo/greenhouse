// The global "Additional instructions" setting (design/configuration.md §5
// "System prompt"): free text the human sets once and every work turn's prompt
// carries. This pins down where it lands (after the guardrails, before the
// request), that it's read live rather than snapshotted, and the two places it
// deliberately doesn't reach.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';
import type { TurnRow } from '../src/rows.ts';

const RULE = 'Apply the Boy Scout Rule: leave the code better than you found it.';

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-addprompt-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
  });
  orch.watcher.watch = () => {};
  return orch;
}

// run_state 'running' keeps the scheduler's hands off the turns we queue.
function seedTask(orch: Orchestrator) {
  const id = 'addpr001';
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

test('unset by default: no standing-instructions block in a turn prompt', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  assert.equal(orch.getConfig().settings.additionalPrompt, '');
  assert.doesNotMatch(orch.turnPrompt('initial', task), /Standing instructions/);
});

test('once set, every work turn reason carries it after the guardrails', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  orch.saveSettings({ additionalPrompt: RULE });

  for (const [reason, extra] of [
    ['initial', {}],
    ['clarify_answers', { answers: 'yes' }],
    ['review_batch', { comments: 'fix it' }],
    ['rebase', {}],
  ] as [string, any][]) {
    const prompt = orch.turnPrompt(reason, task, extra);
    assert.match(prompt, /Standing instructions from the human/, reason);
    assert.ok(prompt.includes(RULE), reason);
    // After the guardrails, so it reads as an addition to them, not a preface
    // the rest of the prompt can bury.
    assert.ok(prompt.indexOf(RULE) > prompt.indexOf('Never commit to the base branch'), reason);
  }
  // ...and ahead of the request/instructions the turn is actually about.
  const initial = orch.turnPrompt('initial', task);
  assert.ok(initial.indexOf(RULE) < initial.indexOf('Feature request:'));
});

test('read live: editing the setting steers the next turn, and whitespace-only is ignored', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);

  orch.saveSettings({ additionalPrompt: RULE });
  assert.ok(orch.turnPrompt('initial', task).includes(RULE));

  orch.saveSettings({ additionalPrompt: '   \n ' });
  assert.doesNotMatch(orch.turnPrompt('initial', task), /Standing instructions/);
});

test('side questions are not work, so they do not carry it', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  orch.saveSettings({ additionalPrompt: RULE });

  const { turnId } = orch.askSideQuestion({
    taskId: task.id,
    file: 'orchestrator/src/prompts.ts',
    startLine: 1,
    endLine: 2,
    snippet: '// builds the prompt',
    body: 'why here?',
  });
  const turn = orch.db.prepare<TurnRow>(`SELECT * FROM turn WHERE id=?`).get(turnId)!;
  assert.equal(turn.reason, 'side_question');
  assert.doesNotMatch(turn.prompt, /Standing instructions/);
  assert.ok(!turn.prompt.includes(RULE));
});
