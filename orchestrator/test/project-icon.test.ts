// A project's nav-rail icon (`project.icon`): the emoji or the picture the human
// picked in Project settings. Two things about it are the orchestrator's own.
//
// What the column may hold, since it is one column for two kinds of value: an
// emoji is stored as the glyph, a picture as the `attachment://img/<uuid>.<ext>`
// URL the app saved it under, and anything else is refused rather than kept as
// text a rail item would try to draw.
//
// And who owns the file behind a picture. It lands in the shared attachments
// store, which nothing but a request's deletion used to reclaim from, so an icon
// that is replaced or cleared, and a project that is deleted, each give their
// picture back — while a picture a request still references stays put.
//
// Run with:  node --experimental-test-module-mocks --test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Deleting the project below deletes its one draft, whose teardown reaches for
// `podman unshare rm`: there is no workspace (a draft never got one) and no
// podman here, so that single call is stubbed and the rest of the layer stays
// real and unused, the way prune-empty-drafts.test.ts does it.
const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
const podman = await import(podmanUrl);
mock.module(podmanUrl, { namedExports: { ...podman, rmWorkspace: async () => {} } });

const { Orchestrator, normalizeProjectIcon } = await import('../src/orchestrator.ts');

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-project-icon-test-'));
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q']);
  const attachmentsDir = path.join(home, 'attachments');
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir,
    projectsDir: path.join(home, 'projects'),
    lspTreesRoot: path.join(home, 'lsp-trees'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  return { orch, gitDir: path.join(repo, '.git'), attachmentsDir };
}

// A stored picture, and the URL that names it.
function storePicture(attachmentsDir: string, name: string) {
  fs.writeFileSync(path.join(attachmentsDir, name), 'PNG');
  return `attachment://img/${name}`;
}

test('a project starts with no icon, and takes an emoji or a stored picture', async () => {
  const { orch, gitDir, attachmentsDir } = await makeOrch();
  const project = orch.createProject({ name: 'greenhouse', hostGitDir: gitDir });
  assert.equal(project.icon, null);

  assert.equal(orch.updateProject(project.id, { icon: '🌱' })!.icon, '🌱');
  const url = storePicture(attachmentsDir, 'aaaaaaaa-1111.png');
  assert.equal(orch.updateProject(project.id, { icon: url })!.icon, url);
  // Cleared back to the disc of initials, which is what an empty value means.
  assert.equal(orch.updateProject(project.id, { icon: '' })!.icon, null);
  // A patch that says nothing about the icon leaves it alone.
  orch.updateProject(project.id, { icon: '🌿' });
  assert.equal(orch.updateProject(project.id, { name: 'renamed' })!.icon, '🌿');
});

test('what the icon column refuses', () => {
  assert.equal(normalizeProjectIcon(null), null);
  assert.equal(normalizeProjectIcon('  '), null);
  assert.equal(normalizeProjectIcon('🌱'), '🌱');
  // A flag or a skin tone is several code points, so short-but-not-one-char is fine.
  assert.equal(normalizeProjectIcon('🇳🇱'), '🇳🇱');
  // A sentence is not an icon, and neither is a path or another scheme dressed
  // up as one: a rail item draws whatever this returns.
  assert.throws(() => normalizeProjectIcon('my project'), /one emoji/);
  assert.throws(() => normalizeProjectIcon('🌱🌿🍀🌵🌳🌻🌸🍄🐝🦋🐢🦉🌱'), /one emoji/);
  assert.throws(() => normalizeProjectIcon('attachment://img/../../etc/passwd'), /stored image/);
  assert.throws(() => normalizeProjectIcon('attachment://file/aaaa-1.pdf'), /stored image/);
});

test('the picture an icon stops naming is reclaimed, and a shared one is not', async () => {
  const { orch, gitDir, attachmentsDir } = await makeOrch();
  const project = orch.createProject({ name: 'greenhouse', hostGitDir: gitDir });
  const first = storePicture(attachmentsDir, 'aaaaaaaa-1111.png');
  const second = storePicture(attachmentsDir, 'bbbbbbbb-2222.png');

  orch.updateProject(project.id, { icon: first });
  orch.updateProject(project.id, { icon: second });
  assert.equal(fs.existsSync(path.join(attachmentsDir, 'aaaaaaaa-1111.png')), false);
  assert.equal(fs.existsSync(path.join(attachmentsDir, 'bbbbbbbb-2222.png')), true);

  // A request wearing the same picture in its text keeps it alive past the
  // project: the reclaim only unlinks a file nothing names any more, and
  // `project.icon` is now one of the columns it asks.
  const shared = storePicture(attachmentsDir, 'cccccccc-3333.png');
  orch.updateProject(project.id, { icon: shared });
  const draft = orch.createDraft({ projectId: project.id });
  orch.updateDraft(draft, { requestText: `here it is\n\n![screenshot](${shared})\n` });
  orch.updateProject(project.id, { icon: '🌱' });
  assert.equal(fs.existsSync(path.join(attachmentsDir, 'cccccccc-3333.png')), true);

  // Deleting the project takes its own picture with it.
  const own = storePicture(attachmentsDir, 'dddddddd-4444.png');
  orch.updateProject(project.id, { icon: own });
  await orch.deleteProject(project.id);
  assert.equal(fs.existsSync(path.join(attachmentsDir, 'dddddddd-4444.png')), false);
});
