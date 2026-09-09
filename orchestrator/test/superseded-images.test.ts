// A build that rewrites a tag leaves the image the tag pointed at before with no
// name, and podman never collects it on its own, so those images accumulated for
// good. A build now removes what it superseded, and a container's removal takes
// the image that container was the last thing holding. These are the cases where
// neither must.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// podman is the stub binary in fixtures/stub-podman.ts, reached through
// GREENHOUSE_PODMAN (which podman.ts resolves once at module load, hence the
// dynamic import below), so this drives the real ensureImage, ensureProjectImage
// and rm against a store it can put into any state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type State = {
  images: Record<string, { tags: string[] }>;
  containers: Record<string, { image: string; removeFails?: boolean }>;
  builds: string[];
  buildFails?: boolean;
  argv: string[][];
};

const STUB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'stub-podman.ts');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-superseded-'));
const shim = path.join(dir, 'podman');
fs.writeFileSync(shim, `#!/bin/sh\nexec ${process.execPath} ${STUB} --podman "$@"\n`, { mode: 0o755 });
process.env.GREENHOUSE_PODMAN = shim;

const { ensureImage, ensureProjectImage, rm } = await import('../src/podman.ts');

// Full-length IDs, because the guard compares them as strings and a real one is
// what podman prints.
const ID = (c: string) => c.repeat(64);
const BASE = 'greenhouse-agent:real-claude';
const TASK = 'greenhouse-1a2b3c4d';

// Point the stub at a fresh store and hand back a reader/writer for it.
function store(init: Partial<State> = {}) {
  const file = path.join(dir, `state-${Math.random().toString(36).slice(2)}.json`);
  const write = (s: State) => fs.writeFileSync(file, JSON.stringify(s));
  write({ images: {}, containers: {}, builds: [], argv: [], ...init });
  process.env.GREENHOUSE_PODMAN_STATE = file;
  return { read: () => JSON.parse(fs.readFileSync(file, 'utf8')) as State, write };
}

const rmis = (state: State) => state.argv.filter((a) => a[0] === 'rmi');

test('a rebuild removes the image its tag used to point at, and nothing else', async () => {
  const s = store({ builds: [ID('a'), ID('b')] });
  await ensureImage(BASE, '/image');
  assert.deepEqual(rmis(s.read()), [], 'a first build has superseded nothing');

  await ensureImage(BASE, '/image');
  const state = s.read();
  assert.deepEqual(Object.keys(state.images), [ID('b')], 'only the image the tag now names is left');
  assert.deepEqual(state.images[ID('b')].tags, [BASE]);
  // No -f: that flag is what would take a task container's image out from under
  // it, and podman's refusal is the outcome this wants (see the test below).
  assert.deepEqual(rmis(state), [['rmi', ID('a')]]);
});

test('a build the layer cache satisfied removes nothing', async () => {
  const s = store({ builds: [ID('a')] });
  await ensureImage(BASE, '/image');
  await ensureImage(BASE, '/image'); // stub's build queue is empty: same ID back
  const state = s.read();
  assert.deepEqual(Object.keys(state.images), [ID('a')]);
  assert.deepEqual(rmis(state), []);
});

test('an image another tag still names is left alone', async () => {
  // Two projects whose Containerfile, dependency manifests and base image all
  // match build ONE image under both their tags, so the ID one of them
  // supersedes is the other's current image. Podman would untag both.
  const s = store({ builds: [ID('a'), ID('b')] });
  const built = await ensureProjectImage(BASE, 'RUN true\n', null, 'project one');
  assert.equal(built, ID('a'), 'the built ID is what callers compare against');

  const shared = s.read();
  shared.images[ID('a')].tags.push(`${BASE}-project-otherproject`);
  s.write(shared);

  await ensureProjectImage(BASE, 'RUN true\n', null, 'project one');
  const state = s.read();
  assert.deepEqual(rmis(state), []);
  assert.deepEqual(state.images[ID('a')].tags, [`${BASE}-project-otherproject`]);
});

