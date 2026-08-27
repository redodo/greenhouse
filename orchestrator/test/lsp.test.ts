// LspManager behavior the review peek depends on, driven against the stub
// language server in fixtures/stub-lsp.ts: a real child process, real
// Content-Length JSON-RPC, real LspClient — only the server's *answers* are
// scripted, so each of the failure modes these guard against is deterministic.
//
// Everything here runs host-side (config.lspHost), the same escape hatch the
// engine already documents for dev/base-side use; the container path is the
// same code with `podman exec` in front of the spawn.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import { LspManager } from '../src/lsp.ts';
import type { LspQueryParams } from '../src/lsp.ts';
import type { LspLocation } from '../src/lsp.ts';

const STUB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'stub-lsp.ts');

let treeSeq = 0;
function makeTree(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `lsp-test-${treeSeq++}-`));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

// A manager wired to the stub, plus the status events it emitted. `servers` is a
// function given the stub's argv, returning the registry entries to put on the
// source — a repo's committed `.greenhouse/lsp.json`, as the Orchestrator
// resolves it, which is the *only* registry there is: no built-in defaults, no
// global layer. It defaults to a JS/TS/Python stand-in stack, where every entry
// carries its own extensions and only `javascript` asks to have the tree opened
// at it (`python` stands in for a server that indexes the workspace itself).
const STUB_SERVERS = (command: string) => ({
  javascript: {
    command,
    extensions: ['.js', '.mjs', '.cjs', '.jsx'],
    preopenFiles: {
      extensions: ['.js', '.mjs', '.cjs', '.jsx'],
      skipIfProjectFile: ['tsconfig.json'],
    },
  },
  typescript: { command, extensions: ['.ts', '.tsx', '.mts', '.cts'] },
  python: { command, extensions: ['.py', '.pyi'] },
});

function makeManager(stubConfig: { progressMs?: number; refsWhileBusy?: number; refs?: (string | number)[][] | (string | number)[][]; thinRefsForCalls?: number; emptyDefsForCalls?: number; needsConfiguration?: boolean; dieOnFirstLaunchAfterRequests?: number; exitCode?: number; defEchoes?: boolean; diagnostics?: (string | number)[][]; defBinding?: number[]; diagnosticsAfterMs?: number; }, { hostDir, lspHost = true, servers = STUB_SERVERS }: any = {}) {
  const statePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-state-')), 'state.json');
  const command = [process.execPath, STUB, '--serve', JSON.stringify({ statePath, ...stubConfig })];
  const events: { name: string; [key: string]: unknown }[] = [];
  const orch = {
    getConfig: () => ({ settings: {} }),
    emit: (name: string, data: any) => events.push({ name, ...data }),
  };
  const manager = new LspManager(orch, { lspHost, image: 'unused', imageDir: null });
  const source = {
    key: 'test', hostDir, containerName: 'unused', cacheVol: 'unused',
    servers: servers(command),
  };
  const readState = () => JSON.parse(fs.readFileSync(statePath, 'utf8'));
  return { manager, source, events, readState, command };
}

const JS_TREE = {
  'src/util.js': 'export function frobnicate(x) {\n  return x + 1;\n}\n',
  'src/main.js': "import { frobnicate } from './util.js';\nexport const a = frobnicate(1);\n",
  'src/other.js': "import { frobnicate } from './util.js';\nexport const b = frobnicate(2);\n",
};
const QUERY: LspQueryParams = { file: 'src/util.js', line: 0, character: 16, kind: 'references', queryId: 'q1' };

test('references wait for the server to finish loading its project', async () => {
  // The bug this guards: the peek fired references at a cold server, got the
  // declaration back and showed "References (1)". The server says when it is
  // busy (workDoneProgress) — the answer has to wait for that to end.
  const hostDir = makeTree(JS_TREE);
  const { manager, source } = makeManager(
    {
      progressMs: 400,
      refsWhileBusy: 1,
      refs: [['src/util.js', 0], ['src/main.js', 1], ['src/other.js', 1]],
    },
    { hostDir },
  );
  // Held untyped on purpose: query answers a tagged union (LspQueryResult)
  // and these assertions deliberately read across its arms, printing the
  // failure `reason` as the message on the assertion that the status is ok.
  const res: any = await manager.query(source, QUERY);
  assert.equal(res.status, 'ok', res.reason);
  assert.deepEqual(
    res.locations.map((l: LspLocation) => `${l.path}:${l.line}`),
    ['src/util.js:1', 'src/main.js:2', 'src/other.js:2'],
  );
  await manager.close(source);
});

