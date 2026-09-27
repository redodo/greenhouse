// A human's pasted screenshot lives in the attachments store, not in the message
// (design/mcp-contract.md §7). This covers the three pieces of that which are on
// this side of the process boundary — the renderer's own half, saving the paste,
// is app/src/renderer/src/attachments.test.tsx:
//
//   1. the one-time migration that moves an already-stored inline `data:` image
//      out of the row it was written in and leaves an `attachment://img/` URL,
//   2. mountEmbeddedAttachments materializing such a URL as a real file in the
//      clone, so the agent opens a picture rather than a dead reference,
//   3. deleting a request reclaiming the store files nothing else names.
//
// Run with:  node --experimental-test-module-mocks --test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDb } from '../src/db.ts';
import {
  mountEmbeddedAttachments,
  removeStoredAttachments,
  storeInlineImages,
  storedAttachmentNames,
} from '../src/attachments.ts';

// Deleting a request tears its workspace down with `podman unshare rm` — there's
// no workspace here (a draft never got one) and no podman in the test env, so
// that one call is stubbed out; the rest of the podman layer stays real.
const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
const podman = await import(podmanUrl);
mock.module(podmanUrl, { namedExports: { ...podman, rmWorkspace: async () => {} } });

const { Orchestrator } = await import('../src/orchestrator.ts');

// A real (tiny) PNG, so the bytes that come back out can be compared to it.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const PNG_URI = `data:image/png;base64,${PNG.toString('base64')}`;
const PNG_NAME = `${createHash('sha256').update(PNG).digest('hex')}.png`;

const tmp = (tag: string) => fs.mkdtempSync(path.join(os.tmpdir(), `greenhouse-${tag}-`));

test('an inline screenshot becomes a stored file and an attachment:// URL', () => {
  const dir = path.join(tmp('inline'), 'attachments');
  const out = storeInlineImages(`look:\n\n![screenshot](${PNG_URI})\n`, dir);
  assert.equal(out, `look:\n\n![screenshot](attachment://img/${PNG_NAME})\n`);
  assert.deepEqual(fs.readFileSync(path.join(dir, PNG_NAME)), PNG);

  // Content-addressed: the same picture in a second row is the same file, so a
  // message, the request text and every turn prompt built from them share one.
  const again = storeInlineImages(`![screenshot](${PNG_URI})`, dir);
  assert.equal(again, `![screenshot](attachment://img/${PNG_NAME})`);
  assert.deepEqual(fs.readdirSync(dir), [PNG_NAME]);

  // Everything that isn't a base64 image is left byte-for-byte alone — a file
  // attachment's link, an already-stored reference, an external image.
  const untouched =
    '[log.txt](data:text/plain;base64,aGk=)\n![a](attachment://img/x.png)\n![b](https://x/y.png)';
  assert.equal(storeInlineImages(untouched, dir), untouched);
  // As is an image whose media type we have no extension for, or whose base64
  // decodes to nothing: a legible inline image beats a broken reference.
  const odd = '![x](data:image/tiff;base64,AAAA)\n![y](data:image/png;base64,=)';
  assert.equal(storeInlineImages(odd, dir), odd);
});

