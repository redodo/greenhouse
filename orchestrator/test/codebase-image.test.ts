// `readCodebaseImage` — the bytes behind an image a Markdown doc in the repo
// embeds in its own committed body (`![alt](./flow.svg)`, rendered by the app's
// markdown.tsx). Unlike an agent's attachment there is nothing to copy out of a
// container: the path is raw repo content, so it's read the same two ways
// readCodebaseFile is (working tree off disk, or the blob at a revision) and
// handed back as a `data:` URI the renderer's img-src CSP already allows.
//
// Run with:  node --experimental-test-module-mocks --test
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Orchestrator } from '../src/orchestrator.ts';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>';

// A project over a real (tiny) repo with a design doc and its diagram committed,
// then the diagram edited in the working tree — so "at a revision" and "off
// disk" are distinguishable.
async function makeProject() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-cbimage-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  const repo = path.join(home, 'repo');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  fs.mkdirSync(path.join(repo, 'design'), { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(repo, 'design', 'notes.md'), '# Plan\n\n![the flow](./flow.svg)\n');
  fs.writeFileSync(path.join(repo, 'design', 'flow.svg'), SVG);
  git('add', '-A');
  git('commit', '-qm', 'docs');
  fs.writeFileSync(path.join(repo, 'design', 'flow.svg'), SVG.replace('rect', 'circle'));
  const project = orch.createProject({ name: 'p', hostGitDir: path.join(repo, '.git') });
  return { orch, projectId: project.id, repo };
}

const decode = (dataUrl: string) => {
  const m = /^data:([^;]+);base64,(.*)$/.exec(dataUrl);
  assert.ok(m, `not a data URI: ${dataUrl}`);
  return { mime: m[1], text: Buffer.from(m[2], 'base64').toString('utf8') };
};

test('reads an image out of the working tree as a data URI, typed by extension', async () => {
  const { orch, projectId } = await makeProject();
  const res = orch.readCodebaseImage(projectId, 'design/flow.svg', null);
  assert.equal(res.path, 'design/flow.svg');
  const { mime, text } = decode(res.dataUrl);
  assert.equal(mime, 'image/svg+xml');
  // The working tree's copy, not the committed one.
  assert.match(text, /circle/);
});

test('reads the blob at a revision, so the picture matches the prose', async () => {
  const { orch, projectId } = await makeProject();
  const { text } = decode(orch.readCodebaseImage(projectId, 'design/flow.svg', 'main').dataUrl);
  assert.match(text, /rect/);
});

test('a binary image comes back byte-for-byte', async () => {
  const { orch, projectId, repo } = await makeProject();
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  fs.writeFileSync(path.join(repo, 'design', 'shot.png'), png);
  const res = orch.readCodebaseImage(projectId, 'design/shot.png', null);
  const b64 = res.dataUrl.slice('data:image/png;base64,'.length);
  assert.equal(Buffer.from(b64, 'base64').compare(png), 0);
});

test('refuses anything that is not an image, at a revision or on disk', async () => {
  const { orch, projectId } = await makeProject();
  assert.throws(() => orch.readCodebaseImage(projectId, 'design/notes.md', null), /not an image/);
  assert.throws(() => orch.readCodebaseImage(projectId, 'design/notes.md', 'main'), /not an image/);
});

test('refuses a path that escapes the repository', async () => {
  const { orch, projectId } = await makeProject();
  assert.throws(
    () => orch.readCodebaseImage(projectId, '../../etc/evil.png', null),
    /escapes repository/,
  );
});

test('reports a missing file rather than returning an empty image', async () => {
  const { orch, projectId } = await makeProject();
  assert.throws(() => orch.readCodebaseImage(projectId, 'design/nope.png', null), /ENOENT|not a file/);
  assert.throws(() => orch.readCodebaseImage(projectId, 'design/nope.png', 'main'), /not a file at/);
});

// `readSourceImage` — the same read against a *task's* clone, which is where a
// file sheet opened from a diff's file header looks. readSourceFile can't serve it: it
// utf8-decodes, so a PNG came back as mojibake.
async function makeTaskWithImage(bytes: string | Buffer<ArrayBuffer>, name: string) {
  const { orch, projectId } = await makeProject();
  orch.tick = () => {}; // no scheduler, no podman
  const taskId = orch.createTask({ title: 't', requestText: 'r', baseBranch: 'main', projectId });
  const clone = path.join(orch.requireTask(taskId).workspace_dir, 'repo', 'design');
  fs.mkdirSync(clone, { recursive: true });
  fs.writeFileSync(path.join(clone, name), bytes);
  return { orch, taskId };
}

test('reads an image out of a task clone byte-for-byte', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const { orch, taskId } = await makeTaskWithImage(png, 'added.png');
  const res = orch.readSourceImage({ kind: 'task', taskId }, 'design/added.png');
  assert.equal(res.path, 'design/added.png');
  const b64 = res.dataUrl.slice('data:image/png;base64,'.length);
  assert.equal(Buffer.from(b64, 'base64').compare(png), 0);
});

test('a task image read refuses a non-image and a path escaping the clone', async () => {
  const { orch, taskId } = await makeTaskWithImage(SVG, 'flow.svg');
  assert.equal(decode(orch.readSourceImage({ kind: 'task', taskId }, 'design/flow.svg').dataUrl).mime, 'image/svg+xml');
  assert.throws(() => orch.readSourceImage({ kind: 'task', taskId }, 'design/notes.md'), /not an image/);
  assert.throws(() => orch.readSourceImage({ kind: 'task', taskId }, '../../etc/evil.png'), /escapes tree/);
});