test('a declaration-only answer from a fresh server is retried even with no progress reported', async () => {
  // Not every server reports progress. A lone location from a session that only
  // just started is the other tell that the index isn't warm yet.
  const hostDir = makeTree(JS_TREE);
  const { manager, source } = makeManager(
    { thinRefsForCalls: 2, refs: [['src/util.js', 0], ['src/main.js', 1]] },
    { hostDir },
  );
  const res: any = await manager.query(source, QUERY);
  assert.equal(res.locations.length, 2);
  await manager.close(source);
});

test('the silent prefetch does not pay for the declaration-only retry', async () => {
  // ensureResolvable asks this same question for every identifier in a file and
  // only needs "is there anything at all", so the extra round trips are reserved
  // for a lookup someone is watching.
  const hostDir = makeTree(JS_TREE);
  const { manager, source } = makeManager(
    { thinRefsForCalls: 2, refs: [['src/util.js', 0], ['src/main.js', 1]] },
    { hostDir },
  );
  const thin: any = await manager.query(source, { ...QUERY, queryId: undefined });
  assert.equal(thin.locations.length, 1, 'takes the first answer as-is');
  await manager.close(source);
});

test('an empty definition from a fresh server is retried too, not read as "none"', async () => {
  // bash-language-server (this repo's shell server) indexes in the background and
  // announces nothing while it does — until it finishes, every definition comes
  // back empty, including one declared in the clicked file. Read as a settled
  // answer, that made the first peek of a session on a .sh file say "No
  // definition found" (design/lsp-reliability.md §6).
  const hostDir = makeTree(JS_TREE);
  const { manager, source } = makeManager(
    { emptyDefsForCalls: 2, refs: [['src/util.js', 0]] },
    { hostDir },
  );
  const res: any = await manager.query(source, { ...QUERY, kind: 'definition' });
  assert.deepEqual(res.locations.map((l: LspLocation) => l.path), ['src/util.js']);
  await manager.close(source);
});

test('the silent prefetch does not pay for the empty-definition retry either', async () => {
  // Same reason as the declaration-only case above: most positions the
  // resolvability prefetch asks about genuinely have no definition, so the
  // patience is reserved for a lookup someone is watching.
  const hostDir = makeTree(JS_TREE);
  const { manager, source, readState } = makeManager(
    { emptyDefsForCalls: 2, refs: [['src/util.js', 0]] },
    { hostDir },
  );
  const res: any = await manager.query(source, { ...QUERY, kind: 'definition', queryId: undefined });
  assert.deepEqual(res.locations, []);
  assert.equal(readState().defCalls, 1, 'asked once and took the answer');
  await manager.close(source);
});

test('a genuinely single-location answer is still returned', async () => {
  const hostDir = makeTree(JS_TREE);
  const { manager, source } = makeManager({ refs: [['src/util.js', 0]] }, { hostDir });
  const res: any = await manager.query(source, QUERY);
  assert.deepEqual(res.locations.map((l: LspLocation) => l.path), ['src/util.js']);
  await manager.close(source);
});

test('server-initiated requests are answered', async () => {
  // workspace/configuration used to go unanswered on the theory that servers
  // tolerate it. Pyright does not: it returned only the declaration until it
  // got its settings.
  const hostDir = makeTree(JS_TREE);
  const { manager, source, readState } = makeManager(
    { needsConfiguration: true, refs: [['src/util.js', 0], ['src/main.js', 1]] },
    { hostDir },
  );
  const res: any = await manager.query(source, QUERY);
  assert.equal(res.locations.length, 2);
  assert.equal(readState().configReplied, true);
  await manager.close(source);
});

