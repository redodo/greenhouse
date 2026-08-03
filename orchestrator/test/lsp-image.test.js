// Which image the review peek's LSP container runs. The language servers a peek
// can use are whatever that image carries, and a project installs the ones it
// wants by committing them into `.greenhouse/Containerfile` — so the container
// has to run the project's *derived* image (the one its agent works in), not the
// shared base image, and has to notice when that image changes.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// podman is mocked (`ctl.calls` records what was asked of it) while the language
// server itself is the real stub child process from fixtures/stub-lsp.js, so this
// exercises the real container path — _ensureContainer → `podman exec` → JSON-RPC
// — without needing podman or an image.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STUB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'stub-lsp.js');

const ctl = {
  calls: [], // every podman argv, in order
  live: new Set(), // containers podman would report as running
  reset() {
    this.calls = [];
    this.live = new Set();
  },
  // The `podman run` argvs, so a test can assert which image each launch used.
  runs() {
    return this.calls.filter((a) => a[0] === 'run');
  },
};

const podmanUrl = new URL('../src/podman.js', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args) => {
      ctl.calls.push(args);
      if (args[0] === 'run') ctl.live.add(args[3]); // ['run','-d','--name',<name>,…]
      if (args[0] === 'rm') ctl.live.delete(args[2]); // ['rm','-f',<name>]
      return { code: 0, out: '', err: '' };
    },
    isRunning: async (name) => ctl.live.has(name),
    // Stand in for `podman exec -i -w /workspace/repo <container> <cmd…>` by
    // running the command host-side: the argv the manager built is what matters.
    spawnPodman: (args) => {
      ctl.calls.push(args);
      const cmd = args.slice(args.indexOf('-w') + 2 + 1); // …-w /workspace/repo <container> <cmd…>
      return spawn(cmd[0], cmd.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] });
    },
    ensureImage: async () => {},
    ensureProjectImage: async () => 'never called here',
  },
});

const { LspManager } = await import('../src/lsp.js');

const TREE = {
  'src/util.js': 'export function frobnicate(x) {\n  return x + 1;\n}\n',
  'src/main.js': "import { frobnicate } from './util.js';\nexport const a = frobnicate(1);\n",
};
const QUERY = { file: 'src/util.js', line: 0, character: 16, kind: 'references', queryId: 'q1' };

