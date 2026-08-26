// rmWorkspace's macOS arm (src/podman.ts): on darwin the workspace must be
// removed host-side with no podman involved, because the mac podman CLI is a
// remote client that refuses `podman unshare`, so the Linux arm's command can
// never work there. The platform is mocked per test; the suite as a whole
// keeps its "no podman needed" property because the darwin arm is exactly the
// one that spawns nothing.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rmWorkspace } from '../src/podman.ts';

function onPlatform(t: { after: (fn: () => void) => void }, platform: string) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...real, value: platform });
  t.after(() => Object.defineProperty(process, 'platform', real));
}

test('on darwin, rmWorkspace removes the tree host-side', async (t) => {
  onPlatform(t, 'darwin');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-rm-workspace-'));
  fs.mkdirSync(path.join(dir, 'repo', '.agent'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'repo', '.agent', 'signals.jsonl'), '{}\n');
  await rmWorkspace(dir);
  assert.equal(fs.existsSync(dir), false);
});

test('on darwin, a workspace already gone is not an error', async (t) => {
  onPlatform(t, 'darwin');
  const dir = path.join(os.tmpdir(), 'greenhouse-rm-workspace-never-created');
  await rmWorkspace(dir); // resolving is the assertion; the Linux arm's rm -rf is as forgiving
});
