// When a turn comes back rate-limited, how long the scheduler waits before
// replaying it comes entirely from the reset time the CLI's own message states.
// The wording below is copied from a real turn's `result` event: it writes the
// hour with no minutes when they are zero, which the old parser (which required
// "H:MM") missed, so every such block fell back to the 15-minute default and
// relaunched the agent repeatedly into a window with hours left on it.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rateLimitFromResult, parseResetClock } from '../src/orchestrator.ts';

const AT = Date.parse('2026-09-01T16:04:11Z');
const utc = (iso: string) => Date.parse(iso);

// Trimmed to the fields this reads, from a real 429 result event.
const OUT_OF_CREDITS = {
  type: 'result',
  subtype: 'success',
  is_error: true,
  api_error_status: 429,
  result: "You're out of usage credits · resets 6pm (UTC)",
};

test('a reset hour written without minutes blocks until that hour', () => {
  const rl = rateLimitFromResult(OUT_OF_CREDITS, AT);

  assert.equal(rl?.message, "You're out of usage credits · resets 6pm (UTC)");
  // 18:00 UTC the same day, plus the margin that keeps a retry off the boundary.
  assert.equal(rl?.resetAt, utc('2026-09-01T18:01:00Z'));
});

test('a reset hour written with minutes still parses, and rolls over past midnight', () => {
  assert.equal(parseResetClock('resets 4:30pm (UTC)', AT), utc('2026-09-01T16:30:00Z'));
  assert.equal(parseResetClock('resets 12:15am (UTC)', AT), utc('2026-09-02T00:15:00Z'));
  assert.equal(parseResetClock('resets 09:05 (UTC)', AT), utc('2026-09-02T09:05:00Z'));
});

test('an hour with neither minutes nor am/pm is left to the default backoff', () => {
  assert.equal(parseResetClock('resets 6', AT), null);
  assert.equal(
    rateLimitFromResult({ ...OUT_OF_CREDITS, result: 'usage limit reached' }, AT)?.resetAt,
    AT + 15 * 60 * 1000,
  );
});

test('a successful turn whose reply mentions a limit is not a rate limit', () => {
  const ev = { type: 'result', subtype: 'success', is_error: false, result: 'Both limits are gone.' };

  assert.equal(rateLimitFromResult(ev, AT), null);
});
