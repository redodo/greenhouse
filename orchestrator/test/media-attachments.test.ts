// Audio/video attachments, both legs (mcp-contract.md §7 "Audio & video"): the
// in-container pre-validation of a clip reference, and the host-side copy-out
// that turns it into an `attachment://media/` URL the review plays with a real
// player. A clip may be written either as a Markdown image (the screenshot form)
// or as a plain Markdown link (the drawing form) — the extension is what says
// it's media, so both are accepted, and these tests hold that open at both ends.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractAttachments } from '../src/attachments.ts';

const SRC = new URL('../sandbox/mcp-server/server.js', import.meta.url).pathname;
let root: string;
let serverJs: string;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-media-test-'));
  serverJs = path.join(root, 'server.js');
  fs.copyFileSync(SRC, serverJs);
  fs.mkdirSync(path.join(root, 'repo', '.agent'), { recursive: true });
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const signalFile = () => path.join(root, 'repo', '.agent', 'signals.jsonl');

function rpc(method: string, params: unknown) {
  return new Promise<any>((resolve, reject) => {
    const p = spawn('node', [serverJs], {
      env: { ...process.env, SIGNAL_FILE: signalFile(), TASK_ID: 'task1' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let buf = '';
    p.stdout!.on('data', (d: Buffer) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop()!;
      for (const line of lines) {
        const msg = JSON.parse(line);
        if (msg.id !== 1) continue;
        p.kill();
        resolve(msg.error ? { error: msg.error } : { result: msg.result });
      }
    });
    p.on('error', reject);
    p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n');
  });
}

const callTool = (name: string, args: Record<string, unknown>) => rpc('tools/call', { name, arguments: args });

// Not real media — nothing in-container or host-side decodes a clip, both ends
// only ever stat and copy the file (the player in the review is what reads it).
const CLIP = Buffer.from('not really a webm, but a real file');

test('a clip validates in either form, wherever it sits in the container', async () => {
  fs.rmSync(signalFile(), { force: true });
  // Outside the checkout on purpose: a clip is copied out, so — like a drawing,
  // unlike a doc — it never has to be committed and /tmp is fine.
  const video = path.join(root, 'demo.webm');
  const audio = path.join(root, 'narration.wav');
  fs.writeFileSync(video, CLIP);
  fs.writeFileSync(audio, CLIP);

  const asImage = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: `Recorded it: ![demo](${video})`,
  });
  assert.ok(!asImage.error, asImage.error && asImage.error.message);

  const asLink = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: `Have a listen: [narration.wav](${audio})`,
  });
  assert.ok(!asLink.error, asLink.error && asLink.error.message);
});

test('a bad clip reference is refused in-turn, with the mistake named', async () => {
  const missing = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: `![demo](${path.join(root, 'gone.webm')})`,
  });
  assert.match(missing.error.message, /media file not found/);

  const relative = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: '![demo](.agent/demo.webm)',
  });
  assert.match(relative.error.message, /must be absolute/);

  // A container format the review's player can't be trusted with isn't media —
  // it falls through to the image check, whose message now names the clip types
  // so the agent can re-encode rather than guess.
  const unsupported = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: `![demo](${path.join(root, 'demo.mov')})`,
  });
  assert.match(unsupported.error.message, /unsupported image type/);
  assert.match(unsupported.error.message, /webm, mp3, wav/);
});

test('every image-bearing field points the agent at clips too', async () => {
  const { result } = await rpc('tools/list', {});
  const desc = (tool: string, field: string) =>
    result.tools.find((t: { name: string; }) => t.name === tool).inputSchema.properties[field].description;
  // Full mechanics on the submit_for_review tool; the fields name clips among
  // the kinds and point there.
  const mechanics = result.tools.find((t: { name: string; }) => t.name === 'submit_for_review').description;
  assert.match(mechanics, /webm/i, 'the mechanics spell the formats out');
  for (const [tool, field] of [
    ['ask_human', 'context'],
    ['answer_side_question', 'answer'],
    ['reply_to_comment', 'text'],
    ['dispute_comment', 'reasoning'],
  ]) {
    assert.match(desc(tool, field), /clips/, `${tool}.${field} mentions the audio/video option`);
    assert.match(desc(tool, field), /`submit_for_review` tool/, `${tool}.${field} points at the mechanics`);
  }
});

test('the copy-out stores a clip in its own media bucket, from either form', () => {
  const attachmentsDir = path.join(root, 'store');
  const copied: string[] = [];
  const ctx = {
    container: 'task-1',
    attachmentsDir,
    copyOut: (_c: string, from: string, dest: string) => {
      copied.push(from);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, CLIP);
    },
    commit: 'abc123',
    projectId: 'p1',
    preserveRevision: () => {},
  };
  const out = extractAttachments(
    'Watch: ![the flow](/tmp/demo.webm) — and hear it: [narration.mp3](/tmp/narration.mp3)',
    ctx,
  );
  assert.deepEqual(copied, ['/tmp/demo.webm', '/tmp/narration.mp3']);
  const urls = [...out.matchAll(/\(([^)]+)\)/g)].map((m) => m[1]);
  assert.match(urls[0], /^attachment:\/\/media\/[0-9a-f-]+\.webm$/);
  assert.match(urls[1], /^attachment:\/\/media\/[0-9a-f-]+\.mp3$/);
  // The image form keeps its alt text as the caption, the link form its label as
  // the player's name — the renderer shows one or the other above the controls.
  assert.match(out, /!\[the flow\]\(attachment:\/\/media\//);
  assert.match(out, /\[narration\.mp3\]\(attachment:\/\/media\//);
  for (const url of urls) {
    assert.ok(fs.existsSync(path.join(attachmentsDir, path.basename(url))));
  }
});

test('a clip that could not be read reports as an attachment error, not a broken player', () => {
  const ctx = {
    container: 'task-1',
    attachmentsDir: path.join(root, 'store'),
    copyOut: () => {
      throw new Error('no such file in container');
    },
    commit: 'abc123',
    projectId: 'p1',
    preserveRevision: () => {},
  };
  const out = extractAttachments('![demo](/tmp/gone.webm)', ctx);
  assert.match(out, /attachment error: could not read the media file "\/tmp\/gone\.webm"/);
});
