// A code snippet selected in a review can be added to a request the human is
// writing (design/side-sheets.md §2) — the append happens here, not in the
// renderer, because the draft row is what the compose form autosaves over. This
// pins where the block lands (after the body, before any attachment block), that
// it can file the draft it needs, and that a started request is off limits.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator, appendToRequestText } from '../src/orchestrator.ts';

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-appenddraft-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  // createDraft resolves the project's repo, so it has to be a real one.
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
  return { orch, projectId: project.id };
}

const SNIPPET = '`src/foo.ts:1-2`\n\n```typescript\nconst a = 1;\n```';

test('files a new draft with the snippet in it', async () => {
  const { orch, projectId } = await makeOrch();
  const res = orch.appendToDraft({ projectId, text: SNIPPET });
  assert.equal(res.created, true);
  const draft = orch.requireTask(res.id);
  assert.equal(draft.lifecycle, 'DRAFT');
  assert.equal(draft.request_text.trim(), SNIPPET);
});

test('adds to an existing draft after what is already there', async () => {
  const { orch, projectId } = await makeOrch();
  const id = orch.createDraft({ projectId });
  orch.updateDraft(id, { requestText: 'Please do this.' });
  const res = orch.appendToDraft({ taskId: id, projectId, text: SNIPPET });
  assert.equal(res.created, false);
  assert.equal(res.id, id);
  assert.equal(orch.requireTask(id).request_text.trim(), `Please do this.\n\n${SNIPPET}`);
  // And again — two snippets stack rather than replace.
  orch.appendToDraft({ taskId: id, projectId, text: '`src/bar.ts:9`\n\n```\nx\n```' });
  assert.match(orch.requireTask(id).request_text, /src\/foo\.ts[\s\S]*src\/bar\.ts/);
});

test('refuses a request that is no longer a draft, and an empty snippet', async () => {
  const { orch, projectId } = await makeOrch();
  const id = orch.createDraft({ projectId });
  orch.updateDraft(id, { requestText: 'go' });
  orch.startDraft(id, {});
  assert.throws(() => orch.appendToDraft({ taskId: id, projectId, text: SNIPPET }), /not a draft/);
  assert.throws(() => orch.appendToDraft({ projectId, text: '  ' }), /nothing to add/);
});

test('keeps a composed text’s attachment block last', () => {
  // The compose form splits a trailing block of attachment Markdown back off the
  // request text (app/src/renderer/src/attachments.tsx) — a snippet appended
  // *after* it would leave those lines showing as raw Markdown in the form.
  const composed = 'Please do this.\n\n![screenshot](data:image/png;base64,AAA)\n[log.txt](attachment://file/1.txt)\n';
  assert.equal(
    appendToRequestText(composed, SNIPPET),
    `Please do this.\n\n${SNIPPET}\n\n![screenshot](data:image/png;base64,AAA)\n[log.txt](attachment://file/1.txt)\n`,
  );
  // An ordinary Markdown link is body text, not an attachment.
  assert.equal(
    appendToRequestText('see [docs](https://x/y)', 'more'),
    'see [docs](https://x/y)\n\nmore\n',
  );
  assert.equal(appendToRequestText('', 'only'), 'only\n');
  assert.equal(appendToRequestText(null, 'only'), 'only\n');
});
