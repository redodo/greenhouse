// The wrapper inAgentNamespace puts in front of every command that runs on
// the agent's behalf. What a unit test can pin without a container is when it
// does NOT enter: a container created without GREENHOUSE_AGENT_NS runs the
// command as before, and one created with it refuses to run the command
// outside the namespace when the pid file is gone. Entering the namespace
// itself, and the remount it prevents, is measured in a real container by
// sandbox/scripts/test-agent-namespace.sh.
//
// Run with:  node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { AGENT_NS_PID_FILE, inAgentNamespace } from '../src/agent-namespace.ts';

const runWrapped = (env: Record<string, string>) => {
  const [cmd, ...args] = inAgentNamespace(['echo', 'ran']);
  return spawnSync(cmd!, args, { env: { PATH: process.env.PATH!, ...env }, encoding: 'utf8' });
};

test('a container created before the agent namespace runs the command directly', () => {
  const r = runWrapped({});
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'ran\n');
});

test('a container created with the agent namespace refuses to run outside it', { skip: fs.existsSync(AGENT_NS_PID_FILE) }, () => {
  const r = runWrapped({ GREENHOUSE_AGENT_NS: '1' });
  assert.equal(r.status, 125);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /no agent namespace/);
});
