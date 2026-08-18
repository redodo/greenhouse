// A **visual image read** in the activity feed: the agent points its `Read` tool
// at a picture, and Claude Code answers the call with an `image` content block
// carrying the exact bytes it showed the model rather than with text. So the
// picture the agent looked at is already in the stream the orchestrator parses —
// nothing is copied out of the container for it — and all activity.js has to do
// is put those bytes where the review can load them (the attachments store,
// content-addressed) and say which step they belong to.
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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { distillCtx, distillEvent, distillLog } from '../src/activity.js';
import { storeActivityImage } from '../src/attachments.js';

let store;
beforeEach(() => {
  store = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-activity-img-'));
});
afterEach(() => fs.rmSync(store, { recursive: true, force: true }));

const ctx = () => distillCtx({ saveImage: (data, mime) => storeActivityImage(data, mime, store) });

const readCall = (id, file) => ({
  type: 'assistant',
  message: { id: `msg-${id}`, content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: file } }] },
});
const picture = (id, bytes, mediaType = 'image/png') => ({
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
const stored = () => fs.readdirSync(store);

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
  assert.match(result.image, /^attachment:\/\/img\/[0-9a-f]{64}\.png$/);
  // Content-addressed, and byte-for-byte what the model was shown.
  const name = result.image.split('/').pop();
  assert.equal(name, `${createHash('sha256').update(bytes).digest('hex')}.png`);
  assert.deepEqual(fs.readFileSync(path.join(store, name)), bytes);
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
  assert.match(item.image, /^attachment:\/\/img\//);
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

test('re-distilling a log never writes to the store, and still names the picture', () => {
  const bytes = Buffer.from('a frame the agent looked at');
  const log = [readCall('toolu_1', '/tmp/frame.png'), picture('toolu_1', bytes)]
    .map((ev) => JSON.stringify(ev))
    .join('\n');

  // distillLog backfills a task whose activity.jsonl predates this feature — a
  // read path, which must not start writing files.
  const items = distillLog(log);

  assert.deepEqual(items.map((i) => i.text), ['/tmp/frame.png', '/tmp/frame.png']);
  assert.equal(items[1].image, undefined);
  assert.deepEqual(stored(), []);
});

test('storeActivityImage refuses what it cannot store', () => {
  assert.equal(storeActivityImage('', 'image/png', store), null);
  assert.equal(storeActivityImage('AAAA', '', store), null);
  assert.equal(storeActivityImage('AAAA', 'application/pdf', store), null);
  assert.equal(storeActivityImage('AAAA', 'image/png', ''), null);
  assert.deepEqual(stored(), []);
});