test('the migration rewrites every column a compose box can reach', async () => {
  const home = tmp('migrate');
  const dbPath = path.join(home, 'db.sqlite');
  const attachments = path.join(home, 'attachments');
  const body = `see this\n\n![screenshot](${PNG_URI})\n`;

  let db = await openDb(dbPath);
  const t = Date.now();
  db.prepare(
    `INSERT INTO task (id,project_id,title,request_text,base_branch,host_gitdir,session_id,
                       workspace_dir,lifecycle,run_state,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run('t1', 'p1', 'a request', body, 'main', '/r/.git', 's1', '/w/t1', 'DRAFT', 'idle', t, t);
  db.prepare(`INSERT INTO message (id,task_id,author,kind,body,created_at) VALUES (?,?,?,?,?,?)`)
    .run('m1', 't1', 'human', 'request', body, t);
  db.prepare(`INSERT INTO thread (id,task_id,anchor_commit,anchor_side,status,created_at) VALUES (?,?,?,?,?,?)`)
    .run('th1', 't1', 'abc', 'RIGHT', 'open', t);
  db.prepare(`INSERT INTO comment (id,thread_id,author,body,created_at) VALUES (?,?,?,?,?)`)
    .run('c1', 'th1', 'human', body, t);
  db.prepare(
    `INSERT INTO side_question (id,task_id,file,start_line,end_line,snippet,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run('sq1', 't1', 'a.ts', 1, 2, 'x', t, t);
  db.prepare(`INSERT INTO side_message (id,question_id,author,body,created_at) VALUES (?,?,?,?,?)`)
    .run('sm1', 'sq1', 'human', body, t);
  db.prepare(`INSERT INTO turn (id,task_id,reason,prompt,status,enqueued_at) VALUES (?,?,?,?,?,?)`)
    .run('tu1', 't1', 'initial', body, 'done', t);
  // Drop the ledger, so the reopen below is a database that predates it and the
  // baseline runs against these rows the way it would on a real install. With
  // the ledger in place the baseline is already recorded as applied, which is
  // the whole point of having one and not what this test is about.
  db.exec('DROP TABLE schema_migration');
  db.close();

  db = await openDb(dbPath, { attachmentsDir: attachments });
  const expected = `see this\n\n![screenshot](attachment://img/${PNG_NAME})\n`;
  assert.equal(db.prepare<{ v: string }>(`SELECT request_text AS v FROM task WHERE id='t1'`).get()!.v, expected);
  assert.equal(db.prepare<{ v: string }>(`SELECT body AS v FROM message WHERE id='m1'`).get()!.v, expected);
  assert.equal(db.prepare<{ v: string }>(`SELECT body AS v FROM comment WHERE id='c1'`).get()!.v, expected);
  assert.equal(db.prepare<{ v: string }>(`SELECT body AS v FROM side_message WHERE id='sm1'`).get()!.v, expected);
  assert.equal(db.prepare<{ v: string }>(`SELECT prompt AS v FROM turn WHERE id='tu1'`).get()!.v, expected);
  // Five rows held the same picture; the store holds it once.
  assert.deepEqual(fs.readdirSync(attachments), [PNG_NAME]);
  db.close();

  // Reopening finds nothing left to migrate and changes nothing.
  db = await openDb(dbPath, { attachmentsDir: attachments });
  assert.equal(db.prepare<{ v: string }>(`SELECT body AS v FROM message WHERE id='m1'`).get()!.v, expected);
  assert.deepEqual(fs.readdirSync(attachments), [PNG_NAME]);
  db.close();
});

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
async function makeOrch(tag: string, names: string[]) {
  const home = tmp(tag);
  const attachments = path.join(home, 'attachments');
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: attachments,
  });
  orch.watcher.watch = () => {};
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  // A commit on `main`: a request names a base branch, and createTask checks that
  // branch really exists in the host repo.
  execFileSync('git', [
    '-C', repo, '-c', 'user.name=Ada Lovelace', '-c', 'user.email=ada@host.local',
    'commit', '-q', '--allow-empty', '-m', 'initial',
  ]);
  const project = orch.createProject({ name: 'p', hostGitDir: path.join(repo, '.git') });
  fs.mkdirSync(attachments, { recursive: true });
  for (const n of names) fs.writeFileSync(path.join(attachments, n), 'x');
  return { orch, projectId: project.id, attachments, stored: () => fs.readdirSync(attachments).sort() };
}

test('deleting a draft reclaims the store files nothing else names', async () => {
  const { orch, projectId, stored } = await makeOrch('reclaim', [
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

test('editing a draft reclaims the attachments its text dropped', async () => {
  const { orch, projectId, stored } = await makeOrch('draft-edit', ['aa-1.png', 'bb-2.png']);
  const id = orch.createDraft({ projectId });
  const line = (n: string) => `![screenshot](attachment://img/${n})`;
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

test('a compose box that is not a draft releases its own removed attachment', async () => {
  const { orch, projectId, stored } = await makeOrch('release', ['aa-1.png', 'bb-2.png']);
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

test('deleting an unsent review comment reclaims what it attached', async () => {
  const { orch, projectId, stored } = await makeOrch('thread', ['aa-1.png']);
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