test('a server that dies mid-request is respawned and the lookup retried', async () => {
  const hostDir = makeTree(JS_TREE);
  const { manager, source, events } = makeManager(
    { dieOnFirstLaunchAfterRequests: 1, refs: [['src/util.js', 0], ['src/main.js', 1]] },
    { hostDir },
  );
  const res: any = await manager.query(source, QUERY);
  assert.equal(res.status, 'ok', res.reason);
  assert.equal(res.locations.length, 2);
  const retry = events.find((e) => e.phase === 'retry');
  assert.ok(retry, 'a retry status was reported to the UI');
  assert.match(String(retry!.error), /exited/);
  await manager.close(source);
});

test('a server that dies on the very first definition request is not read as "no definition"', async () => {
  // The definition path used to swallow that failure and answer status:'ok'
  // with no locations; the sheet then said "No definition found" for a lookup
  // that never ran, while the same death on the references path was retried
  // with a fresh server. Both now go through query()'s retry.
  const hostDir = makeTree(JS_TREE);
  const { manager, source, events } = makeManager(
    { dieOnFirstLaunchAfterRequests: 1, refs: [['src/util.js', 0], ['src/main.js', 1]] },
    { hostDir },
  );
  const res: any = await manager.query(source, { ...QUERY, kind: 'definition' });
  assert.equal(res.status, 'ok', res.reason);
  assert.deepEqual(
    res.locations.map((l: LspLocation) => `${l.path}:${l.line}`),
    ['src/util.js:1'],
  );
  assert.ok(events.some((e) => e.phase === 'retry'), 'the failure was retried, not silently dropped');
  await manager.close(source);
});

test('status phases are reported in the order they happen', async () => {
  const hostDir = makeTree(JS_TREE);
  const { manager, source, events } = makeManager({ refs: [['src/util.js', 0]] }, { hostDir });
  await manager.query(source, QUERY);
  const phases = events.filter((e) => e.name === 'lsp:status').map((e) => e.phase);
  assert.deepEqual(phases.slice(0, 4), ['starting', 'server', 'indexing', 'query']);
  assert.ok(events.every((e) => e.queryId === 'q1'));

  // A second lookup on the warm session goes straight to "looking up".
  events.length = 0;
  await manager.query(source, { ...QUERY, queryId: 'q2' });
  assert.deepEqual(events.map((e) => e.phase), ['query', 'query']);
  await manager.close(source);
});

test('a lookup with no queryId stays silent (the hover prefetch must not narrate)', async () => {
  const hostDir = makeTree(JS_TREE);
  const { manager, source, events } = makeManager({ refs: [['src/util.js', 0]] }, { hostDir });
  await manager.query(source, { ...QUERY, queryId: undefined });
  assert.deepEqual(events, []);
  await manager.close(source);
});

test('a tree with no tsconfig gets its other source files opened, so references can leave the file', async () => {
  // tsserver puts a file that no tsconfig covers into an "inferred project"
  // holding only what the editor opened — which is why references in a plain
  // ESM tree (orchestrator/, say) never reached another file.
  const hostDir = makeTree(JS_TREE);
  const { manager, source, readState } = makeManager({ refs: [['src/util.js', 0]] }, { hostDir });
  await manager.query(source, QUERY);
  assert.deepEqual(readState().opened.sort(), ['src/main.js', 'src/other.js', 'src/util.js']);
  await manager.close(source);
});

test('a tree with a tsconfig is left alone — the server already knows the project', async () => {
  const hostDir = makeTree({ ...JS_TREE, 'tsconfig.json': '{}' });
  const { manager, source, readState } = makeManager({ refs: [['src/util.js', 0]] }, { hostDir });
  await manager.query(source, QUERY);
  assert.deepEqual(readState().opened, ['src/util.js']);
  await manager.close(source);
});

