// The third usage bar: the weekly window scoped to a single model (today
// Fable), which claude.ai's own "Usage limits" page draws under "All models".
// What's worth pinning is where it is read from and how it fails: the endpoint
// carries it in the `limits` array rather than in the top-level
// `seven_day_opus`/`seven_day_sonnet` keys (both null on a live probe of two
// real subscriptions while the scoped entry held the number the web UI was
// showing), and every part of that array is optional as far as we know, so
// anything unrecognized has to leave the bucket null rather than invent a
// label or a percentage.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUsage } from '../src/claude-usage.ts';

// Trimmed to the fields this reads, from a real response body.
const RESPONSE = {
  five_hour: { utilization: 52, resets_at: '2026-08-26T17:20:00.287043+00:00' },
  seven_day: { utilization: 32, resets_at: '2026-08-30T21:00:00.287070+00:00' },
  seven_day_opus: null,
  seven_day_sonnet: null,
  limits: [
    { kind: 'session', group: 'session', percent: 52, resets_at: '2026-08-26T17:20:00.287043+00:00', scope: null },
    { kind: 'weekly_all', group: 'weekly', percent: 32, resets_at: '2026-08-30T21:00:00.287070+00:00', scope: null },
    {
      kind: 'weekly_scoped',
      group: 'weekly',
      percent: 16,
      resets_at: '2026-08-30T21:00:00.287373+00:00',
      scope: { model: { id: null, display_name: 'Fable' }, surface: null },
    },
  ],
};

test('the per-model weekly limit is read from `limits`, named by the response', () => {
  const usage = normalizeUsage(RESPONSE);

  assert.deepEqual(usage.weekScoped, {
    label: 'Fable',
    utilization: 16,
    resetsAt: Date.parse('2026-08-30T21:00:00.287373+00:00'),
  });
  // The other two buckets keep coming from the top-level keys.
  assert.equal(usage.session?.utilization, 52);
  assert.equal(usage.week?.utilization, 32);
});

test('a plan with no scoped limit leaves the bucket null instead of guessing', () => {
  const { limits, ...rest } = RESPONSE;
  const unscoped = limits.filter((l) => l.kind !== 'weekly_scoped');

  assert.equal(normalizeUsage({ ...rest, limits: unscoped }).weekScoped, null);
  assert.equal(normalizeUsage(rest).weekScoped, null);
  assert.equal(normalizeUsage({ ...rest, limits: 'unexpected' }).weekScoped, null);
});

test('a scoped entry missing a percentage or a model name is skipped', () => {
  const entry = (over: Record<string, unknown>) => ({
    ...RESPONSE,
    limits: [{ kind: 'weekly_scoped', percent: 16, scope: { model: { display_name: 'Fable' } }, ...over }],
  });

  assert.equal(normalizeUsage(entry({ percent: null })).weekScoped, null);
  assert.equal(normalizeUsage(entry({ scope: null })).weekScoped, null);
  assert.equal(normalizeUsage(entry({ scope: { model: { display_name: '' } } })).weekScoped, null);
  // A well-formed entry with no reset time is still worth a bar.
  assert.deepEqual(normalizeUsage(entry({})).weekScoped, { label: 'Fable', utilization: 16, resetsAt: null });
});
