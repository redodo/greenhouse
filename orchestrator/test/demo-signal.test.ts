// The wiring between a live demo an agent attached and the message the review
// renders (design/live-preview.md). Three things have to hold, and none of them
// throws when it breaks. The human just gets a card that cannot start:
//
//   1. the archive is copied out as `{uuid}.tgz`, ONE extension, or the store can
//      neither serve it (main's attachmentFile) nor ever reclaim it
//      (storedAttachmentNames)
//   2. a `poster.*` inside the archive becomes an ordinary image attachment,
//      named in the query in full so that same reclamation scan finds it
//   3. the sentence the reference was written in survives around it
//
// Its own file because the module mock below has to be installed before
// attachments.ts is imported for the first time, and node:test gives each file
// its own process (demo-attachment.test.js imports it directly).
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import type { MessageRow } from '../src/rows.ts';

const CONTAINERFILE = 'FROM docker.io/library/busybox\nCMD ["sh","-c","nc -l -p $DEMO_PORT"]\n';
const POSTER = Buffer.from('89504e470d0a1a0a', 'hex'); // a PNG magic number is enough

// Build a real tar with the system tar, so what these tests read is what an agent
// would actually produce rather than a fixture hand-rolled to match the reader.
function makeArchive(dir: string, { poster = true } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Containerfile'), CONTAINERFILE);
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>demo</h1>');
  if (poster) fs.writeFileSync(path.join(dir, 'poster.png'), POSTER);
  const out = path.join(dir, '..', `${path.basename(dir)}.tar.gz`);
  execFileSync('tar', ['-czf', out, '-C', dir, ...fs.readdirSync(dir)]);
  return out;
}

test('a demo reference becomes a stored archive, its poster and its path', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-demo-signal-'));
  // Two archives, so the no-poster case can be checked under the same mock: a
  // module is loaded once per test *file*, so a second mock.module in a second
  // test would come too late for attachments.ts to see it.
  const archives: Record<string, string> = {
    '/tmp/demo.tar.gz': makeArchive(path.join(home, 'src')),
    '/tmp/bare.tar.gz': makeArchive(path.join(home, 'bare'), { poster: false }),
  };

  const real = await import('node:child_process');
  const copied: string[] = [];
  t.mock.module('node:child_process', {
    namedExports: {
      ...real,
      execFileSync: (cmd: string, args: readonly string[], opts: ExecFileSyncOptionsWithStringEncoding) => {
        if (cmd === 'podman' && args[0] === 'cp') {
          copied.push(args[1]);
          fs.copyFileSync(archives[args[1].split(':')[1]], args[2]);
          return '';
        }
        return real.execFileSync(cmd, args, opts);
      },
    },
  });
  const { Orchestrator } = await import('../src/orchestrator.ts');
  const { storedAttachmentNames } = await import('../src/attachments.ts');
  const orch = new Orchestrator({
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
    .run('dsig0001', 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1', 'gh-task-dsig0001',
         path.join(home, 'tasks', 'dsig0001'), t0, t0);

  orch.applySignal('dsig0001', {
    type: 'submit_for_review',
    seq: 1,
    payload: {
      base_branch: 'main',
      reason: 'initial',
      // Mid-sentence, with prose after it: the same form every other artifact takes.
      reply: 'Here it is: ![The new inbox](demo:/tmp/demo.tar.gz?path=/inbox), so try the filter.',
    },
  });

  assert.deepEqual(copied, ['gh-task-dsig0001:/tmp/demo.tar.gz']);
  const row = orch.db
    .prepare<Pick<MessageRow, 'body'>>(`SELECT body FROM message WHERE task_id=? AND kind='submission'`)
    .get('dsig0001');
  const body = String(row?.body ?? '');
  const m = /!\[The new inbox\]\((attachment:\/\/demo\/[0-9a-f-]+\.tgz\?[^)]+)\)/.exec(body);
  assert.ok(m, `no demo reference in ${JSON.stringify(body)}`);
  const url = new URL(m[1]!);

  // Stored with ONE extension. `{uuid}.tar.gz` would be a file the main process
  // refuses to serve and the reclamation scan can never name.
  assert.match(url.pathname, /^\/[0-9a-f-]+\.tgz$/);
  assert.equal(url.searchParams.get('path'), '/inbox');

  // The poster came out of the archive and is an ordinary image attachment.
  const poster = String(url.searchParams.get('poster'));
  assert.match(poster, /^attachment:\/\/img\/[0-9a-f-]+\.png$/);
  assert.deepEqual(fs.readFileSync(path.join(home, 'attachments', path.basename(poster))), POSTER);

  // Both files are named by the message, so deleting the request reclaims both.
  // A bare `?poster=<name>` would be invisible here and leak on every delete.
  assert.deepEqual(
    [...storedAttachmentNames(body)].sort(),
    [path.basename(poster), path.basename(url.pathname)].sort(),
  );

  // The sentence around it is untouched.
  assert.match(body, /^Here it is: /);
  assert.match(body, /, so try the filter\.$/);

  // An archive with no poster in it is normal: the card falls back to a
  // placeholder, and nothing is invented for the query.
  const { extractAttachments } = await import('../src/attachments.ts');
  const bare = extractAttachments('![Bare](demo:/tmp/bare.tar.gz)', {
    container: 'gh-task-dsig0001',
    attachmentsDir: path.join(home, 'attachments'),
  });
  assert.match(bare, /^!\[Bare\]\(attachment:\/\/demo\/[0-9a-f-]+\.tgz\)$/);

  fs.rmSync(home, { recursive: true, force: true });
});
