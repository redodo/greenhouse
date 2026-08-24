// The Claude Code session's current context size, read off the turn's stream
// (`sessionContext`) and surfaced under the reply box as "Current agent context
// size". Unlike `tokens_used` and friends, it's a *level*, not a total — this
// pins down the difference: which usage components make up a prompt's length,
// and which events must leave the last known value alone rather than replace it.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionContext } from '../src/orchestrator.ts';

const assistant = (usage: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number; }, extra: any = {}) => ({
  type: 'assistant',
  message: { id: 'msg_1', usage },
  ...extra,
});

test('a prompt is everything the request carried, cached or not', () => {
  // Mid-session shape: almost all of the prompt is a cache read, a little is
  // freshly cached, a little is uncached. The context is the sum of the three —
  // the same number Claude Code's own /context reports.
  const ctx = sessionContext(
    assistant({
      input_tokens: 4,
      cache_creation_input_tokens: 1_200,
      cache_read_input_tokens: 40_000,
      output_tokens: 900,
    }),
  );
  assert.equal(ctx, 41_204);
});

test('generated tokens are not part of the prompt that produced them', () => {
  assert.equal(sessionContext(assistant({ input_tokens: 100, output_tokens: 500 })), 100);
});

test('reads as a level, so a compaction shows up as a drop', () => {
  const before = sessionContext(assistant({ cache_read_input_tokens: 150_000 }));
  const after = sessionContext(assistant({ cache_creation_input_tokens: 20_000 }));
  assert.ok(after! < before!, 'a compacted prompt must read smaller, not add to the old one');
});

test("a subagent's own context is not the session's", () => {
  // Subagents run their own much smaller context; taking it would make the
  // number bob down for the duration of every Task tool call.
  const ev = assistant({ cache_read_input_tokens: 3_000 }, { parent_tool_use_id: 'toolu_1' });
  assert.equal(sessionContext(ev), null);
});

test('an event that measures nothing leaves the last value alone', () => {
  // null, not 0: the terminal `result` event only brings cost, and a 0 here
  // would blank a perfectly good reading.
  assert.equal(sessionContext({ type: 'result', total_cost_usd: 0.42 }), null);
  assert.equal(sessionContext(assistant({})), null);
  assert.equal(sessionContext(assistant({ output_tokens: 12 })), null);
});
