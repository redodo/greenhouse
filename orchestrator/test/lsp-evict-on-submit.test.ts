// A task's LSP session indexes the clone as didOpen'd text, so it is only as
// current as the head it was opened at. submit_for_review is the one signal
// that moves head_commit (the agent landed commits, and the review re-renders
// against the new tree), and a session left running past it keeps answering
// from the previous head's text: definitions and references named by line
// numbers of a checkout that no longer exists. The handler must drop the
// session (keeping the index cache volume, like the idle sweep) exactly when
// the head moved, and leave a warm session alone when it didn't.
//
// Run with:  node --experimental-sqlite --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';
import type { LspNames } from '../src/lsp.ts';

test('a submission that moved the head drops the task LSP session; one that did not, does not', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-lsp-evict-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  const t0 = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'WORKING', 'running', ?, ?)`,
    )
    .run('lspevct1', 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1', 'gh-task-lspevct1',
         path.join(home, 'tasks', 'lspevct1'), t0, t0);

  const closed: { names: LspNames; keepCache: boolean }[] = [];
  orch.lsp.close = async (names: LspNames, { keepCache = false }: { keepCache?: boolean } = {}) => {
    closed.push({ names, keepCache });
  };

  // First submission: head moves null → aaa111 (resolved from the payload here;
  // the scratch task has no clone for rev-parse to read).
  orch.applySignal('lspevct1', {
    type: 'submit_for_review',
    seq: 1,
    payload: { base_branch: 'main', reason: 'initial', head_commit: 'aaa111' },
  });
  assert.equal(closed.length, 1);
  assert.equal(closed[0].names.key, 'task:lspevct1');
  assert.equal(closed[0].names.containerName, 'greenhouse-lsp-lspevct1');
  assert.equal(closed[0].keepCache, true, 'the index cache volume survives a head move');

  // Re-submitting the same head (a reply with no new commits) keeps the warm
  // session: there is nothing stale about it.
  orch.applySignal('lspevct1', {
    type: 'submit_for_review',
    seq: 2,
    payload: { base_branch: 'main', reason: 'addressed_comments', head_commit: 'aaa111' },
  });
  assert.equal(closed.length, 1);

  // Another round of commits moves the head again, and drops the session again.
  orch.applySignal('lspevct1', {
    type: 'submit_for_review',
    seq: 3,
    payload: { base_branch: 'main', reason: 'addressed_comments', head_commit: 'bbb222' },
  });
  assert.equal(closed.length, 2);
});