test('an image a container still uses stays, and the build succeeds anyway', async () => {
  const s = store({ builds: [ID('a'), ID('b')] });
  await ensureImage(BASE, '/image');
  const held = s.read();
  held.containers[TASK] = { image: ID('a') }; // a stopped task container awaiting review
  s.write(held);

  await ensureImage(BASE, '/image');
  const state = s.read();
  assert.deepEqual(rmis(state), [['rmi', ID('a')]], 'the removal is attempted');
  assert.ok(state.images[ID('a')], 'podman refuses it and the container keeps its image');
  assert.deepEqual(state.images[ID('b')].tags, [BASE], 'the new image is the tag');
});

test('a failed build removes nothing', async () => {
  const s = store({ builds: [ID('a')] });
  await ensureImage(BASE, '/image');
  const failing = s.read();
  failing.buildFails = true;
  s.write(failing);

  await assert.rejects(() => ensureImage(BASE, '/image'), /podman build failed/);
  const state = s.read();
  assert.deepEqual(rmis(state), []);
  assert.deepEqual(state.images[ID('a')].tags, [BASE], 'the tag still names the image that works');
});

test('a project image build collects the same way, watched or not', async () => {
  // With an onLog the build drops `-q`, so its ID arrives after the step
  // narration rather than alone, and it is the same last line either way.
  const s = store({ builds: [ID('a'), ID('b')] });
  const log: string[] = [];
  await ensureProjectImage(BASE, 'RUN true\n', null, 'one project');
  const built = await ensureProjectImage(BASE, 'RUN true\n', null, 'one project', {
    onLog: (line) => log.push(line),
  });
  const state = s.read();
  assert.equal(built, ID('b'));
  assert.deepEqual(rmis(state), [['rmi', ID('a')]]);
  assert.ok(log.some((l) => l.startsWith('STEP 1/1')), 'the build was narrated');
});

test('removing a container collects the image it was the last thing holding', async () => {
  // What the build above could not do: the request is adopted, its container
  // goes, and the base image it was still running is finally unreferenced.
  const s = store({ builds: [ID('a'), ID('b')] });
  await ensureImage(BASE, '/image');
  const held = s.read();
  held.containers[TASK] = { image: ID('a') };
  s.write(held);
  await ensureImage(BASE, '/image');

  await rm(TASK);
  const state = s.read();
  assert.deepEqual(state.containers, {});
  assert.deepEqual(Object.keys(state.images), [ID('b')], 'the superseded image went with it');
});

test('removing a container leaves an image that is still a tag', async () => {
  // The ordinary case: the container was running the image the tag still names.
  const s = store({ builds: [ID('a')] });
  await ensureImage(BASE, '/image');
  const held = s.read();
  held.containers[TASK] = { image: ID('a') };
  s.write(held);

  await rm(TASK);
  const state = s.read();
  assert.deepEqual(rmis(state), [], 'the RepoTags check answers it without asking podman to remove');
  assert.deepEqual(state.images[ID('a')].tags, [BASE]);
});

test('removing one container leaves an image another container still uses', async () => {
  const s = store({
    images: { [ID('a')]: { tags: [] } },
    containers: { [TASK]: { image: ID('a') }, 'greenhouse-9f8e7d6c': { image: ID('a') } },
  });
  await rm(TASK);
  const state = s.read();
  assert.ok(state.images[ID('a')], 'the second container keeps it');
  assert.deepEqual(Object.keys(state.containers), ['greenhouse-9f8e7d6c']);
});

test('a container removal that fails throws and collects nothing', async () => {
  // podman could not delete a writable layer of tens of gigabytes. destroyTask
  // writes that to stderr, which only happens because this rejects.
  const s = store({
    images: { [ID('a')]: { tags: [] } },
    containers: { [TASK]: { image: ID('a'), removeFails: true } },
  });
  await assert.rejects(() => rm(TASK), /layer not known/);
  const state = s.read();
  assert.deepEqual(rmis(state), []);
  assert.ok(state.images[ID('a')], 'the container still holds it');
});

test('removing a container that is not there is not an error', async () => {
  const s = store({ images: { [ID('a')]: { tags: [BASE] } } });
  await rm(TASK);
  assert.deepEqual(rmis(s.read()), [], 'no image to ask about');
});
