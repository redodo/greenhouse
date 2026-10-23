// The title bar's search box (app TitleBarSearch.tsx): which requests a query
// finds by title and by message text, in what order, and that the prepared
// message text Orchestrator#searchRequests keeps per request follows new
// messages and deleted requests.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { q } from '../src/db.ts';
import { Orchestrator } from '../src/orchestrator.ts';
import { marksIn, prepareMessages, rankRequests, withinOneEdit, type SearchSubject } from '../src/request-search.ts';

const subject = (id: string, title: string, updated_at: number, messages: string[] = []): SearchSubject => ({
  id,
  title,
  updated_at,
  messages: prepareMessages(messages),
});

test('one edit is one letter inserted, deleted, replaced, or two neighbours swapped', () => {
  assert.ok(withinOneEdit('search', 'search'));
  assert.ok(withinOneEdit('serach', 'search'));
  assert.ok(withinOneEdit('seach', 'search'));
  assert.ok(withinOneEdit('searchh', 'search'));
  assert.ok(withinOneEdit('seerch', 'search'));
  assert.ok(!withinOneEdit('sreach', 'search'));
  assert.ok(!withinOneEdit('sear', 'search'));
});

test('every word must be found, in the title or in the messages', () => {
  const found = rankRequests('box caret', [
    subject('aaaa1111', 'Search box in the title bar', 1, ['Paint the query under the caret']),
    subject('bbbb2222', 'Search box colours', 2),
  ]);
  assert.deepEqual(found.map((r) => r.id), ['aaaa1111']);
});

test('a word of four letters or more is found with one typo, a shorter one is not', () => {
  const subjects = [subject('aaaa1111', 'Search box in the title bar', 1)];
  assert.equal(rankRequests('serach', subjects).length, 1);
  assert.equal(rankRequests('bix', subjects).length, 0);
});

test('a title match ranks above a message match, exact above a typo, then the most recent first', () => {
  const found = rankRequests('rebase', [
    subject('msg-old', 'Fix the diff', 1, ['please rebase']),
    subject('msg-new', 'Fix the tree', 5, ['please rebase']),
    subject('typo', 'Rebse the branch', 9),
    subject('title', 'Rebase onto main', 2),
    subject('msg-typo', 'Fix the list', 8, ['please rebsae']),
  ]);
  assert.deepEqual(found.map((r) => r.id), ['title', 'typo', 'msg-new', 'msg-old', 'msg-typo']);
});

test('an id prefix finds its request the way its title would', () => {
  const found = rankRequests('bbbb', [subject('aaaa1111', 'One', 1), subject('bbbb2222', 'Two', 1)]);
  assert.deepEqual(found.map((r) => r.id), ['bbbb2222']);
});

test('a message match quotes the text around it on one line', () => {
  const long = `${'x '.repeat(40)}the reviewer asked\nfor a rebase onto main ${'y '.repeat(80)}`;
  const [hit] = rankRequests('rebase', [subject('aaaa1111', 'Fix the diff', 1, [long])]);
  assert.match(hit.snippet!, /^….*the reviewer asked for a rebase onto main.*…$/);
  assert.ok(!hit.snippet!.includes('\n'));
});

test('an inline screenshot is not message text', () => {
  const pasted = '![shot](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB)';
  assert.equal(rankRequests('gko', [subject('aaaa1111', 'One', 1, [pasted])]).length, 0);
});

test('marks every occurrence of a word and every word one typo from it, merged where they overlap', () => {
  assert.deepEqual(marksIn('Search box, search sheet', ['search']), [[0, 6], [12, 18]]);
  assert.deepEqual(marksIn('The serach box', ['search', 'box']), [[4, 10], [11, 14]]);
  assert.deepEqual(marksIn('rebase', ['reb', 'base']), [[0, 6]]);
  // Below four letters a word is only marked where it is spelled exactly.
  assert.deepEqual(marksIn('fix six', ['fix']), [[0, 3]]);
});

test('a result holds the marks for its title and its snippet', () => {
  const [hit] = rankRequests('box caret', [
    subject('aaaa1111', 'Search box', 1, ['Paint the query under the caret']),
  ]);
  assert.deepEqual(hit.titleMarks, [[7, 10]]);
  assert.equal(hit.snippet, 'Paint the query under the caret');
  assert.deepEqual(hit.snippetMarks, [[26, 31]]);
});

test('an empty query finds nothing', () => {
  assert.deepEqual(rankRequests('  ', [subject('aaaa1111', 'One', 1)]), []);
});

const AS = ['-c', 'user.name=Ada Lovelace', '-c', 'user.email=ada@host.local'];

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-request-search-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.tick = () => {};
  const project = (name: string) => {
    const repo = path.join(home, name);
    fs.mkdirSync(repo, { recursive: true });
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
    execFileSync('git', ['-C', repo, ...AS, 'commit', '-q', '--allow-empty', '-m', 'initial']);
    return orch.createProject({ name, hostGitDir: path.join(repo, '.git') }).id;
  };
  return { orch, project };
}

test('searchRequests looks in one project, or in every project with none named', async () => {
  const { orch, project } = await makeOrch();
  const p1 = project('one');
  const p2 = project('two');
  const a = orch.createTask({ projectId: p1, title: 'Search box', requestText: 'go', baseBranch: 'main' });
  const b = orch.createTask({ projectId: p2, title: 'Search sheet', requestText: 'go', baseBranch: 'main' });
  assert.deepEqual(orch.searchRequests({ query: 'search', projectId: p1 }).map((r) => r.id), [a]);
  assert.deepEqual(
    orch.searchRequests({ query: 'search', projectId: null }).map((r) => r.id).sort(),
    [a, b].sort(),
  );
});

test('searchRequests finds a message added after an earlier search, and forgets a deleted request', async () => {
  const { orch, project } = await makeOrch();
  const p1 = project('one');
  const id = orch.createTask({ projectId: p1, title: 'Search box', requestText: 'go', baseBranch: 'main' });
  assert.deepEqual(orch.searchRequests({ query: 'toggle', projectId: null }), []);

  orch.addMessage(id, { author: 'human', kind: 'review', body: 'Add a Current project toggle' });
  const [hit] = orch.searchRequests({ query: 'toggle', projectId: null });
  assert.equal(hit.id, id);
  assert.equal(hit.snippet, 'go Add a Current project toggle');

  // Deleted the way deleteTask ends, without the container teardown before it.
  orch.db.run(q.deleteFrom('task').where('id', '=', id));
  assert.deepEqual(orch.searchRequests({ query: 'toggle', projectId: null }), []);
  assert.equal(orch.searchTexts.has(id), false);
});
