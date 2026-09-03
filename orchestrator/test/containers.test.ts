// The status bar's container overview (src/containers.ts): what it asks podman
// for, and how a container says what it is. podman is mocked, so no containers
// and no podman are needed.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const podman = { calls: [] as string[][], code: 0, out: '[]', err: '' };
mock.module(new URL('../src/podman.ts', import.meta.url).href, {
  namedExports: {
    run: async (args: string[]) => {
      podman.calls.push(args);
      return { code: podman.code, out: podman.out, err: podman.err };
    },
  },
});

const { labelArgs, refFromLabels, listRunningContainers } = await import('../src/containers.ts');

test('a container is created with labels saying what it is, and read back from them', () => {
  const ref = { kind: 'agent' as const, taskId: '1a2b3c4d', projectId: '11223344' };
  assert.deepEqual(labelArgs(ref), [
    '--label', 'greenhouse.kind=agent',
    '--label', 'greenhouse.project=11223344',
    '--label', 'greenhouse.task=1a2b3c4d',
  ]);
  assert.deepEqual(
    refFromLabels({
      'greenhouse.kind': 'agent',
      'greenhouse.project': '11223344',
      'greenhouse.task': '1a2b3c4d',
    }),
    ref,
  );
  // A field with nothing in it is left off rather than written as an empty
  // label, so a label that is present is one with an answer in it.
  assert.deepEqual(labelArgs({ kind: 'demo' }), ['--label', 'greenhouse.kind=demo']);
  assert.deepEqual(refFromLabels({ 'greenhouse.kind': 'demo' }), { kind: 'demo' });
});

test('a container that is not ours, or claims a kind we do not draw, is not one of ours', () => {
  assert.equal(refFromLabels(null), null);
  assert.equal(refFromLabels({}), null);
  assert.equal(refFromLabels({ 'com.example.kind': 'agent' }), null);
  assert.equal(refFromLabels({ 'greenhouse.kind': 'something-else' }), null);
});

// A request between turns is `podman pause`d rather than stopped, and a plain
// `podman ps` leaves a paused container out, so both states are asked for by
// name. Losing this filter would empty the overview of exactly the requests the
// human has open.
test('asks podman for running AND paused containers', async () => {
  podman.calls.length = 0;
  podman.out = '[]';
  await listRunningContainers();

  assert.deepEqual(podman.calls, [[
    'ps', '--filter', 'status=running', '--filter', 'status=paused', '--format', 'json',
  ]]);
});

test('reads podman ps JSON into one row per labelled container', async () => {
  podman.calls.length = 0;
  podman.out = JSON.stringify([
    {
      Names: ['greenhouse-1a2b3c4d'],
      Labels: {
        'greenhouse.kind': 'agent',
        'greenhouse.task': '1a2b3c4d',
        'greenhouse.project': '11223344',
      },
      State: 'paused',
      Status: 'Paused',
      Image: 'greenhouse-agent:real-project-abc',
      StartedAt: 1788434759,
    },
    {
      Names: ['greenhouse-lsp-cb-11223344-main'],
      Labels: { 'greenhouse.kind': 'lsp', 'greenhouse.project': '11223344', 'greenhouse.detail': 'main' },
      State: 'running',
      Status: 'Up 2 minutes',
      Image: 'x',
    },
    // The human's own containers run in the same podman ours does.
    { Names: ['postgres-dev'], Labels: null, State: 'running', Status: 'Up 2 minutes' },
  ]);
  const rows = await listRunningContainers();

  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    name: 'greenhouse-1a2b3c4d',
    kind: 'agent',
    taskId: '1a2b3c4d',
    projectId: '11223344',
    label: null,
    state: 'paused',
    status: 'Paused',
    image: 'greenhouse-agent:real-project-abc',
    startedAt: 1788434759,
  });
  assert.equal(rows[1].kind, 'lsp');
  assert.equal(rows[1].detail, 'main');
  assert.equal(rows[1].startedAt, null);
});

// An agent container created before this install labelled anything: the
// Orchestrator recognises it by the name the task row records.
test('an unlabelled container is offered to the caller before it is dropped', async () => {
  podman.out = JSON.stringify([
    { Names: ['greenhouse-1a2b3c4d'], State: 'running', Status: 'Up 1 second' },
    { Names: ['postgres-dev'], State: 'running', Status: 'Up 1 second' },
  ]);
  const rows = await listRunningContainers((name) =>
    name === 'greenhouse-1a2b3c4d' ? { kind: 'agent', taskId: '1a2b3c4d' } : null,
  );

  assert.equal(rows.length, 1);
  assert.equal(rows[0].taskId, '1a2b3c4d');
});

test('a podman that cannot answer is an error, not an empty list', async () => {
  podman.code = 1;
  podman.err = 'Cannot connect to Podman';
  await assert.rejects(listRunningContainers(), /Cannot connect to Podman/);
  podman.code = 0;
  podman.err = '';
});