test('pre-opening skips dependency and build directories', async () => {
  const hostDir = makeTree({
    ...JS_TREE,
    'node_modules/dep/index.js': 'export const x = 1;\n',
    'dist/bundle.js': 'export const y = 1;\n',
  });
  const { manager, source, readState } = makeManager({ refs: [['src/util.js', 0]] }, { hostDir });
  await manager.query(source, QUERY);
  const opened = readState().opened;
  assert.ok(!opened.some((f: string) => f.startsWith('node_modules/') || f.startsWith('dist/')), opened.join());
  await manager.close(source);
});

test('pre-opening is the entry\'s own rule, whatever the project calls the language', async () => {
  // Which servers must be handed the rest of the tree is declared next to the
  // command that needs it (`.greenhouse/lsp.json`), so it works for a repo that
  // names the language anything it likes — and `extensions` defaults to the
  // entry's own.
  const hostDir = makeTree(JS_TREE);
  const { manager, source, readState } = makeManager(
    { refs: [['src/util.js', 0]] },
    {
      hostDir,
      servers: (command: string) => ({
        'js-by-another-name': { command, extensions: ['.js'], preopenFiles: {} },
      }),
    },
  );
  await manager.query(source, QUERY);
  assert.deepEqual(readState().opened.sort(), ['src/main.js', 'src/other.js', 'src/util.js']);
  await manager.close(source);
});

test('an entry that declares no preopen rule is never pre-opened', async () => {
  // The default: pyright walks the workspace itself, so opening files at it would
  // be pure cost — and its entry says nothing about pre-opening.
  const hostDir = makeTree({ 'pkg/util.py': 'def frobnicate(x):\n    return x\n', 'pkg/main.py': 'x = 1\n' });
  const { manager, source, readState } = makeManager({ refs: [['pkg/util.py', 0]] }, { hostDir });
  await manager.query(source, { ...QUERY, file: 'pkg/util.py', line: 0, character: 4 });
  assert.deepEqual(readState().opened, ['pkg/util.py']);
  await manager.close(source);
});

test('a containerised server is told processId null, a host-side one our own pid', async () => {
  // A server given a processId watches it and exits when it disappears. In a
  // container that pid is resolved in the container's PID namespace, where the
  // orchestrator's host pid does not exist — so the server killed itself a few
  // seconds after every launch ("lsp process exited (1)").
  const hostDir = makeTree(JS_TREE);
  for (const lspHost of [true, false]) {
    const { manager, source, readState } = makeManager({ refs: [['src/util.js', 0]] }, { hostDir, lspHost });
    if (!lspHost) {
      // Stand in for `podman exec` — the rest of the launch path is unchanged.
      manager._spawnServer = LspManager.prototype._spawnServer.bind({
        ...manager,
        config: { ...manager.config, lspHost: true },
      });
      manager._rootDir = () => hostDir;
    }
    await manager.query(source, QUERY);
    assert.equal(readState().initialize.processId, lspHost ? process.pid : null);
    await manager.close(source);
  }
});

// ---- project-supplied configuration ---------------------------------------
// The servers a peek can use are the ones the project's own image installs
// (`.greenhouse/Containerfile`), so the same project says which language they
// serve — `.greenhouse/lsp.json`, arriving here as source.servers, and the only
// registry there is.

test("a project's own registry entry serves any language it likes", async () => {
  const hostDir = makeTree({ 'src/main.zig': 'const std = @import("std");\nfn frobnicate() void {}\n' });
  const { manager, source, readState } = makeManager(
    { refs: [['src/main.zig', 1]] },
    { hostDir, servers: (command: string) => ({ zig: { command, extensions: ['.zig'] } }) },
  );
  const res: any = await manager.query(source, { ...QUERY, file: 'src/main.zig', line: 1, character: 3 });
  assert.equal(res.status, 'ok', res.reason);
  assert.deepEqual(res.locations.map((l: LspLocation) => `${l.path}:${l.line}`), ['src/main.zig:2']);
  // The extension it declared also decides the didOpen languageId, so the server
  // parses the file as what it is.
  assert.equal(readState().languageIds['src/main.zig'], 'zig');
  await manager.close(source);
});