function makeTree() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-image-test-'));
  for (const [rel, content] of Object.entries(TREE)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

// A container-mode manager (config.lspHost off) over a real tree, with `image`
// supplied the way the Orchestrator supplies it: an async thunk.
function makeManager(hostDir, image, { lspImageWaitMs } = {}) {
  const command = [process.execPath, STUB, '--serve', JSON.stringify({ refs: [['src/util.js', 0], ['src/main.js', 1]] })];
  const events = [];
  const orch = { getConfig: () => ({ settings: {} }), emit: (name, data) => events.push({ name, ...data }) };
  const manager = new LspManager(orch, {
    lspHost: false,
    image: 'greenhouse-agent:real',
    imageDir: null, // no Containerfile to hash → ensureImage skipped, like a packaged deploy
    lspImageWaitMs,
  });
  const source = {
    key: 'task:t1',
    hostDir,
    containerName: 'greenhouse-lsp-t1',
    cacheVol: 'greenhouse-lsp-cache-t1',
    image,
    // The project's committed `.greenhouse/lsp.json`, which is the whole registry.
    servers: { javascript: { command, extensions: ['.js', '.mjs', '.cjs'] } },
  };
  return { manager, source, events };
}

test("the LSP container runs the project's derived image, not the base image", async () => {
  ctl.reset();
  const hostDir = makeTree();
  const { manager, source } = makeManager(hostDir, async () => 'greenhouse-agent:real-project-abc123');

  const res = await manager.query(source, QUERY);
  assert.equal(res.status, 'ok', res.reason);
  assert.equal(ctl.runs().length, 1);
  assert.ok(
    ctl.runs()[0].includes('greenhouse-agent:real-project-abc123'),
    ctl.runs()[0].join(' '),
  );
  await manager.close(source);
});

test('a changed project image replaces the container instead of reusing it', async () => {
  // A repo that edits its `.greenhouse/Containerfile` (or whose derived image
  // finished building since the last peek) must not keep getting a container
  // that predates the servers it just installed.
  ctl.reset();
  const hostDir = makeTree();
  let image = 'greenhouse-agent:real-project-old';
  const { manager, source } = makeManager(hostDir, async () => image);

  await manager.query(source, QUERY);
  image = 'greenhouse-agent:real-project-new';
  manager._evictSession(source, 'javascript'); // next lookup relaunches the server
  const res = await manager.query(source, { ...QUERY, queryId: 'q2' });

  assert.equal(res.status, 'ok', res.reason);
  assert.deepEqual(
    ctl.runs().map((a) => a[a.length - 2]),
    ['greenhouse-agent:real-project-old', 'greenhouse-agent:real-project-new'],
  );
  await manager.close(source);
});

test('the same image reuses the running container', async () => {
  ctl.reset();
  const hostDir = makeTree();
  const { manager, source } = makeManager(hostDir, async () => 'greenhouse-agent:real-project-abc123');

  await manager.query(source, QUERY);
  manager._evictSession(source, 'javascript');
  await manager.query(source, { ...QUERY, queryId: 'q2' });

  assert.equal(ctl.runs().length, 1, 'one container for both lookups');
  await manager.close(source);
});

test('an image that is still building is reported, not substituted with the base image', async () => {
  // Resolving can mean *building* the derived image, which takes minutes. A peek
  // must never sit behind that — but it must not index with the base image
  // either: no language server lives there, so the answer would be a wrong "not
  // installed" about a project that installs one. Say what we're waiting on, once.
  ctl.reset();
  const hostDir = makeTree();
  const building = new Promise((resolve) => setTimeout(() => resolve('greenhouse-agent:real-project-slow'), 2000));
  const { manager, source, events } = makeManager(hostDir, () => building, { lspImageWaitMs: 50 });

  const res = await manager.query(source, QUERY);
  assert.equal(res.status, 'error');
  assert.match(res.reason, /image is still building/);
  assert.equal(ctl.runs().length, 0, 'no container started against a serverless base image');
  assert.ok(
    events.some((e) => e.phase === 'image'),
    'the sheet is told it is waiting on the image',
  );
  // …and it gives up in one go: no second and third launch for the same answer.
  assert.ok(!events.some((e) => e.phase === 'retry'), events.map((e) => e.phase).join(','));
  await manager.close(source);
  await building;
});

test('an image that cannot be built at all reports the build error', async () => {
  ctl.reset();
  const hostDir = makeTree();
  const { manager, source } = makeManager(hostDir, async () => {
    throw new Error('project Containerfile extension line 2: "COPY" is not allowed here');
  });

  const res = await manager.query(source, QUERY);
  assert.equal(res.status, 'error');
  assert.match(res.reason, /could not prepare this project's image: .*"COPY" is not allowed/);
  assert.equal(ctl.runs().length, 0);
  await manager.close(source);
});

test('concurrent lookups share one container launch', async () => {
  // A single review peek fires definition and references at once; both land in
  // _ensureContainer before either has a container.
  ctl.reset();
  const hostDir = makeTree();
  const { manager, source } = makeManager(hostDir, async () => 'greenhouse-agent:real-project-abc123');

  const [defs, refs] = await Promise.all([
    manager.query(source, { ...QUERY, kind: 'definition' }),
    manager.query(source, QUERY),
  ]);

  assert.equal(defs.status, 'ok', defs.reason);
  assert.equal(refs.status, 'ok', refs.reason);
  assert.equal(ctl.runs().length, 1, 'one `podman run`, not a name collision');
  await manager.close(source);
});
