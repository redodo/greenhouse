// A **visual image read** in the activity feed: the agent points its `Read` tool
// at a picture, and Claude Code answers the call with an `image` content block
// carrying the exact bytes it showed the model rather than with text. So the
// picture the agent looked at is already in the stream the orchestrator parses —
// nothing is copied out of the container for it — and all activity.ts has to do
// is put those bytes where the feed can load them (the request's own workspace,
// content-addressed, so Adopt/Merge take them with it) and say which step they
// belong to.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// The events below are the shape a real turn emits, taken from a real
// turn-<id>.stream.jsonl: an `assistant` event whose `tool_use` names the file,
// then a `user` event whose `tool_result` carries
// `{type:'image', source:{type:'base64', media_type, data}}` and no text at all.
// Nothing decodes the bytes on this side, so the fixtures are short opaque
// buffers rather than real PNGs.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { distillCtx, distillEvent, distillLog } from '../src/activity.ts';
import { ACTIVITY_IMAGES_DIR, readActivityImage, storeActivityImage } from '../src/attachments.ts';
import { Orchestrator } from '../src/orchestrator.ts';
import type { ActivityItem } from '../src/activity.ts';

// A stand-in for one request's workspace — the directory `destroyTask` wipes,
// which is the whole of a picture's lifetime.
const TASK = 'a1b2c3d4';
let workspace: string;
beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-activity-img-'));
});
afterEach(() => fs.rmSync(workspace, { recursive: true, force: true }));

const ctx = () =>
  distillCtx({ saveImage: (data: any, mime) => storeActivityImage(data, mime, workspace, TASK) });

const readCall = (id: string, file: string) => ({
  type: 'assistant',
  message: { id: `msg-${id}`, content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: file } }] },
});
const picture = (id: string, bytes: Buffer<ArrayBuffer>, mediaType = 'image/png') => ({
  type: 'user',
  message: {
    content: [
      {
        type: 'tool_result',
        tool_use_id: id,
        content: [{ type: 'image', source: { type: 'base64', media_type: mediaType, data: bytes.toString('base64') } }],
      },
    ],
  },
});
// What the request is holding: the pictures under its workspace, if any.
const stored = () => {
  try {
    return fs.readdirSync(path.join(workspace, ACTIVITY_IMAGES_DIR));
  } catch {
    return [];
  }
};

test('a visual read keeps its picture, and the step says which file it is of', () => {
  const bytes = Buffer.from('\x89PNG pretend-screenshot bytes');
  const c = ctx();
  const [call] = distillEvent(readCall('toolu_1', '/tmp/shot.png'), c);
  const [result] = distillEvent(picture('toolu_1', bytes), c);

  assert.deepEqual(call, { kind: 'tool', tool: 'Read', text: '/tmp/shot.png' });
  // The result of a visual read has no text of its own — that blank step is what
  // the feed used to render — so it names the picture it is of instead, which is
  // also what pairs it with the call above (app ActivityPane's mergeImageReads).
  assert.equal(result.text, '/tmp/shot.png');
  // The URL names the request the picture belongs to, which is where it is kept.
  assert.match(result.image!, new RegExp(`^attachment://act/${TASK}/[0-9a-f]{64}\\.png$`));
  // Content-addressed, and byte-for-byte what the model was shown.
  const name = result.image!.split('/').pop();
  assert.equal(name, `${createHash('sha256').update(bytes).digest('hex')}.png`);
  assert.deepEqual(fs.readFileSync(path.join(workspace, ACTIVITY_IMAGES_DIR, name)), bytes);
});

test('a picture goes when the request does — nothing outlives the workspace', () => {
  const bytes = Buffer.from('a screenshot of the app the agent just built');
  const c = ctx();
  distillEvent(readCall('toolu_1', '/tmp/shot.png'), c);
  const [result] = distillEvent(picture('toolu_1', bytes), c);
  const id = result.image!.split('/').pop();

  // While the request is alive the bytes come back (the Greenhouse API's
  // read_activity_image, given the workspaces that still exist).
  assert.equal(readActivityImage(id!, [workspace])!.size, bytes.length);

  // Adopt/Merge wipe the workspace (destroyTask's rmWorkspace); the picture is
  // in it, so it goes too, and the id stops answering rather than pointing at a
  // file the install would have kept forever.
  fs.rmSync(workspace, { recursive: true, force: true });
  assert.equal(readActivityImage(id!, [workspace])!, null);
});

test('the same picture read again is the same stored file, not a second copy', () => {
  const bytes = Buffer.from('one screenshot, looked at twice');
  const c = ctx();
  distillEvent(readCall('toolu_1', '/tmp/shot.png'), c);
  const [first] = distillEvent(picture('toolu_1', bytes), c);
  distillEvent(readCall('toolu_2', '/tmp/shot.png'), c);
  const [again] = distillEvent(picture('toolu_2', bytes), c);

  assert.equal(again.image, first.image);
  assert.equal(stored().length, 1);
});

