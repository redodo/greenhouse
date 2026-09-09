// Which image the review peek's LSP container runs. The language servers a peek
// can use are whatever that image carries, and a project installs the ones it
// wants by committing them into `.greenhouse/Containerfile` — so the container
// has to run the project's *derived* image (the one its agent works in), not the
// shared base image, and has to notice when that image changes.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// podman is mocked (`ctl.calls` records what was asked of it) while the language
// server itself is the real stub child process from fixtures/stub-lsp.ts, so this
// exercises the real container path — _ensureContainer → `podman exec` → JSON-RPC
// — without needing podman or an image.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LspQueryParams } from '../src/lsp.ts';
import type { LspSource } from '../src/lsp.ts';

const STUB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'stub-lsp.ts');

const ctl = {
  calls: [] as string[][], // every podman argv, in order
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

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args: string[]) => {
      ctl.calls.push(args);
      if (args[0] === 'run') ctl.live.add(args[3]); // ['run','-d','--name',<name>,…]
      if (args[0] === 'rm') ctl.live.delete(args[2]); // ['rm','-f',<name>]
      return { code: 0, out: '', err: '' };
    },
    // podman.ts's rm() runs `podman rm -f` and then collects the image the
    // container was the last thing holding; recorded as the argv it stands for,
    // so a test reads one list of podman calls however the manager removed it.
    rm: async (name: string) => {
      ctl.calls.push(['rm', '-f', name]);
      ctl.live.delete(name);
    },
    isRunning: async (name: string) => ctl.live.has(name),
    // Stand in for `podman exec -i -w /workspace/repo <container> <cmd…>` by
    // running the command host-side: the argv the manager built is what matters.
    spawnPodman: (args: string[]) => {
      ctl.calls.push(args);
      const cmd = args.slice(args.indexOf('-w') + 2 + 1); // …-w /workspace/repo <container> <cmd…>
      return spawn(cmd[0], cmd.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] });
    },
    ensureImage: async () => {},
    ensureProjectImage: async () => 'never called here',
  },
});

const { LspManager } = await import('../src/lsp.ts');

