// Excalidraw drawings, both legs (design/excalidraw-spike.md): the
// in-container pre-validation of a `.excalidraw` link, and the host-side
// copy-out that turns it into the same `attachment://file/` reference a human's
// own file attachment uses — which is what lets the review open it in an editor
// and hand the edit back on the next turn with no new plumbing.
//
// Run with:  node --experimental-test-module-mocks --test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractAttachments, mountEmbeddedAttachments } from '../src/attachments.ts';
import type { AttachmentCtx } from '../src/attachments.ts';

const SRC = new URL('../sandbox/mcp-server/server.js', import.meta.url).pathname;
let root: string;
let serverJs: string;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-drawing-test-'));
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

const SCENE = JSON.stringify({ type: 'excalidraw', version: 2, elements: [], appState: {} });

test('a drawing anywhere in the container validates; a missing one is refused in-turn', async () => {
  fs.rmSync(signalFile(), { force: true });
  // Deliberately outside the checkout: unlike a Markdown doc, a drawing is
  // copied out, so it never has to be committed and /tmp is fine.
  const scene = path.join(root, 'system.excalidraw');
  fs.writeFileSync(scene, SCENE);

  const ok = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: `Sketched it: [system.excalidraw](${scene})`,
  });
  assert.ok(!ok.error, ok.error && ok.error.message);

  const missing = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: `[gone.excalidraw](${path.join(root, 'gone.excalidraw')})`,
  });
  assert.match(missing.error.message, /drawing not found/);

  const relative = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: '[system.excalidraw](design/system.excalidraw)',
  });
  assert.match(relative.error.message, /must be absolute/);
});

test('every image-bearing field points the agent at drawings too', async () => {
  const { result } = await rpc('tools/list', {});
  const desc = (tool: string, field: string) =>
    result.tools.find((t: { name: string; }) => t.name === tool).inputSchema.properties[field].description;
  // Full mechanics (the link form, the round trip) on the submit_for_review
  // tool; every field names the option and points there.
  const mechanics = result.tools.find((t: { name: string; }) => t.name === 'submit_for_review').description;
  assert.match(mechanics, /\[system\.excalidraw\]/, 'the mechanics show the link form');
  for (const [tool, field] of [
    ['ask_human', 'context'],
    ['answer_side_question', 'answer'],
    ['reply_to_comment', 'text'],
    ['dispute_comment', 'reasoning'],
  ]) {
    assert.match(desc(tool, field), /excalidraw/i, `${tool}.${field} mentions the editable-diagram option`);
    assert.match(desc(tool, field), /`submit_for_review` tool/, `${tool}.${field} points at the mechanics`);
  }
});

test('the copy-out stores a drawing under the shared file bucket', () => {
  const attachmentsDir = path.join(root, 'store');
  const copied: string[] = [];
  const ctx = {
    container: 'task-1',
    attachmentsDir,
    copyOut: (_c: string, from: string, dest: string) => {
      copied.push(from);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, SCENE);
    },
    commit: 'abc123',
    projectId: 'p1',
    preserveRevision: () => {},
  };
  const out = extractAttachments('Have a look: [system.excalidraw](/tmp/system.excalidraw)', ctx);
  assert.deepEqual(copied, ['/tmp/system.excalidraw']);
  // The human's own file attachments live in the same bucket, so the renderer,
  // the chip and the way back to the agent are all the existing ones.
  const url = /\(([^)]+)\)/.exec(out)![1];
  assert.match(url, /^attachment:\/\/file\/[0-9a-f-]+\.excalidraw$/);
  assert.ok(fs.existsSync(path.join(attachmentsDir, path.basename(url))));

  // …and the round trip: the next turn's prompt materializes it back into the
  // workspace as a real file the agent can read, keeping the name it gave.
  const repoRoot = path.join(root, 'clone');
  fs.mkdirSync(repoRoot, { recursive: true });
  const prompt = mountEmbeddedAttachments(
    `The reviewer's version: [system.excalidraw](${url})`,
    repoRoot,
    'turn9',
    attachmentsDir,
  );
  const rel = /\(([^)]+)\)/.exec(prompt)![1];
  assert.match(rel, /system\.excalidraw$/);
  assert.equal(fs.readFileSync(path.join(repoRoot, rel), 'utf8'), SCENE);
});

test('a Markdown doc link is still a live repo reference, not a copy-out', () => {
  const copied: string[] = [];
  const ctx: AttachmentCtx = {
    container: 'task-1',
    attachmentsDir: path.join(root, 'store'),
    copyOut: (_c: string, from: string) => copied.push(from),
    cloneDir: null,
    commit: 'abc123',
    projectId: 'p1',
    preserveRevision: () => {},
  };
  const out = extractAttachments('See [notes](design/notes.md)', ctx);
  assert.equal(copied.length, 0);
  assert.match(out, /repo-file:\/\/p1\/abc123\/design%2Fnotes\.md/);
});

test('a doc link to one of its headings keeps the fragment outside the encoded path', () => {
  const ctx: AttachmentCtx = {
    container: 'task-1',
    attachmentsDir: path.join(root, 'store'),
    cloneDir: null,
    commit: 'abc123',
    projectId: 'p1',
    preserveRevision: () => {},
  };
  const out = extractAttachments('See [results](design/notes.md#what-was-built)', ctx);
  assert.equal(out, 'See [results](repo-file://p1/abc123/design%2Fnotes.md#what-was-built)');
});
