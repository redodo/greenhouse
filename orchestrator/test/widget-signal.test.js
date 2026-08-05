// The wiring between a `serve_widget` signal and the row the review renders
// (design/widget-demos-spike.md §9): applySignal has to know the attachment
// rides in `bundle` (ATTACHMENT_FIELDS) and that it is copied out as a *widget*
// rather than as a screenshot. Get either wrong and nothing throws — the row is
// quietly dropped and the human sees a reply with no demo under it.
//
// Its own file because the module mock below has to be installed before
// attachments.js is imported for the first time, and node:test gives each file
// its own process (the rest of the widget tests import it directly).
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BUNDLE = '<!doctype html><body><script>document.title="hi"</script>';

// End to end over the seam that would otherwise fail silently: applySignal has
// to know that serve_widget's attachment rides in `bundle` (ATTACHMENT_FIELDS)
// and that it is copied out as a *widget*, not as a screenshot. Get either
// wrong and nothing throws — the row is just quietly dropped and the human sees
// a reply with no demo under it.
test('a serve_widget signal becomes a stored bundle and a widget row', async (t) => {
  const real = await import('node:child_process');
  const copied = [];
  // Intercept only `podman cp` (attachments.js's copy-out); everything else —
  // git above all, which applySignal calls — stays the real thing.
  t.mock.module('node:child_process', {
    namedExports: {
      ...real,
      execFileSync: (cmd, args, opts) => {
        if (cmd === 'podman' && args[0] === 'cp') {
          copied.push(args[1]);
          fs.writeFileSync(args[2], BUNDLE);
          return '';
        }
        return real.execFileSync(cmd, args, opts);
      },
    },
  });
  const { Orchestrator: Orch } = await import('../src/orchestrator.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-widget-signal-'));
  const orch = new Orch({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  const t0 = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'WORKING', 'running', ?, ?)`,
    )
    .run('wsig0001', 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1', 'gh-task-wsig0001',
         path.join(home, 'tasks', 'wsig0001'), t0, t0);

  orch.applySignal('wsig0001', {
    type: 'serve_widget',
    seq: 1,
    payload: { label: 'Sound palette', bundle: '/tmp/widget.html', height: 900 },
  });

  assert.deepEqual(copied, ['gh-task-wsig0001:/tmp/widget.html']);
  const [widget] = orch.listWidgets('wsig0001');
  assert.equal(widget.label, 'Sound palette');
  assert.match(widget.url, /^attachment:\/\/widget\/[0-9a-f-]+\.html$/);
  assert.equal(widget.height, 420); // clamped
  assert.equal(fs.readFileSync(path.join(home, 'attachments', path.basename(widget.url)), 'utf8'), BUNDLE);
  fs.rmSync(home, { recursive: true, force: true });
});