const TREE = {
  'src/util.js': 'export function frobnicate(x) {\n  return x + 1;\n}\n',
  'src/main.js': "import { frobnicate } from './util.js';\nexport const a = frobnicate(1);\n",
};
const QUERY: LspQueryParams = { file: 'src/util.js', line: 0, character: 16, kind: 'references', queryId: 'q1' };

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
function makeManager(hostDir: string, image: LspSource['image']) {
  const command = [process.execPath, STUB, '--serve', JSON.stringify({ refs: [['src/util.js', 0], ['src/main.js', 1]] })];
  const events: { name: string; [key: string]: unknown }[] = [];
  const orch = { getConfig: () => ({ settings: {} }), emit: (name: string, data: Record<string, unknown>) => events.push({ name, ...data }) };
  const manager = new LspManager(orch, {
    lspHost: false,
    image: 'greenhouse-agent:real',
    imageDir: null, // no Containerfile to hash → ensureImage skipped, like a packaged deploy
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

  // Held untyped on purpose: query answers a tagged union (LspQueryResult)
  // and these assertions deliberately read across its arms, printing the
  // failure `reason` as the message on the assertion that the status is ok.
  const res: any = await manager.query(source, QUERY);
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
  const res: any = await manager.query(source, { ...QUERY, queryId: 'q2' });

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

test('a peek waits out an image that is still building, streaming its log', async () => {
  // Resolving can mean *building* the derived image, which takes minutes. The
  // peek waits for it rather than failing — the alternative is telling the human
  // to click the same identifier again later — and it must not index with the base
  // image either: no language server lives there, so the answer would be a wrong
  // "not installed" about a project that installs one. While it waits, the build's
  // own log goes to the sheet.
  ctl.reset();
  const hostDir = makeTree();
  // The build's log sink, captured off the thunk the manager calls.
  let log: ((line: string) => void) | undefined;
  const building = new Promise<any>((resolve) => {
    setTimeout(() => log?.('STEP 1/2: FROM greenhouse-agent:real'), 50);
    setTimeout(() => log?.('STEP 2/2: RUN npm install -g pyright'), 100);
    setTimeout(() => resolve('greenhouse-agent:real-project-slow'), 600);
  });
  const { manager, source, events } = makeManager(hostDir, ({ onLog }: { onLog?: (line: string) => void } = {}) => {
    log = onLog;
    return building;
  });

  const res: any = await manager.query(source, QUERY);
  assert.equal(res.status, 'ok', res.reason);
  assert.deepEqual(
    ctl.runs().map((a) => a[a.length - 2]),
    ['greenhouse-agent:real-project-slow'],
    'the container runs the image the build produced, never the serverless base',
  );
  const built = events.filter((e) => e.phase === 'image' && e.log);
  assert.ok(built.length, events.map((e) => e.phase).join(','));
  assert.match(String(built.at(-1)!.log), /RUN npm install -g pyright/);
  // The build is not the lookup being slow, so it doesn't eat the lookup's own
  // patience: no retry phase, and a real answer at the end of it.
  assert.ok(!events.some((e) => e.phase === 'retry'), events.map((e) => e.phase).join(','));
  await manager.close(source);
  await building;
});

test("the wait for a build comes off the lookup's deadline instead of out of it", async () => {
  // A lookup is bounded (QUERY_DEADLINE_MS) so a pathological server can't spin
  // the sheet forever — but a build is minutes of work that isn't the lookup being
  // slow, so the container start and handshake that follow one keep the patience
  // they'd have had on a warm image.
  ctl.reset();
  const hostDir = makeTree();
  const { manager, source } = makeManager(
    hostDir,
    () => new Promise<any>((resolve) => setTimeout(() => resolve('greenhouse-agent:real-project-slow'), 300)),
  );
  const extended: number[] = [];
  const deadline = {
    at: Date.now() + 90_000,
    get passed() { return Date.now() > this.at; },
    get left() { return this.at - Date.now(); },
    extend(ms: number) { extended.push(ms); this.at += ms; },
  };

  await manager._resolveContainer(source, deadline);

  assert.equal(extended.length, 1);
  assert.ok(extended[0] >= 250, `extended by ${extended[0]}ms`);
  await manager.close(source);
});

test('an image that cannot be built at all reports the build error', async () => {
  ctl.reset();
  const hostDir = makeTree();
  const { manager, source } = makeManager(hostDir, async () => {
    throw new Error('project Containerfile extension line 2: "COPY" is not allowed here');
  });

  const res: any = await manager.query(source, QUERY);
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

  const [defs, refs]: any[] = await Promise.all([
    manager.query(source, { ...QUERY, kind: 'definition' }),
    manager.query(source, QUERY),
  ]);

  assert.equal(defs.status, 'ok', defs.reason);
  assert.equal(refs.status, 'ok', refs.reason);
  assert.equal(ctl.runs().length, 1, 'one `podman run`, not a name collision');
  await manager.close(source);
});

test('close() reclaims the container and cache volume it never launched itself', async () => {
  // Teardown goes by the deterministic names (LspNames) so a task destroyed in
  // a LATER app session (after an idle teardown, or after a restart or crash)
  // can still reclaim what an earlier session created. It used to be gated on
  // this manager having a launch in memory, which left exactly those cases
  // leaking greenhouse-lsp-<id> and greenhouse-lsp-cache-<id> for good.
  ctl.reset();
  const hostDir = makeTree();
  const { manager, source } = makeManager(hostDir, async () => 'greenhouse-agent:real-project-abc123');

  await manager.close(source); // nothing launched in this manager's lifetime
  assert.deepEqual(ctl.calls, [
    ['rm', '-f', 'greenhouse-lsp-t1'],
    ['volume', 'rm', 'greenhouse-lsp-cache-t1'],
  ]);
});

test('an idle-style close keeps the cache volume; the final close still removes it', async () => {
  // The idle sweep and app shutdown pass keepCache so the next peek only pays a
  // container start, not a reindex; the close that ends the source's life
  // (task destroy) must still remove the volume afterwards.
  ctl.reset();
  const hostDir = makeTree();
  const { manager, source } = makeManager(hostDir, async () => 'greenhouse-agent:real-project-abc123');

  await manager.query(source, QUERY);
  await manager.close(source, { keepCache: true });
  const volumeCalls = () => ctl.calls.filter((a) => a[0] === 'volume');
  assert.deepEqual(volumeCalls(), [], 'keepCache spared the volume');

  await manager.close(source);
  assert.deepEqual(volumeCalls(), [['volume', 'rm', 'greenhouse-lsp-cache-t1']]);
});
