// The host-tool probes behind the welcome screen (src/prerequisites.ts).
//
// What's worth pinning is the shape the app renders off — one entry per tool,
// each naming which feature it costs — and the version parsing, which is the
// only part with a rule in it. The states themselves are a property of the
// machine the suite runs on, so they are asserted as "one of the three" rather
// than by value: a checkout with `gh` installed and one without must both pass.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPrerequisites, parseVersion } from '../src/prerequisites.ts';

test('parseVersion takes the version out of a --version line', () => {
  assert.equal(parseVersion('git version 2.43.0'), '2.43.0');
  assert.equal(parseVersion('gh version 2.62.0 (2024-11-14)\nhttps://…'), '2.62.0');
  assert.equal(parseVersion('ripgrep 14.1.0\n\nfeatures:+pcre2'), '14.1.0');
  assert.equal(parseVersion('2.1.247 (Claude Code)'), '2.1.247');
  // Nothing numeric to find: the line itself, rather than an empty string.
  assert.equal(parseVersion('unversioned build'), 'unversioned build');
});

test('every tool is reported, with what it is for', async () => {
  const list = await checkPrerequisites();

  assert.deepEqual(
    list.map((p) => p.id),
    ['git', 'podman', 'claude', 'codex', 'gh', 'rg'],
  );
  // Required means a request cannot run without it. The two agent CLIs are each
  // optional, a request runs under whichever the human signed in to, so what a
  // task needs is an account (the welcome screen's own row), not a binary here.
  assert.deepEqual(
    list.filter((p) => p.required).map((p) => p.id),
    ['git', 'podman'],
  );
  for (const p of list) {
    assert.ok(['ok', 'unconfigured', 'missing'].includes(p.state), `${p.id}: ${p.state}`);
    assert.ok(p.label, `${p.id} has a label`);
    assert.ok(p.detail, `${p.id} says what it found`);
    assert.ok(p.hint, `${p.id} says what it is for`);
  }
});
