// Terminal recordings, both legs (mcp-contract.md §7 "Terminal recordings"): the
// in-container pre-validation of a `.cast` reference, and the host-side copy-out
// that turns it into the `attachment://cast/` URL the review replays. It rides
// the clip mechanism — either Markdown syntax, copied out verbatim, no commit —
// and differs from one in the two things it is checked for here: its own bucket,
// and the smaller ceiling that comes of the review parsing the whole file instead
// of streaming it.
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
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-cast-test-'));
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

// A real asciicast, as short as one can be: a header line and one output event.
// Neither end parses it (the player in the review does) — both only stat and copy
// the file — so what matters here is that it is a real file of a real size.
const CAST =
  JSON.stringify({ version: 3, term: { cols: 80, rows: 24 } }) +
  '\n' +
  JSON.stringify([0.1, 'o', 'greenhouse$ ls\r\n']) +
  '\n';

test('a recording validates in either form, wherever it sits in the container', async () => {
  fs.rmSync(signalFile(), { force: true });
  // Outside the checkout on purpose: a recording is copied out, so /tmp is fine
  // and it never has to be committed.
  const cast = path.join(root, 'demo.cast');
  fs.writeFileSync(cast, CAST);

  const asImage = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: `Recorded the run: ![the demo](${cast})`,
  });
  assert.ok(!asImage.error, asImage.error && asImage.error.message);

  const asLink = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: `Recorded the run: [demo.cast](${cast})`,
  });
  assert.ok(!asLink.error, asLink.error && asLink.error.message);
});

test('a bad recording reference is refused in-turn, with the mistake named', async () => {
  const missing = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: `![demo](${path.join(root, 'gone.cast')})`,
  });
  assert.match(missing.error.message, /recording not found/);
  assert.match(missing.error.message, /asciinema rec/);

  const relative = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: '![demo](.agent/demo.cast)',
  });
  assert.match(relative.error.message, /must be absolute/);

  // The ceiling is the player's, not the copy-out's: 2 MB of text to parse and
  // replay rather than 15 MB of bytes to stream.
  const big = path.join(root, 'long.cast');
  fs.writeFileSync(big, CAST + JSON.stringify([1, 'o', 'x'.repeat(3 * 1024 * 1024)]));
  const tooBig = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: `![demo](${big})`,
  });
  assert.match(tooBig.error.message, /larger than 2 MB/);
});

test('every image-bearing field tells the agent how to record one', async () => {
  const { result } = await rpc('tools/list', {});
  const desc = (tool: string, field: string) =>
    result.tools.find((t: { name: string; }) => t.name === tool).inputSchema.properties[field].description;
  // The mechanics are stated once, on the tool an agent submits with; every
  // free-text field names the option and points there. The whole TOOLS array
  // arrives in one tools/list reply, so the cross-reference is readable at the
  // same moment as the description that carries it.
  const mechanics = result.tools.find((t: { name: string; }) => t.name === 'submit_for_review').description;
  assert.match(mechanics, /asciinema rec/, 'the mechanics name the recorder');
  assert.match(mechanics, /\.cast/, 'the mechanics name the file to attach');
  for (const [tool, field] of [
    ['ask_human', 'context'],
    ['answer_side_question', 'answer'],
    ['reply_to_comment', 'text'],
    ['dispute_comment', 'reasoning'],
  ]) {
    assert.match(desc(tool, field), /terminal recordings/, `${tool}.${field} names the option`);
    assert.match(desc(tool, field), /`submit_for_review` tool/, `${tool}.${field} points at the mechanics`);
  }
});

test('the copy-out stores a recording in its own cast bucket, from either form', () => {
  const attachmentsDir = path.join(root, 'store');
  const copied: string[] = [];
  const ctx = {
    container: 'task-1',
    attachmentsDir,
    copyOut: (_c: string, from: string, dest: string) => {
      copied.push(from);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, CAST);
    },
    commit: 'abc123',
    projectId: 'p1',
    preserveRevision: () => {},
  };
  const out = extractAttachments(
    'Watch it run: ![the run](/tmp/demo.cast) — and the failing one: [before.cast](/tmp/before.cast)',
    ctx,
  );
  assert.deepEqual(copied, ['/tmp/demo.cast', '/tmp/before.cast']);
  const urls = [...out.matchAll(/\(([^)]+)\)/g)].map((m) => m[1]);
  for (const url of urls) {
    assert.match(url, /^attachment:\/\/cast\/[0-9a-f-]+\.cast$/);
    assert.ok(fs.existsSync(path.join(attachmentsDir, path.basename(url))));
  }
  // The image form keeps its alt text as the player's label, the link form its
  // link text — the review shows one or the other above the screen.
  assert.match(out, /!\[the run\]\(attachment:\/\/cast\//);
  assert.match(out, /\[before\.cast\]\(attachment:\/\/cast\//);
});

test('a recording over the ceiling is dropped host-side too, not stored', () => {
  const attachmentsDir = path.join(root, 'store2');
  const ctx = {
    container: 'task-1',
    attachmentsDir,
    copyOut: (_c: string, _from: string, dest: string) => {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, Buffer.alloc(3 * 1024 * 1024, 'x'));
    },
    commit: 'abc123',
    projectId: 'p1',
    preserveRevision: () => {},
  };
  const out = extractAttachments('![demo](/tmp/huge.cast)', ctx);
  assert.match(out, /attachment error: file too large/);
  assert.equal(fs.readdirSync(attachmentsDir).length, 0);
});

test('a recording that could not be read reports as an attachment error', () => {
  const ctx = {
    container: 'task-1',
    attachmentsDir: path.join(root, 'store3'),
    copyOut: () => {
      throw new Error('no such file in container');
    },
    commit: 'abc123',
    projectId: 'p1',
    preserveRevision: () => {},
  };
  const out = extractAttachments('![demo](/tmp/gone.cast)', ctx);
  assert.match(out, /attachment error: could not read the terminal recording "\/tmp\/gone\.cast"/);
});
