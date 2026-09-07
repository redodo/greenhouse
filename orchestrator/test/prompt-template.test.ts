// The prompt text lives in orchestrator/prompts/** and is assembled by nunjucks
// (src/prompts.ts). These tests pin down the two things templating makes
// possible to get wrong: a value that never reaches the text, and a subprompt
// that loads when it shouldn't.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPrompt, buildSideQuestionPrompt, NUDGE_PROMPT, SIDE_QUESTION_NUDGE } from '../src/prompts.ts';

const PROMPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'prompts');
const REASONS = ['initial', 'clarify_answers', 'review_batch', 'rebase'];

// A prompt is wrapped wherever its template is wrapped, so assert on what it
// says rather than on where a line happens to break.
const flat = (s: string) => s.replace(/\s+/g, ' ');

const task: Parameters<typeof buildPrompt>[1] = {
  id: 'tmpl0001',
  title: 'A title',
  request_text: 'The request.',
  base_branch: 'main',
  tip: null,
  context_dirs: '[]',
};
const everything = {
  uiMode: 'dark',
  canFindRequests: true,
  memoriesEnabled: true,
  additionalPrompt: 'No em dashes.',
  answers: 'yes',
  comments: 'fix it',
};

test('every reason renders with every value substituted', () => {
  for (const reason of REASONS) {
    for (const extra of [{ answers: 'a', comments: 'c' }, everything]) {
      const p = buildPrompt(reason, { ...task, tip: 'abc1234', context_dirs: '["/ctx"]' }, extra);
      assert.doesNotMatch(p, /\{[{%]/, reason);
      assert.match(flat(p), /already on branch task\/tmpl0001/, reason);
      assert.match(flat(p), /the base branch "main"/, reason);
    }
  }
  assert.doesNotMatch(NUDGE_PROMPT, /\{[{%]/);
  assert.doesNotMatch(SIDE_QUESTION_NUDGE, /\{[{%]/);
});

test('an unknown reason has no template and is not improvised', () => {
  assert.throws(() => buildPrompt('nonsense', task), /unknown turn reason/);
});

test('the conditional subprompts load only when their fact holds', () => {
  const bare = flat(buildPrompt('initial', task, {}));
  assert.doesNotMatch(bare, /forked from/);
  assert.doesNotMatch(bare, /mounted under \/context\//);
  assert.doesNotMatch(bare, /find_requests/);
  assert.doesNotMatch(bare, /persistent memory directory/);
  assert.doesNotMatch(bare, /Standing instructions/);

  assert.match(flat(buildPrompt('initial', { ...task, tip: 'abc1234' }, {})), /forked from `abc1234`/);
  assert.match(flat(buildPrompt('initial', { ...task, context_dirs: '["/ctx"]' }, {})), /mounted under \/context\//);
  assert.match(flat(buildPrompt('initial', task, { canFindRequests: true })), /find_requests/);
  assert.match(flat(buildPrompt('initial', task, { memoriesEnabled: true })), /persistent memory directory/);
  assert.match(buildPrompt('initial', task, { additionalPrompt: ' x ' }), /Standing instructions[\s\S]*\nx\n/);
});

test('the memory nudge names the store path for Codex, which has no auto-memory to find it', () => {
  // A Claude task's memory store is mounted at Claude Code's own auto-memory
  // path, which the CLI loads and names on its own; a Codex task's is mounted at
  // /workspace/.home/memory with nothing to announce it, so the prompt has to.
  const codex = flat(buildPrompt('initial', task, { memoriesEnabled: true, agent: 'codex' }));
  assert.match(codex, /persistent memory directory/);
  assert.match(codex, /\/workspace\/\.home\/memory/);

  // Claude's prompt keeps the vendor-neutral paragraph and does not name the
  // path (its auto-memory does), so this change leaves the Claude prompt as it was.
  const claude = flat(buildPrompt('initial', task, { memoriesEnabled: true, agent: 'claude' }));
  assert.match(claude, /persistent memory directory/);
  assert.doesNotMatch(claude, /\/workspace\/\.home\/memory/);

  // No store to describe means no path either.
  assert.doesNotMatch(flat(buildPrompt('initial', task, { agent: 'codex' })), /\/workspace\/\.home\/memory/);
});

test('a garbled context_dirs is treated as no context mount, not as a crash', () => {
  const p = buildPrompt('initial', { ...task, context_dirs: '{oops' }, {});
  assert.doesNotMatch(flat(p), /mounted under \/context\//);
});

test('the guardrails arrive whole, in the order the templates include them', () => {
  const p = flat(buildPrompt('rebase', { ...task, tip: 'abc1234' }, everything));
  const order = ['/workspace/repo', 'forked from', '$HOME', 'one objective', 'find_requests',
    'Docker is available', 'artifact that lets them', 'add_comment', 'one continuous session',
    'commit history clean', 'verify the work', 'persistent memory directory',
    'git fetch host main', 'Standing instructions', 'has moved'];
  let at = -1;
  for (const marker of order) {
    const next = p.indexOf(marker);
    assert.ok(next > at, `${marker} out of order or missing from the prompt`);
    at = next;
  }
});

test('a multi-line value lands verbatim, wrapping and all', () => {
  const snippet = 'function f() {\n    return 1; // indented, and it stays indented\n}';
  const p = buildSideQuestionPrompt({
    question: { id: 'q1', file: 'a/b.js', start_line: 3, end_line: 9, snippet },
    conversation: 'human: why?\n',
  });
  assert.ok(p.includes(`\`\`\`\n${snippet}\n\`\`\``));
  assert.match(p, /this text in a\/b\.js:3-9:/);
  assert.match(p, /question_id\s+"q1"/);
  // A one-line selection is stated as a single line number.
  const one = buildSideQuestionPrompt({
    question: { id: 'q2', file: 'a/b.js', start_line: 3, end_line: 3, snippet: 'x' },
    conversation: '',
  });
  assert.match(one, /this text in a\/b\.js:3:/);
});

test('every subprompt on disk is reachable from a reason template', () => {
  const read = (rel: string) => fs.readFileSync(path.join(PROMPTS_DIR, rel), 'utf8');
  const includes = (text: string) => [...text.matchAll(/\{%\s*include\s+"([^"]+)"/g)].map((m) => m[1]);
  const reached = new Set<string>();
  const walk = (rel: string) => {
    if (reached.has(rel)) return;
    reached.add(rel);
    includes(read(rel)).forEach(walk);
  };
  for (const name of fs.readdirSync(path.join(PROMPTS_DIR, 'reasons'))) includes(read(`reasons/${name}`)).forEach(walk);
  const onDisk = fs.readdirSync(path.join(PROMPTS_DIR, 'subprompts')).map((f) => `subprompts/${f}`);
  assert.deepEqual(onDisk.filter((n) => !reached.has(n)), [], 'orphaned subprompt');
});
