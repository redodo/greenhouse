// The activity row for a call to Claude Code's advisor tool
// (design/advisor-spike.md). The tool runs on the API's side, so the stream
// reports the call as a `server_tool_use` block, not a `tool_use`, and the
// advice comes back encrypted in the same assistant message. The event below is
// the shape a real `claude -p --settings '{"advisorModel":"sonnet"}'` run
// emitted, with the signature and encrypted content shortened.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distillEvent } from '../src/activity.ts';

test('an advisor call is one tool row, and its encrypted result adds none', () => {
  const items = distillEvent({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', text: '' },
        { type: 'server_tool_use', id: 'srvtoolu_01', name: 'advisor', input: {} },
        { type: 'advisor_tool_result', tool_use_id: 'srvtoolu_01', content: [] },
        { type: 'text', text: 'Four' },
      ],
    },
  });
  assert.deepEqual(items, [
    { kind: 'tool', tool: 'advisor', text: 'consulted the advisor model' },
    { kind: 'text', text: 'Four' },
  ]);
});

test('another server-side tool still adds no row', () => {
  const items = distillEvent({
    type: 'assistant',
    message: { content: [{ type: 'server_tool_use', id: 'srvtoolu_02', name: 'web_search', input: { query: 'q' } }] },
  });
  assert.deepEqual(items, []);
});
