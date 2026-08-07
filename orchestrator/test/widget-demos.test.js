// Widget demos (design/widget-demos-spike.md), both legs: the in-container
// pre-validation of a bundle reference, and the host-side copy-out that turns
// it into an `attachment://widget/` URL the review frames inline.
//
// A widget is the one attachment that gets *executed* rather than displayed, so
// what's checked here is mostly the narrowing: one `.html` file, its own bucket,
// its own (smaller) ceiling, and a height the host clamps rather than trusts.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractWidget } from '../src/attachments.js';
import { Orchestrator } from '../src/orchestrator.js';

const SRC = new URL('../sandbox/mcp-server/server.js', import.meta.url).pathname;
let root;
let serverJs;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-widget-test-'));
  serverJs = path.join(root, 'server.js');
  fs.copyFileSync(SRC, serverJs);
  fs.mkdirSync(path.join(root, 'repo', '.agent'), { recursive: true });
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const signalFile = () => path.join(root, 'repo', '.agent', 'signals.jsonl');

function rpc(method, params) {
  return new Promise((resolve, reject) => {
    const p = spawn('node', [serverJs], {
      env: { ...process.env, SIGNAL_FILE: signalFile(), TASK_ID: 'task1' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let buf = '';
    p.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        const msg = JSON.parse(line);
        if (msg.id !== 1) continue;
        p.kill();
        resolve(msg.error ? { error: msg.error } : { result: msg.result });
      }
    });
    p.on('error', reject);
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n');
  });
}

const callTool = (name, args) => rpc('tools/call', { name, arguments: args });
const BUNDLE = '<!doctype html><body><script>document.title="hi"</script>';

test('a self-contained bundle validates, wherever it sits in the container', async () => {
  fs.rmSync(signalFile(), { force: true });
  const bundle = path.join(root, 'widget.html');
  fs.writeFileSync(bundle, BUNDLE);

  const ok = await callTool('serve_widget', { label: 'Sound palette', bundle, height: 260 });
  assert.ok(!ok.error, ok.error && ok.error.message);
  // Non-terminal: the turn keeps going, like serve_preview.
  assert.equal(JSON.parse(ok.result.content[0].text).end_turn, undefined);

  const signal = JSON.parse(fs.readFileSync(signalFile(), 'utf8').trim().split('\n').pop());
  assert.equal(signal.type, 'serve_widget');
  assert.equal(signal.payload.bundle, bundle);
});

test('the mistakes this tool invites are refused in-turn, and named', async () => {
  const bundle = path.join(root, 'widget.html');

  const missing = await callTool('serve_widget', { label: 'x', bundle: path.join(root, 'gone.html') });
  assert.match(missing.error.message, /widget bundle not found/);

  const relative = await callTool('serve_widget', { label: 'x', bundle: 'dist/widget.html' });
  assert.match(relative.error.message, /must be absolute/);

  // The two shapes a build actually produces: a directory, and a bare JS bundle.
  // Neither can be framed on its own, and the error says what to do instead.
  const dir = await callTool('serve_widget', { label: 'x', bundle: path.join(root, 'dist') });
  assert.match(dir.error.message, /single \.html file/);
  const js = await callTool('serve_widget', { label: 'x', bundle: path.join(root, 'widget.bundle.js') });
  assert.match(js.error.message, /single \.html file/);

  const url = await callTool('serve_widget', { label: 'x', bundle: 'https://example.com/widget.html' });
  assert.match(url.error.message, /is a URL, not a path/);

  const unlabelled = await callTool('serve_widget', { bundle });
  assert.match(unlabelled.error.message, /`label` is required/);
});

test('a bundle over the widget ceiling is refused, well under the attachment one', async () => {
  const big = path.join(root, 'big.html');
  // 3 MB: fine as a screenshot (15 MB), too big to parse and run on render.
  fs.writeFileSync(big, Buffer.alloc(3 * 1024 * 1024, 'x'));
  const r = await callTool('serve_widget', { label: 'x', bundle: big });
  assert.match(r.error.message, /bundle too large/);
  assert.match(r.error.message, /2 MB/);
});

test('the tool tells the agent the box it has to lay out for', async () => {
  const { result } = await rpc('tools/list', {});
  const tool = result.tools.find((t) => t.name === 'serve_widget');
  assert.ok(tool, 'serve_widget is advertised');
  // The size is the thing an agent needs *before* it lays anything out, so it
  // belongs in the description rather than only in a doc it may not read.
  assert.match(tool.description, /about 828 CSS pixels wide/);
  assert.match(tool.description, /300 tall unless you say otherwise/);
  // …and the range, in the same breath: the height is agent-chosen, and an
  // agent that only reads the headline would otherwise take 300 for a law.
  assert.match(tool.description, /180-420/);
  assert.match(tool.description, /cannot be fullscreened or ask to be/);
  assert.match(tool.description, /NO network/);
  assert.match(tool.inputSchema.properties.height.description, /180-420/);
});

test('the copy-out stores a bundle in its own widget bucket', () => {
  const attachmentsDir = path.join(root, 'store');
  const copied = [];
  const ctx = {
    container: 'task-1',
    attachmentsDir,
    copyOut: (_c, from, dest) => {
      copied.push(from);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, BUNDLE);
    },
  };
  const url = extractWidget('/tmp/widget.html', ctx);
  assert.deepEqual(copied, ['/tmp/widget.html']);
  assert.match(url, /^attachment:\/\/widget\/[0-9a-f-]+\.html$/);
  assert.equal(fs.readFileSync(path.join(attachmentsDir, path.basename(url)), 'utf8'), BUNDLE);
});

test('a bundle that cannot be copied out yields null, not a dead container path', () => {
  const url = extractWidget('/tmp/widget.html', {
    container: 'task-1',
    attachmentsDir: path.join(root, 'store2'),
    copyOut: () => {
      throw new Error('no such file in container');
    },
  });
  assert.equal(url, null);
});

// The host-side half of the contract: the frame lives in a conversation card,
// so the height an agent asks for is clamped rather than trusted, and a widget
// whose bundle never made it into the store is dropped instead of rendering an
// empty frame.
test('the host clamps the height and drops a widget with no stored bundle', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-widget-orch-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'AWAITING_REVIEW', 'idle', ?, ?)`,
    )
    .run('widget01', 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1', path.join(home, 'tasks', 'widget01'), t, t);

  const url = 'attachment://widget/11111111-2222-3333-4444-555555555555.html';
  orch.insertWidget('widget01', { label: 'Tall', bundle: url, height: 4000 });
  orch.insertWidget('widget01', { label: 'Short', bundle: url, height: 10 });
  orch.insertWidget('widget01', { label: 'Default', bundle: url });
  // No bundle (the copy-out failed), and a bundle that isn't in the store at
  // all — neither may reach the renderer as a frame.
  orch.insertWidget('widget01', { label: 'Lost', bundle: null });
  orch.insertWidget('widget01', { label: 'Sneaky', bundle: 'file:///etc/passwd' });

  const widgets = orch.listWidgets('widget01');
  assert.deepEqual(
    widgets.map((w) => [w.label, w.height]),
    [['Tall', 420], ['Short', 180], ['Default', 300]],
  );
  // …and they ride out with the conversation, keyed to their turn like previews.
  assert.equal(orch.getConversation('widget01').widgets.length, 3);
  orch.close?.();
  fs.rmSync(home, { recursive: true, force: true });
});
