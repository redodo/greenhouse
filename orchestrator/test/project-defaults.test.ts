// What a newly created project has switched on. Memories (Claude Code's
// persistent per-project auto-memory) default to on, and the reason this needs
// a test rather than just a column DEFAULT is the second case below: SQLite has
// no ALTER COLUMN, so an install created before the default changed still has
// `memories_enabled INTEGER NOT NULL DEFAULT 0` in its stored table
// declaration. Only createProject writing the value explicitly makes a new
// project mean the same thing on both.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { Orchestrator } = await import('../src/orchestrator.ts');

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-project-defaults-test-'));
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q']);
  return { home, gitDir: path.join(repo, '.git'), dbPath: path.join(home, 'db.sqlite') };
}

async function makeOrch(home: string, dbPath: string) {
  const orch = await Orchestrator.open({
    dbPath,
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    projectsDir: path.join(home, 'projects'),
    lspTreesRoot: path.join(home, 'lsp-trees'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  return orch;
}

test('a new project remembers things, and can still be told not to', async () => {
  const { home, gitDir, dbPath } = makeHome();
  const orch = await makeOrch(home, dbPath);
  const project = orch.createProject({ name: 'p', hostGitDir: gitDir });
  assert.equal(project.memories_enabled, 1);

  const off = orch.updateProject(project.id, { memoriesEnabled: false });
  assert.equal(off!.memories_enabled, 0);
  // ...and the choice survives a restart, rather than the default reasserting
  // itself over an existing project.
  assert.equal((await makeOrch(home, dbPath)).getProject(project.id)!.memories_enabled, 0);
});

test('a database whose column predates the default still gets it', async () => {
  const { home, gitDir, dbPath } = makeHome();
  // The `project` table as it was before memories_enabled existed, plus the
  // column added the way that release's migrate() added it. openDb's CREATE
  // TABLE IF NOT EXISTS leaves this table alone and its migrate() skips a
  // column that is already there, so the DEFAULT 0 below is what an old
  // install's INSERT would pick up.
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE project (
      id               TEXT PRIMARY KEY,
      name             TEXT NOT NULL,
      host_gitdir      TEXT NOT NULL,
      last_used_branch TEXT,
      context_dirs     TEXT,
      request_query_enabled INTEGER NOT NULL DEFAULT 1,
      created_at       INTEGER NOT NULL,
      updated_at       INTEGER NOT NULL
    );
    ALTER TABLE project ADD COLUMN memories_enabled INTEGER NOT NULL DEFAULT 0;
  `);
  db.close();

  const project = (await makeOrch(home, dbPath)).createProject({ name: 'p', hostGitDir: gitDir });
  assert.equal(project.memories_enabled, 1);
});
