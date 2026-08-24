// The wiring between a widget reference in an agent's reply and the message the
// review renders (design/widget-attachment-spike.md): applySignal has to copy
// the bundle out of the container as a *widget* rather than as a screenshot, and
// leave the reply's own text alone around it. Get either wrong and nothing
// throws — the human just reads a reply with a broken image in it, or with the
// raw path where the demo should be.
//
// Its own file because the module mock below has to be installed before
// attachments.ts is imported for the first time, and node:test gives each file
// its own process (the rest of the widget tests import it directly).
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MessageRow } from '../src/rows.ts';
import type { ExecFileSyncOptionsWithStringEncoding } from 'child_process';

const BUNDLE = '<!doctype html><body><script>document.title="hi"</script>';

test('a widget reference in a reply becomes a stored bundle framed in place', async (t) => {
  const real = await import('node:child_process');
  const copied: string[] = [];
  // Intercept only `podman cp` (attachments.ts's copy-out); everything else —
  // git above all, which applySignal calls — stays the real thing.
  t.mock.module('node:child_process', {
    namedExports: {
      ...real,
      execFileSync: (cmd: string, args: readonly string[], opts: ExecFileSyncOptionsWithStringEncoding) => {
        if (cmd === 'podman' && args[0] === 'cp') {
          copied.push(args[1]);
          fs.writeFileSync(args[2], BUNDLE);
          return '';
        }
        return real.execFileSync(cmd, args, opts);
      },
    },
  });
  const { Orchestrator: Orch } = await import('../src/orchestrator.ts');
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
    type: 'submit_for_review',
    seq: 1,
    payload: {
      base_branch: 'main',
      reason: 'initial',
      // The whole point of the form: a widget mid-sentence, with prose after it.
      reply: 'Try it: ![Sound palette](widget:/tmp/widget.html?height=900) and note the third row.',
    },
  });

  assert.deepEqual(copied, ['gh-task-wsig0001:/tmp/widget.html']);
  const msg = orch.db
    .prepare<Pick<MessageRow, 'body'>>(`SELECT body FROM message WHERE task_id=? AND kind='submission'`)
    .get('wsig0001')!;
  const m = /!\[Sound palette\]\((attachment:\/\/widget\/[0-9a-f-]+\.html\?height=\d+)\)/.exec(msg.body);
  assert.ok(m, `no widget reference in ${JSON.stringify(msg.body)}`);
  // Clamped host-side, so the renderer can read the stored URL at face value.
  assert.match(m[1], /\?height=420$/);
  // The words around it survive: this is a reference in a sentence, not a card.
  assert.match(msg.body, /^Try it: /);
  assert.match(msg.body, / and note the third row\.$/);

  const name = path.basename(m[1].split('?')[0]);
  assert.equal(fs.readFileSync(path.join(home, 'attachments', name), 'utf8'), BUNDLE);
  fs.rmSync(home, { recursive: true, force: true });
});