test('parallel reads keep their own paths, whatever order the results come back', () => {
  const c = ctx();
  // Two reads issued in one assistant event, the way parallel tool calls arrive.
  const both = {
    type: 'assistant',
    message: {
      id: 'msg-1',
      content: [
        { type: 'tool_use', id: 'toolu_a', name: 'Read', input: { file_path: '/tmp/a.png' } },
        { type: 'tool_use', id: 'toolu_b', name: 'Read', input: { file_path: '/tmp/b.png' } },
      ],
    },
  };
  assert.equal(distillEvent(both, c).length, 2);
  const [second] = distillEvent(picture('toolu_b', Buffer.from('bbbb')), c);
  const [first] = distillEvent(picture('toolu_a', Buffer.from('aaaa')), c);

  assert.equal(second.text, '/tmp/b.png');
  assert.equal(first.text, '/tmp/a.png');
  assert.notEqual(first.image, second.image);
});

test('a tool result carrying both text and an image keeps its text', () => {
  const c = ctx();
  const ev = {
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'toolu_mcp',
          content: [
            { type: 'text', text: 'captured the window' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from('x').toString('base64') } },
          ],
        },
      ],
    },
  };
  const [item] = distillEvent(ev, c);

  // An MCP tool that answers with a screenshot has no `Read` path to be labelled
  // with, and its own words are the better label anyway.
  assert.equal(item.text, 'captured the window');
  assert.match(item.image!, /^attachment:\/\/act\//);
});

test('an unusable picture costs the step its image, not the turn', () => {
  const c = ctx();
  distillEvent(readCall('toolu_1', '/tmp/shot.tiff'), c);
  const [item] = distillEvent(picture('toolu_1', Buffer.from('tiff'), 'image/tiff'), c);

  assert.equal(item.image, undefined);
  assert.equal(item.text, '/tmp/shot.tiff'); // still says what the agent looked at
  assert.deepEqual(stored(), []);
});

test('nothing is written for a read of an ordinary text file', () => {
  const c = ctx();
  distillEvent(readCall('toolu_1', 'src/index.js'), c);
  const [item] = distillEvent(
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'export default 1;\n' }] } },
    c,
  );

  assert.equal(item.text, 'export default 1;');
  assert.equal(item.image, undefined);
  assert.deepEqual(stored(), []);
});

test('re-distilling a log never writes a picture, and still names one', () => {
  const bytes = Buffer.from('a frame the agent looked at');
  const log = [readCall('toolu_1', '/tmp/frame.png'), picture('toolu_1', bytes)]
    .map((ev) => JSON.stringify(ev))
    .join('\n');

  // distillLog backfills a request whose activity.jsonl predates this feature — a
  // read path, which must not start writing files.
  const items = distillLog(log);

  assert.deepEqual(items.map((i) => i.text), ['/tmp/frame.png', '/tmp/frame.png']);
  assert.equal(items[1].image, undefined);
  assert.deepEqual(stored(), []);
});

test('storeActivityImage refuses what it cannot store', () => {
  assert.equal(storeActivityImage('', 'image/png', workspace, TASK), null);
  assert.equal(storeActivityImage('AAAA', '', workspace, TASK), null);
  assert.equal(storeActivityImage('AAAA', 'application/pdf', workspace, TASK), null);
  assert.equal(storeActivityImage('AAAA', 'image/png', '', TASK), null);
  assert.equal(storeActivityImage('AAAA', 'image/png', workspace, ''), null);
  assert.deepEqual(stored(), []);
});

test('the snapshot Adopt/Merge keeps has the steps, but not their pictures', (t) => {
  // persistActivity freezes the feed into the DB just before destroyTask wipes
  // the workspace. The pictures are IN that workspace, so a snapshot that kept
  // pointing at them would be a dead reference — and keeping them for the life of
  // the install is exactly what a request's screenshots are not for.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-persist-act-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  t.after(() => {
    orch.stop();
    fs.rmSync(home, { recursive: true, force: true });
  });
  orch.tick = () => {};
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  // A commit on `main`: a request names a base branch, and createTask checks that
  // branch really exists in the host repo.
  execFileSync('git', [
    '-C', repo, '-c', 'user.name=Ada Lovelace', '-c', 'user.email=ada@host.local',
    'commit', '-q', '--allow-empty', '-m', 'initial',
  ]);
  const project = orch.createProject({ name: 'toolbox', hostGitDir: path.join(repo, '.git') });
  const id = orch.createTask({
    projectId: project.id,
    title: 'look',
    requestText: 'go',
    baseBranch: 'main',
  });

  const ws = orch.requireTask(id).workspace_dir;
  fs.mkdirSync(ws, { recursive: true });
  const url = storeActivityImage(Buffer.from('shot').toString('base64'), 'image/png', ws, id);
  fs.writeFileSync(
    path.join(ws, 'activity.jsonl'),
    [
      { kind: 'tool', tool: 'Read', text: '/tmp/shot.png', ts: 1 },
      { kind: 'result', text: '/tmp/shot.png', image: url, ts: 2 },
    ]
      .map((i) => JSON.stringify(i))
      .join('\n') + '\n',
  );

  // Live, the feed has the picture…
  assert.equal(orch.getActivity({ taskId: id }).items[1].image, url);

  orch.persistActivity(id);
  const snapshot = JSON.parse(orch.requireTask(id).activity_log!);
  // …snapshotted, it has every step, and every step's text, and no picture.
  assert.deepEqual(
    snapshot.map((i: ActivityItem) => [i.kind, i.text]),
    [
      ['tool', '/tmp/shot.png'],
      ['result', '/tmp/shot.png'],
    ],
  );
  assert.deepEqual(snapshot.map((i: ActivityItem) => i.image), [undefined, undefined]);
});
