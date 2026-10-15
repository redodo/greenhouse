// 'opus (fast mode)' is a `model` value the human picks in the new-request
// form's model picker, offered alongside the real aliases in getConfig(). It
// isn't itself a model Claude Code understands — claudeModelArgs (model-name.ts)
// is what the orchestrator actually spawns `claude` with for a task's stored
// `model` field, translating this one value into plain 'opus' plus the
// `/fast`-equivalent `fastMode` session setting.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FAST_MODE_MODEL, claudeModelArgs } from '../src/model-name.ts';

test('a plain model alias is passed straight through as --model', () => {
  assert.deepEqual(claudeModelArgs('opus'), ['--model', 'opus']);
  assert.deepEqual(claudeModelArgs('sonnet'), ['--model', 'sonnet']);
});

test('no model (the "default" choice) asks for no flag at all', () => {
  assert.deepEqual(claudeModelArgs(null), []);
  assert.deepEqual(claudeModelArgs(undefined), []);
  assert.deepEqual(claudeModelArgs(''), []);
});

test('the fast-mode entry resolves to opus with fastMode turned on via --settings', () => {
  assert.deepEqual(claudeModelArgs(FAST_MODE_MODEL), [
    '--model', 'opus',
    '--settings', JSON.stringify({ fastMode: true }),
  ]);
});

test('an advisor is passed as the advisorModel setting', () => {
  assert.deepEqual(claudeModelArgs('sonnet', 'opus'), [
    '--model', 'sonnet',
    '--settings', JSON.stringify({ advisorModel: 'opus' }),
  ]);
  assert.deepEqual(claudeModelArgs('sonnet', null), ['--model', 'sonnet']);
});

test('fast mode and an advisor share one --settings object', () => {
  assert.deepEqual(claudeModelArgs(FAST_MODE_MODEL, 'fable'), [
    '--model', 'opus',
    '--settings', JSON.stringify({ fastMode: true, advisorModel: 'fable' }),
  ]);
});