test("the project's entry is the one launched — there is nothing else to fall back on", async () => {
  // No defaults anywhere: name a binary that doesn't exist and the lookup fails
  // on *that* binary rather than quietly finding some other server for .js.
  const hostDir = makeTree(JS_TREE);
  const { manager, source } = makeManager(
    { refs: [['src/util.js', 0], ['src/main.js', 1]] },
    {
      hostDir,
      servers: () => ({
        javascript: { command: ['greenhouse-no-such-language-server'], extensions: ['.js'] },
      }),
    },
  );
  const res: any = await manager.query(source, QUERY);
  assert.equal(res.status, 'error');
  assert.match(res.reason, /greenhouse-no-such-language-server/);
  await manager.close(source);
});

test('an extension the project maps nowhere has no language server', async () => {
  // The only ext→language source is what a registry entry claims: no built-in
  // table backstops it, so a .zig file in a project that maps only JS/TS is a
  // conclusive "no server", not a lookup against the wrong one.
  const hostDir = makeTree({ 'src/main.zig': 'fn frobnicate() void {}\n' });
  const { manager, source } = makeManager({}, { hostDir });
  const res: any = await manager.query(source, { ...QUERY, file: 'src/main.zig', line: 0, character: 3 });
  assert.equal(res.status, 'no-server');
  await manager.close(source);
});

test('a language with no configured server is answered conclusively, not as a failure', async () => {
  // The engine's whole job here is to be unambiguous: 'no-server' says "this
  // project configures none for that file" and carries nothing but the extension
  // — no reason to mistake for an error, and no locations to mistake for a hit.
  // What the reviewer is told about it is the UI's copy (LspSetupHelp in
  // app/src/renderer/src/lsp-peek.tsx), not instructions built here.
  const hostDir = makeTree({ 'main.zig': 'fn frobnicate() void {}\n' });
  const { manager, source } = makeManager({}, { hostDir });
  const res: any = await manager.query(source, { ...QUERY, file: 'main.zig', line: 0, character: 3 });
  assert.deepEqual(res, { status: 'no-server', ext: '.zig' });
  await manager.close(source);
});

test('a lookup that fails is an error, not a "no server"', async () => {
  // The distinction the UI keys off: a dead server is a failure to report, not a
  // configuration gap to walk someone through.
  const hostDir = makeTree(JS_TREE);
  const { manager, source } = makeManager({ exitCode: 1 }, { hostDir });
  const res: any = await manager.query(source, QUERY);
  assert.equal(res.status, 'error', 'a crashed server is not a missing configuration');
  await manager.close(source);
});

