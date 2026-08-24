// A human's pasted screenshot lives in the attachments store, not in the message
// (design/mcp-contract.md §7). This covers the three pieces of that which are on
// this side of the process boundary — the renderer's own half, saving the paste,
// is app/src/renderer/src/attachments.test.tsx:
//
//   1. mountEmbeddedAttachments materializing an `attachment://img/` URL as a
//      real file in the clone, so the agent opens a picture rather than a dead
//      reference,
//   2. deleting a request reclaiming the store files nothing else names.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  mountEmbeddedAttachments,
  removeStoredAttachments,
  storedAttachmentNames,
} from '../src/attachments.js';

// Deleting a request tears its workspace down with `podman unshare rm` — there's
// no workspace here (a draft never got one) and no podman in the test env, so
// that one call is stubbed out; the rest of the podman layer stays real.
const podmanUrl = new URL('../src/podman.js', import.meta.url).href;
const podman = await import(podmanUrl);
mock.module(podmanUrl, { namedExports: { ...podman, rmWorkspace: async () => {} } });

const { Orchestrator } = await import('../src/orchestrator.js');

// A real (tiny) PNG, so the bytes that come back out can be compared to it.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const PNG_URI = `data:image/png;base64,${PNG.toString('base64')}`;
const PNG_NAME = `${createHash('sha256').update(PNG).digest('hex')}.png`;

const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `greenhouse-${tag}-`));

test('a stored screenshot is materialized in the clone for the agent', () => {
  const home = tmp('mount');
  const attachments = path.join(home, 'attachments');
  const repo = path.join(home, 'repo');
  fs.mkdirSync(attachments, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(attachments, PNG_NAME), PNG);
  fs.writeFileSync(path.join(attachments, 'ab-1.txt'), 'hello');

  const text =
    `fix this\n\n![screenshot](attachment://img/${PNG_NAME})\n` +
    `![screenshot](${PNG_URI})\n[log.txt](attachment://file/ab-1.txt)\n`;
  const out = mountEmbeddedAttachments(text, repo, 'turn9', attachments);

  // Each attachment is now a plain relative path, keyed apart from the others,
  // and the file behind it really is in the clone.
  assert.match(out, /!\[screenshot\]\(\.agent\/review-attachments\/turn9-0\.png\)/);
  assert.match(out, /!\[screenshot\]\(\.agent\/review-attachments\/turn9-1\.png\)/);
  assert.match(out, /\[log\.txt\]\(\.agent\/review-attachments\/turn9-2-log\.txt\)/);
  assert.deepEqual(fs.readFileSync(path.join(repo, '.agent/review-attachments/turn9-0.png')), PNG);
  assert.deepEqual(fs.readFileSync(path.join(repo, '.agent/review-attachments/turn9-1.png')), PNG);
  assert.doesNotMatch(out, /attachment:\/\//);
  assert.doesNotMatch(out, /data:image/);

  // A reference to a file that isn't in the store, and one whose name could
  // walk out of it, are both left as written rather than followed.
  const bad = '![a](attachment://img/../../etc/passwd)\n![b](attachment://img/00000000-0000.png)';
  assert.equal(mountEmbeddedAttachments(bad, repo, 'turn9', attachments), bad);
});

// A real Orchestrator over a temp DB, with `names` already sitting in its store.
function makeOrch(tag, names) {
  const home = tmp(tag);
  const attachments = path.join(home, 'attachments');
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: attachments,
  });
  orch.watcher.watch = () => {};
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q']);
  const project = orch.createProject({ name: 'p', hostGitDir: path.join(repo, '.git') });
  fs.mkdirSync(attachments, { recursive: true });
  for (const n of names) fs.writeFileSync(path.join(attachments, n), 'x');
  return { orch, projectId: project.id, attachments, stored: () => fs.readdirSync(attachments).sort() };
}

