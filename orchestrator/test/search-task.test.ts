// The review's search sheet greps a *task's* tree (design/side-sheets.md §1), not
// the host repo's: a reviewer searching a string they selected in the diff must
// find it where the agent left it. This pins that searchSource reads the task's own
// clone, and that content and filename matches come back in the same shape the
// Codebase tab's search returns.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';
import type { SearchHit } from '../src/git.ts';

// The content half of the search shells out to ripgrep, which the host either
// has or doesn't (searchWorkingTree reports its absence rather than throwing) —
// so skip that case instead of failing on a machine without it.
const HAVE_RG = spawnSync('rg', ['--version']).status === 0;

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-searchtask-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  return orch;
}

// A submitted task whose clone is a real (tiny) git repo — the search honors
// .gitignore, so the tree has to be one for the ignored-file case to mean
// anything.
function seedTask(orch: Orchestrator, files: Record<string, string>) {
  const id = 'search001';
  const workspace = path.join(orch.config.tasksRoot, id);
  const repo = path.join(workspace, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), content);
  }
  execFileSync('git', ['-C', repo, 'init', '-q']);
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,head_commit,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'AWAITING_REVIEW', 'running', ?, ?, ?)`,
    )
    .run(id, 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1', workspace, 'headsha', t, t);
  return id;
}

const SKIP_NO_RG = { skip: HAVE_RG ? false : 'ripgrep (rg) not installed' };

test('searches the task clone, with filename matches alongside the content hits', SKIP_NO_RG, async () => {
  const orch = await makeOrch();
  const id = seedTask(orch, {
    'src/greet.js': 'export function greet(name) {\n  return `hi ${name}`;\n}\n',
    'src/other.js': '// nothing to find here\n',
    'notes/greet.md': 'greet() is the entry point\n',
    '.gitignore': 'build/\n',
    'build/greet.js': 'greet(); // generated, ignored\n',
  });

  const res = await orch.searchSource({ kind: 'task', taskId: id }, 'greet');

  assert.equal(res.error, undefined);
  // Content hits, repo-relative and in path order (searchWorkingTree sorts, so
  // the same query lists the same hits the same way every time).
  assert.deepEqual(
    res.results.map((r: SearchHit) => `${r.path}:${r.line}`),
    ['notes/greet.md:1', 'src/greet.js:1'],
  );
  // Each carries the matched span, for the renderer to <mark>.
  assert.deepEqual(res.results.find((r: { path: string; }) => r.path === 'src/greet.js').ranges, [[16, 21]]);
  // A .gitignore'd copy isn't part of the tree under review, so it isn't a hit.
  assert.ok(!res.results.some((r: { path: string; }) => r.path.startsWith('build/')));
  // Filename matches ride along, ranked the same way searchCodebase ranks them.
  assert.deepEqual(
    res.fileMatches.map((f: { path: any; }) => f.path),
    ['src/greet.js', 'notes/greet.md'],
  );
  orch.stop?.();
});

test('a task that does not exist is an error, not a search of some other tree', async () => {
  const orch = await makeOrch();
  await assert.rejects(() => orch.searchSource({ kind: 'task', taskId: 'nope' }, 'x'), /no such task/);
  orch.stop?.();
});