test('a server binary missing from the image is reported as such, and not retried', async () => {
  // `podman exec` of a command that isn't in the image exits 127. No number of
  // retries — or fresh containers — installs it, and the fix is one line in the
  // project's Containerfile, so say that instead of "language server unavailable"
  // after three launches.
  const hostDir = makeTree(JS_TREE);
  const { manager, source, readState } = makeManager({ exitCode: 127 }, { hostDir, lspHost: false });
  // Container mode (so the reason talks about the image), host-side spawn (so the
  // test needs no podman) — the same split the processId test uses.
  manager._spawnServer = LspManager.prototype._spawnServer.bind({
    ...manager,
    config: { ...manager.config, lspHost: true },
  });
  manager._rootDir = () => hostDir;

  const res: any = await manager.query(source, QUERY);
  assert.equal(res.status, 'error');
  assert.match(res.reason, /is not installed in this project's image/);
  assert.match(res.reason, /\.greenhouse\/Containerfile/);
  assert.equal(readState().launches, 1, 'a missing binary is not a transient failure');
  await manager.close(source);
});

// An import that doesn't resolve — the shape a reviewed tree is usually in for a
// dependency, since a task's clone only has `node_modules` if its agent happened
// to run an install and the checkout materialized for an adopted task never does.
// tsserver answers "go to definition" on such a symbol with the import specifier
// itself, which the peek used to present as the definition: the very line the
// reviewer clicked, labelled "clicked". The *reason* comes from the server's own
// diagnostics — resolving a module specifier is its job, so none of this knows
// what a `node_modules` is.
const DEP_TREE = {
  'src/app.js': "import { useThing } from 'widgets';\nexport const x = useThing();\n",
};
const DEP_QUERY: LspQueryParams = { file: 'src/app.js', line: 0, character: 9, kind: 'definition', queryId: 'q1' };
const CANNOT_FIND = "Cannot find module 'widgets' or its corresponding type declarations.";
const DEP_DIAGS = [['src/app.js', 0, CANNOT_FIND]];

test("an import the server can't resolve is explained in its own words, not answered with the import line", async () => {
  const hostDir = makeTree(DEP_TREE);
  const { manager, source } = makeManager({ defEchoes: true, diagnostics: DEP_DIAGS }, { hostDir });
  const res: any = await manager.query(source, DEP_QUERY);
  assert.equal(res.status, 'ok', res.reason);
  assert.deepEqual(res.locations, [], 'the import line is not its own definition');
  assert.match(res.note, /Cannot find module 'widgets'/);
  await manager.close(source);
});

test('the same dead end is reported from a usage site, not just the import line', async () => {
  // The reviewer more often clicks the usage; definition hops to the import
  // binding and stalls there, which is where the dead end has to be recognized.
  const hostDir = makeTree(DEP_TREE);
  const { manager, source } = makeManager(
    { defEchoes: true, defBinding: [0, 9], diagnostics: DEP_DIAGS },
    { hostDir },
  );
  const res: any = await manager.query(source, { ...DEP_QUERY, line: 1, character: 19 });
  assert.deepEqual(res.locations, []);
  assert.match(res.note, /Cannot find module 'widgets'/);
  await manager.close(source);
});

test("diagnostics that arrive after the lookup are still waited for", async () => {
  // They're pushed asynchronously, typically as the project finishes loading, so
  // a lookup that gets there first has to give the server a moment.
  const hostDir = makeTree(DEP_TREE);
  const { manager, source } = makeManager(
    { defEchoes: true, diagnostics: DEP_DIAGS, diagnosticsAfterMs: 700 },
    { hostDir },
  );
  const res: any = await manager.query(source, DEP_QUERY);
  assert.match(res.note, /Cannot find module 'widgets'/);
  await manager.close(source);
});

test('a binding the server has no complaint about is kept as the answer', async () => {
  // Nothing to pass on → nothing invented: the binding stands, exactly as before.
  // This is also why a `tsconfig` paths alias or any other specifier we'd have had
  // to reason about ourselves can't be explained away — only the server's own
  // error is ever repeated.
  const hostDir = makeTree(DEP_TREE);
  const { manager, source } = makeManager({ defEchoes: true }, { hostDir });
  const res: any = await manager.query(source, DEP_QUERY);
  assert.deepEqual(res.locations.map((l: LspLocation) => `${l.path}:${l.line}`), ['src/app.js:1']);
  assert.equal(res.note, undefined);
  await manager.close(source);
});

test('a definition that will not move forward stops once the server reports itself quiet', async () => {
  // The retry loops exist for the cold-server race, and the server tells us when
  // that race is over. Before this, an unresolvable import spent the whole budget
  // (8 x 250ms, twice: initial query and hop) re-asking a server that had already
  // finished loading.
  const hostDir = makeTree(DEP_TREE);
  const { manager, source, readState } = makeManager(
    { defEchoes: true, progressMs: 50, diagnostics: DEP_DIAGS },
    { hostDir },
  );
  const res: any = await manager.query(source, DEP_QUERY);
  assert.match(res.note, /Cannot find module 'widgets'/);
  assert.ok(readState().defCalls <= 4, `asked ${readState().defCalls} times, not the full budget`);
  await manager.close(source);
});

// What an answer costs. `references` on a widely used symbol names one big file
// hundreds of times over — in the tree this repo reviews, ~2000 hits in a 2 MB
// `electron.d.ts` — and the review UI fires one such query per identifier it
// renders (the hover-resolvability prefetch). Normalizing that answer used to
// re-read the file per *hit* and cut each preview straight out of the text, which
// V8 hands back as a view that keeps the whole parent alive: 4.3 GB of heap in
// 1916 copies of one .d.ts, twice on 2026-07-27 (design/heap-diagnostics.md §7).
// Both assertions below fail on that code — the second by ~700 MB.
v8.setFlagsFromString('--expose-gc');
const forceGc = vm.runInNewContext('gc');

const BIG_HITS = 400;
const BIG_LINES = 20000; // ~1.7 MB of text, an order of magnitude under electron.d.ts
const BIG_DTS = Array.from(
  { length: BIG_LINES },
  (_, i) => `  declare function someExportedName${i}(options: SomeOptionsObject): Promise<void>;`,
).join('\n');
// A tsconfig so the tree isn't seeded (see above) — then every read during the
// lookup is one this test is actually about.
const BIG_TREE = { ...JS_TREE, 'tsconfig.json': '{}', 'big.d.ts': BIG_DTS };

// Both of these tear down through `t.after` rather than a trailing close(): a
// failing assertion would otherwise leave the stub server running and the test
// process unable to exit, which is a poor way to learn the leak is back.
test('a many-hit answer reads each file once, not once per hit', async (t) => {
  const hostDir = makeTree(BIG_TREE);
  const refs = Array.from({ length: BIG_HITS }, (_, i) => ['big.d.ts', i]);
  const { manager, source } = makeManager({ refs }, { hostDir });
  t.after(() => manager.close(source));
  // Counted by hand rather than with t.mock.method, which keeps every call's
  // *result* — i.e. a copy of the file per read, the very thing under test.
  const realReadFileSync = fs.readFileSync;
  let bigReads = 0;
  fs.readFileSync = function counted(this: any, p, ...rest) {
    if (String(p).endsWith('big.d.ts')) bigReads++;
    return realReadFileSync.call(this, p, ...rest);
  } as typeof fs.readFileSync;
  try {
    const res: any = await manager.query(source, QUERY);
    assert.equal(res.locations.length, BIG_HITS);
    assert.equal(bigReads, 1, `read big.d.ts ${bigReads} times for ${BIG_HITS} hits`);
    assert.equal(
      res.locations[7].preview,
      'declare function someExportedName7(options: SomeOptionsObject): Promise<void>;',
    );
  } finally {
    fs.readFileSync = realReadFileSync;
  }
});

test('previews do not retain the file text they were cut from', async (t) => {
  const hostDir = makeTree(BIG_TREE);
  const refs = Array.from({ length: BIG_HITS }, (_, i) => ['big.d.ts', i]);
  const { manager, source } = makeManager({ refs }, { hostDir });
  t.after(() => manager.close(source));

  forceGc();
  const before = process.memoryUsage().heapUsed;
  const res: any = await manager.query(source, QUERY);
  forceGc();
  const retained = process.memoryUsage().heapUsed - before;
  // The previews themselves are ~30 KB all told; the budget is loose because it
  // only has to separate "the previews" from "the file, once per hit".
  assert.ok(
    retained < 32 * 1024 * 1024,
    `${BIG_HITS} previews retained ${(retained / 1024 / 1024).toFixed(1)} MB of heap`,
  );
  assert.equal(res.locations.length, BIG_HITS); // …with the answer still alive
});

test('a source nobody is peeking at any more is torn down when idle', async () => {
  // Its container is not frozen between peeks, it just runs — holding a server
  // that has indexed the whole tree — and until this existed the only thing
  // that ever removed one was closing the task/project it belonged to.
  const hostDir = makeTree(JS_TREE);
  const { manager, source } = makeManager({ refs: [['src/util.js', 0]] }, { hostDir });
  manager.orch.lspIdleTimeoutMs = () => 40;

  const res: any = await manager.query(source, QUERY);
  assert.equal(res.status, 'ok', res.reason);
  assert.ok(manager.sessions.get(source.key)?.size, 'the server is up right after a peek');

  await new Promise<any>((r) => setTimeout(r, 300));
  assert.equal(manager.sessions.has(source.key), false, 'and gone once nothing asks it anything');
  assert.equal(manager.idleTimers.has(source.key), false);
});