test('deleting a draft reclaims the store files nothing else names', async () => {
  const { orch, projectId, stored } = makeOrch('reclaim', [
    'aa-1.png', 'bb-2.png', 'cc-3.excalidraw', 'dd-4.html',
  ]);
  const doomed = orch.createDraft({ projectId });
  orch.updateDraft(doomed, {
    requestText:
      'here\n\n![screenshot](attachment://img/aa-1.png)\n' +
      '![screenshot](attachment://img/bb-2.png)\n[plan.excalidraw](attachment://file/cc-3.excalidraw)\n',
  });
  orch.addMessage(doomed, { author: 'agent', kind: 'submission', body: 'done ![w](attachment://widget/dd-4.html)' });
  // A second request references one of the same files — the picture pasted into
  // two conversations, which the migration's content-addressing makes one file.
  const kept = orch.createDraft({ projectId });
  orch.updateDraft(kept, { requestText: 'also\n\n![screenshot](attachment://img/bb-2.png)\n' });

  assert.equal(await orch.deleteTask(doomed), true);
  assert.deepEqual(stored(), ['bb-2.png']);

  // And once the last reference goes, so does the file.
  assert.equal(await orch.deleteTask(kept), true);
  assert.deepEqual(stored(), []);
});

test('editing a draft reclaims the attachments its text dropped', () => {
  const { orch, projectId, stored } = makeOrch('draft-edit', ['aa-1.png', 'bb-2.png']);
  const id = orch.createDraft({ projectId });
  const line = (n) => `![screenshot](attachment://img/${n})`;
  orch.updateDraft(id, { requestText: `look\n\n${line('aa-1.png')}\n${line('bb-2.png')}\n` });
  assert.deepEqual(stored(), ['aa-1.png', 'bb-2.png']);

  // The human takes one chip off the box; the next autosave writes the text
  // without it, and the file goes with it.
  orch.updateDraft(id, { requestText: `look\n\n${line('bb-2.png')}\n` });
  assert.deepEqual(stored(), ['bb-2.png']);

  // An edit that leaves the attachments alone touches nothing, and neither does
  // a patch with no text in it at all.
  orch.updateDraft(id, { requestText: `look again\n\n${line('bb-2.png')}\n` });
  orch.updateDraft(id, { title: 'renamed' });
  assert.deepEqual(stored(), ['bb-2.png']);
});

test('a compose box that is not a draft releases its own removed attachment', () => {
  const { orch, projectId, stored } = makeOrch('release', ['aa-1.png', 'bb-2.png']);
  // Nothing has been sent, so nothing names either file: this is the reply box
  // and the review composer, whose attachments live only on the strip.
  assert.equal(orch.deleteAttachment('attachment://img/aa-1.png'), true);
  assert.deepEqual(stored(), ['bb-2.png']);

  // The same call for a url a saved draft still holds leaves the file alone —
  // that draft's own save is what reclaims it.
  const id = orch.createDraft({ projectId });
  orch.updateDraft(id, { requestText: 'keep\n\n![screenshot](attachment://img/bb-2.png)\n' });
  orch.deleteAttachment('attachment://img/bb-2.png');
  assert.deepEqual(stored(), ['bb-2.png']);
});

test('deleting an unsent review comment reclaims what it attached', () => {
  const { orch, projectId, stored } = makeOrch('thread', ['aa-1.png']);
  const taskId = orch.createTask({
    projectId, title: 'a request', requestText: 'do it', baseBranch: 'main',
  });
  const threadId = orch.addComment({
    taskId, commit: 'abc1234', file: 'a.ts', line: 3, side: 'RIGHT',
    body: 'see this\n\n![screenshot](attachment://img/aa-1.png)\n',
  });
  assert.deepEqual(stored(), ['aa-1.png']);
  orch.deleteThread({ taskId, threadId });
  assert.deepEqual(stored(), []);
});

test('a reference name is read off a URL, and only ever names a file in the store', () => {
  assert.deepEqual(
    [...storedAttachmentNames('![a](attachment://img/aa-1.png) [b](attachment://file/bb-2.txt)')],
    ['aa-1.png', 'bb-2.txt'],
  );
  // A visual read's picture lives in its request's workspace, not the store —
  // its request id is a second path segment, which this shape excludes.
  assert.deepEqual([...storedAttachmentNames('![a](attachment://act/abcdef12/ab99.png)')], []);
  assert.deepEqual([...storedAttachmentNames('![a](data:image/png;base64,AA==)')], []);

  // And nothing outside the store is removable, however a name is written.
  const dir = tmp('remove');
  const outside = path.join(dir, 'keep.png');
  fs.writeFileSync(outside, 'x');
  fs.mkdirSync(path.join(dir, 'store'));
  assert.equal(removeStoredAttachments(['../keep.png', 'a/b.png', 'no.png'], path.join(dir, 'store')), 0);
  assert.equal(fs.existsSync(outside), true);
});
