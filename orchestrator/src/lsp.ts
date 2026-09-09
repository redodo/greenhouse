// Language-server–backed "find usages" for the review view
// (design/lsp-review-spike.md). A per-task LspManager spawns a language server
// against the task's reviewed tree (Orchestrator#taskRepoDir: the live clone
// checked out at head_commit while in flight, or — once the task is
// adopted/merged and the clone is gone — a read-only checkout of adopted_sha
// materialized from the host repo on demand), so RIGHT-side diff line numbers
// map straight onto it either way. It speaks the small LSP slice we need over
// JSON-RPC, and returns definition / references / hover for a clicked
// identifier.
//
// Where the server runs (the spike's crux): production launches a dedicated,
// read-only-mounted LSP container per task and `podman exec`s the server into
// it, so indexing agent-authored code never runs on the host. Setting
// GREENHOUSE_LSP_HOST=1 spawns the server directly over the clone instead — safe
// only for trusted (base-side / dev) code, and what the tests use to exercise
// the real JSON-RPC client without podman.
//
// *Which* servers exist is up to the project, not to us: that container runs the
// project's own derived image — the base sandbox image plus whatever its
// committed `.greenhouse/Containerfile` installs (container-sandbox.md §3), the
// same image its agent works in — and the base image installs none at all, so
// every server a peek can use is one the repo asked for — and so is the
// *mapping* from a language to that server's launch command, declared in the
// repo's `.greenhouse/lsp.json` (source.servers, resolved by the Orchestrator).
// We ship neither half: a command we guessed would only be right by luck when
// the image it runs in is the project's, and the mapping has to be committed
// next to the Containerfile line that installs the binary anyway.
//
// Much of what follows is about being *patient and honest* rather than fast:
// waiting for a container to actually be exec-able, for a server to finish
// loading its project before its answer is trusted, retrying a couple of times
// when either dies, and reporting each of those phases to the UI. See
// design/lsp-reliability.md for the defects that motivated it, with
// measurements.

import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { spawnPodman, run, rm, ensureImage, isRunning } from './podman.ts';
import { readSettings } from './settings.ts';
import { errorMessage } from './errors.ts';

function extOf(filePath: string) {
  return (filePath.split('.').pop() || '').toLowerCase();
}

// The extensions a registry entry claims, normalized: '.zig', 'zig' and 'ZIG' all
// name the same thing. This is the *only* source of ext → language: we ship no
// table of our own, the same way we ship no servers and no commands, so a file
// whose extension no entry claims has no language server.
function entryExtensions(entry: LspServerSpec | null | undefined) {
  const raw = entry && Array.isArray(entry.extensions) ? entry.extensions : [];
  return raw.map((e: string) => String(e).replace(/^\./, '').toLowerCase()).filter(Boolean);
}

// The languageId for a file's textDocument/didOpen. It is an *override* of the
// server-registry key (LspManager#_langIdFor) for two extensions only — the JSX
// dialects; every other extension falls straight through to the key the project
// mapped it to. So this is not a second ext→language table (there is none any
// more): it's a protocol detail about how one file must be *announced* to a
// server the project already chose, not a guess about which server that is.
//
// Why override at all: tsserver picks its parser (ScriptKind) from the
// languageId, so a .tsx/.jsx file opened as plain 'typescript'/'javascript' has
// JSX *off* and misparses every `<Tag …>` as a comparison / type assertion —
// silently breaking definition/references/hover for any identifier sharing a line
// with a JSX element (the most common thing a reviewer clicks in a React file,
// and the bug this fixes). 'plaintext' backstops a hopped-into file with an
// extension we don't map.
const JSX_LANGID_OVERRIDES: Record<string, string> = { tsx: 'typescriptreact', jsx: 'javascriptreact' };

// The pieces of the LSP wire protocol this client reads. Everything is optional:
// which of them a server fills in is the server's business, and the readers below
// take whichever arrived.
// The protocol requires both fields of a Position and both ends of a Range; it
// is only whether a message carries a Range at all that varies.
type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
type Location = {
  uri?: string;
  targetUri?: string;
  range?: Range;
  targetSelectionRange?: Range;
  targetRange?: Range;
};
type Diagnostic = { severity?: number; message?: string; range?: Range };
type Hover = { contents?: unknown };

// One JSON-RPC frame, either direction.
type JsonRpcMessage = {
  jsonrpc?: string;
  id?: number;
  method?: string;
  params?: any;
  result?: unknown;
  error?: { message?: string };
};

function pathToUri(absPath: string) {
  // Minimal file:// URI. Encode each segment but keep the separators.
  const enc = absPath.split('/').map(encodeURIComponent).join('/');
  return 'file://' + (enc.startsWith('/') ? enc : '/' + enc);
}

function uriToPath(uri: string) {
  if (!uri.startsWith('file://')) return null;
  return decodeURIComponent(uri.slice('file://'.length));
}

// Pull the (uri, selection-range) out of an LSP Location | LocationLink. For a
// LocationLink we want the *selection* range (the identifier), not targetRange
// (the whole declaration body), so re-querying definition lands on the symbol.
function locUriRange(loc: Location | null | undefined): { uri: string; range: Range } | null {
  const uri = loc?.uri || loc?.targetUri;
  const range = loc?.range || loc?.targetSelectionRange || loc?.targetRange;
  return uri && range ? { uri, range } : null;
}

// How much of a location's line the peek shows next to it.
const PREVIEW_CHARS = 200;

// A copy of `s` that shares storage with nothing — specifically not with the
// file text it was cut out of.
//
// V8 answers a substring of 13+ characters with a *sliced string*: a (parent,
// offset, length) view that keeps the whole parent alive. So the obvious way to
// take a preview — `readFileSync(f, 'utf8').split('\n')[i].trim().slice(0, 200)`
// — hands back 200 characters that pin the entire file in the heap, and
// `references` on a common identifier means thousands of those. That is what
// killed the orchestrator server twice on 2026-07-27, holding 1916 separate 2 MB
// copies of one `electron.d.ts` in a 4.3 GB heap (design/heap-diagnostics.md §7).
// Round-tripping through a Buffer copies the characters into a string of their
// own, so the file text becomes collectable.
const detached = (s: string) => (s ? Buffer.from(s, 'utf8').toString('utf8') : s);

// Does a definition/references result carry at least one usable location? Lets
// us tell an empty result (a genuine "no definition") apart from an echo of the
// query position (the cold-server fallback that's worth retrying).
function hasLocations(result: unknown) {
  if (!result) return false;
  const arr = Array.isArray(result) ? result : [result];
  return arr.some((loc: Location) => locUriRange(loc as Location));
}

// Follow a definition chain across at most this many hops. A usage → import
// specifier → re-export → declaration chain is only a few links; the cap (plus
// the per-chain `seen` set) is just a backstop against a pathological cycle.
const MAX_DEF_HOPS = 10;

// When a hop lands on an import/re-export but re-querying can't yet get past it,
// retry: tsserver answers "go to definition" on an imported symbol with the
// *import specifier* as a fallback while it loads the containing project
// asynchronously, then resolves the very same query straight to the declaration
// once loading finishes (~1-2s on a cold server). Bounded so a genuinely
// unresolvable import (missing module, uninstalled dep) gives up quickly — and
// bounded again by the progress signal, see _keepRetryingDef.
const DEF_RESOLVE_RETRIES = 8;
const DEF_RESOLVE_RETRY_MS = 250;

// How long a dead-ended import waits for the server's own diagnostics to explain
// it (LspClient#errorOnLine). Only paid on a definition that already failed to
// resolve, and only until the first error on that line arrives.
const DIAG_WAIT_MS = 2_000;
const DIAG_POLL_MS = 100;

const delay = (ms: number) => new Promise<any>((r) => setTimeout(r, ms));

// ---- Patience budget -------------------------------------------------------
// Everything below is "wait, then retry a couple of times" rather than "fail on
// the first hiccup": a peek has to survive a cold `podman run`, an image
// rebuild, and a language server that takes seconds to load a project. Each
// individual wait is bounded, and the *whole* of one query() is bounded again by
// QUERY_DEADLINE_MS so a pathological server can't leave the sheet spinning
// forever — every retry loop re-checks it.
const QUERY_DEADLINE_MS = 90_000;

// One lookup's slice of that budget, passed down as an object rather than as a
// number so a wait that is *not the lookup being slow* can be taken off its
// clock: building the project's image takes minutes (_prepareImage), and the
// container start, the initialize handshake and the query itself that follow it
// each deserve the same patience they'd have had on a warm image. Every timeout
// downstream reads `.at`, so extending it once covers all of them at any depth.
class Deadline {
  declare at: number;

  constructor(ms: number) {
    this.at = Date.now() + ms;
  }

  get passed() {
    return Date.now() > this.at;
  }

  get left() {
    return this.at - Date.now();
  }

  extend(ms: number) {
    this.at += ms;
  }
}

// How long one definition/references/hover request may take: the rest of the
// lookup's own deadline, never less than a second. These used to run on
// request()'s fixed 15s default, which a server that queues requests while it
// indexes a big project exceeds on the first lookup of a session, and the
// timeout then either read as "no definition" or evicted a healthy,
// nearly-warm server just to start indexing over. The deadline is what bounds
// the whole lookup; a request that exceeds it fails with the query.
const requestTimeout = (deadline: Deadline) => Math.max(1000, deadline.left);

// A query that fails outright (server died mid-request, container vanished) is
// retried from scratch — fresh session, fresh container if needed. The UI shows
// "Lookup failed. Retrying…" with the error in between.
const QUERY_ATTEMPTS = 3;
const QUERY_RETRY_MS = 300;
// `podman run` can fail transiently (a stale name mid-removal, a storage lock);
// the container can also take a moment to actually be exec-able after run -d
// returns, so we poll it rather than assuming.
const CONTAINER_START_ATTEMPTS = 3;
const CONTAINER_READY_TIMEOUT_MS = 60_000;
const CONTAINER_PROBE_MS = 200;
// Spawning the server (a `podman exec`) and its initialize handshake. A cold
// image page-in plus a big project makes the first initialize slow, so the
// timeout is generous and we retry — dropping the container in between, since a
// dead container is the most common reason the exec fails.
const SERVER_START_ATTEMPTS = 3;
const SERVER_START_RETRY_MS = 400;
const INITIALIZE_TIMEOUT_MS = 60_000;
// …with one exception to all that patience: a server binary that simply isn't in
// the image. `podman exec`ing a command that doesn't exist exits 127 (a host-mode
// spawn ENOENTs), and no number of retries — or fresh containers — will install
// it. Detected on the error text, because a dead exec leaves nothing else behind.
// Reported as the configuration answer it is ("add it to .greenhouse/
// Containerfile") instead of three container launches and "language server
// unavailable".
// Deliberately narrow, so a server that merely *logs* an ENOENT on its way down
// isn't misread as absent: an exec that couldn't run the command at all (127/126,
// or the runtime saying so in words), or a host-mode spawn that never started.
function missingServerBinary(err: Error | null | undefined, server: LspServerSpec) {
  const msg = err?.message || '';
  const missing =
    /exited \(code 12[67]\)/.test(msg) ||
    /executable file not found|not found in \$PATH/i.test(msg) ||
    /failed to start:.*\bENOENT\b/i.test(msg);
  return missing ? server.command[0] : null;
}
// How much of a running image build's log the sheet is shown, and how often that
// tail is pushed to it. A build prints thousands of lines and the box it lands in
// is a scrollback of a dozen or so, so what's worth keeping is the tail; a build
// that prints fast (an `apt-get`, an `npm install`) sends one message per flush
// instead of one per line.
const IMAGE_LOG_TAIL_LINES = 400;
const IMAGE_LOG_FLUSH_MS = 300;
// How long a source's container may sit with nothing asking it anything before
// it's torn down (_touchIdle), when the Orchestrator isn't there to supply the
// human's own setting (config.lspIdleTimeoutSec, Configuration → LSP settings).
// Unlike a task's agent container, this one isn't frozen between uses — it just
// runs, holding a language server that has indexed the whole tree into memory,
// and nothing but closing the task/project it belongs to ever removed it.
const IDLE_TIMEOUT_MS = 30 * 60_000;
// references(): how hard to push past a still-indexing server. See
// _resolveReferences for what "still indexing" means and why a declaration-only
// answer is treated as suspect while the session is young.
const REF_ATTEMPTS = 6;
const REF_RETRY_MS = 300;
// How long after a server starts an answer is still treated as possibly
// pre-index — the window in which both retry loops fall back to blind patience
// for a server that reports no `$/progress` at all (see _keepRetryingDef,
// _resolveReferences).
const INDEX_WARMUP_MS = 20_000;

// How many locations a definition/references result carries — the signal both
// retry loops key off ("did the answer get better?").
function countLocations(result: unknown) {
  if (!result) return 0;
  const arr = Array.isArray(result) ? result : [result];
  return arr.filter((loc: Location) => locUriRange(loc as Location)).length;
}

// Directories never worth handing to a language server up front
// (_preopenProject): dependency trees and build output dwarf the source and are
// exactly what makes a naive "open everything" unusable.
const PREOPEN_IGNORE_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt',
  '.venv', 'venv', '__pycache__', 'vendor', 'target', '.cache', '.turbo',
]);
// Pre-opening is bounded on both axes: a repo with 50k source files would spend
// longer being read+parsed than any reviewer will wait. Past the cap the peek
// still works, it just sees the subset we opened.
const PREOPEN_MAX_FILES = 600;
const PREOPEN_MAX_BYTES = 8 * 1024 * 1024;
// Some servers only know about the files they have been *told* about — ask one
// for the references of a symbol and you get the ones in the file you opened,
// because that's the only file it has. The fix is to open the rest of the tree at
// it up front (_preopenProject below). Whether a server needs that is a property
// of that server, so it's declared with it — `preopenFiles` on the registry entry
// (`.greenhouse/lsp.json`), not a ts/js special case in here:
//   "preopenFiles": { "extensions": [".ts", ".js"], "skipIfProjectFile": ["tsconfig.json"] }
// `extensions` defaults to the entry's own; `skipIfProjectFile` names the files
// whose presence means the server can find the project by itself after all. No
// `preopenFiles`, no pre-opening — right for every server that walks the
// workspace on its own.
// A registry entry's `preopenFiles`, normalized: which extensions to pre-open,
// and the project files whose presence means the server indexes for itself.
type PreopenRule = { exts: string[]; projectFiles: string[] };

function preopenRule(server: LspServerSpec | null | undefined): PreopenRule | null {
  const rule = server?.preopenFiles;
  if (!rule || typeof rule !== 'object') return null;
  const exts = (Array.isArray(rule.extensions) && rule.extensions.length
    ? rule.extensions
    : server.extensions || []
  ).map((e: string) => (e.startsWith('.') ? e : `.${e}`).toLowerCase());
  if (!exts.length) return null;
  const projectFiles = Array.isArray(rule.skipIfProjectFile)
    ? rule.skipIfProjectFile.filter((n: unknown): n is string => typeof n === 'string' && !!n)
    : [];
  return { exts, projectFiles };
}

// Does this source line begin an import/re-export binding (as opposed to a real
// declaration)? Used to decide whether a definition hop is worth chasing
// further. Best-effort and per-language; a false negative just stops the trace
// early (no worse than not tracing), a false positive wastes a couple of hops.
//
// Keyed by the file's extension: what an `import` line looks like is a fact about
// the file, while the registry key it resolves to is a name the project picked.
// Unlike pre-opening, this needs nothing from the project — a wrong guess costs at
// most a couple of wasted definition hops, never a wrong answer.
const IMPORT_LINE: [string[], (text: string) => boolean][] = [
  // `import ...`, or a re-export `export { x } from '...'` / `export * from '...'`.
  [['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    (t) => /^import\b/.test(t) || (/^export\b/.test(t) && /\bfrom\b/.test(t))],
  [['.py', '.pyi'], (t) => /^(import|from)\b/.test(t)],
  [['.rs'], (t) => /^(pub\s+)?use\b/.test(t)],
  [['.go'], (t) => /^import\b/.test(t)],
];
function isImportLine(filePath: string, text: string) {
  if (!text) return false;
  const ext = `.${extOf(filePath)}`;
  const rule = IMPORT_LINE.find(([exts]) => exts.includes(ext));
  return rule ? rule[1](text.trim()) : false;
}

// Pull plain text out of an LSP Hover result (MarkupContent | MarkedString |
// MarkedString[]). We only want the type/signature line for the peek header.
function hoverText(hover: Hover | null | undefined) {
  if (!hover || !hover.contents) return null;
  const c = hover.contents;
  const one = (v: unknown): string =>
    typeof v === 'string' ? v : (v as { value?: unknown })?.value as string ?? '';
  const raw = Array.isArray(c) ? c.map(one).join('\n') : one(c);
  return raw.trim() || null;
}

// One language server process speaking LSP JSON-RPC (Content-Length framing)
// over a child's stdio. Not a full client — just request/notify + response
// routing, which is all the review peek needs.
// One in-flight JSON-RPC request: the promise's two ends plus the timer that
// gives up on it.
type Pending = {
  resolve: (value: any) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
};

class LspClient {
  declare proc: ChildProcess;
  declare nextId: number;
  declare pending: Map<number, Pending>;
  declare buf: Buffer;
  declare dead: boolean;
  declare progressTokens: Set<string>;
  declare progressOpen: number;
  declare progressCycles: number;
  declare diagnostics: Map<string, unknown[]>;
  declare startedAt: number;
  declare stderr: string;

  // onExit: called once when the server process dies (exit or spawn failure),
  // so the manager can drop the now-dead session instead of caching it.
  constructor(proc: ChildProcess, { onExit }: { onExit?: () => void } = {}) {
    this.proc = proc;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = Buffer.alloc(0);
    this.dead = false;
    // Work-done progress bookkeeping. Servers announce long jobs — above all
    // "Initializing JS/TS language features…", i.e. tsserver loading a project —
    // as a `$/progress` begin…end pair against a token the server first asks us
    // to create. That pair is the only honest signal we get for "the index isn't
    // ready yet", and answering a `references` query in the middle of one is
    // exactly how you get back just the declaration (measured: 1 location during
    // the load, 19 after it). `open` is how many cycles are running now;
    // `cycles` only ever increases, so a caller can tell "a cycle started while
    // my request was in flight" apart from "none ever ran".
    this.progressTokens = new Set();
    this.progressOpen = 0;
    this.progressCycles = 0;
    // uri -> the diagnostics the server last published for it. The server's own
    // account of what's wrong with a file, which is how a peek answers "why did
    // this import not resolve?" without reimplementing any part of module
    // resolution: tsserver says `Cannot find module 'react' or its corresponding
    // type declarations.` on the import line, pyright says its equivalent, and
    // neither needs us to know what a `node_modules` is.
    this.diagnostics = new Map();
    this.startedAt = Date.now();
    // Keep the tail of the server's stderr for diagnostics: a server that dies
    // during startup (missing binary, bad flag, crash) explains itself here, and
    // draining the pipe also stops a chatty server from stalling once the OS
    // buffer fills. Bounded so a long-running noisy server can't grow unbounded.
    this.stderr = '';
    proc.stdout!.on('data', (d: Buffer) => this._onData(d));
    // Writing to a server that has already exited emits an async EPIPE on stdin;
    // without this listener Node rethrows it as an unhandled 'error' and crashes
    // the orchestrator. Swallow it — the `exit` handler below is what actually
    // reports the failure and rejects pending requests.
    proc.stdin!.on('error', () => {});
    if (proc.stderr) {
      proc.stderr.on('data', (d) => {
        this.stderr = (this.stderr + d.toString('utf8')).slice(-4000);
      });
    }
    const die = (reason: string) => {
      if (this.dead) return;
      this.dead = true;
      const err = new Error(reason);
      for (const { reject } of this.pending.values()) reject(err);
      this.pending.clear();
      if (onExit) onExit();
    };
    // `error` fires when the process can't be spawned at all (e.g. ENOENT for a
    // missing server binary in host mode); without a listener Node rethrows it
    // and takes the whole orchestrator down.
    proc.on('error', (e) => die(`language server failed to start: ${e.message}`));
    proc.on('exit', (code, signal) => {
      const how = signal ? `signal ${signal}` : `code ${code}`;
      const tail = this.stderr.trim();
      die(`language server exited (${how})${tail ? `: ${tail.slice(-500)}` : ''}`);
    });
  }

  _onData(chunk: Buffer) {
    this.buf = Buffer.concat([this.buf, chunk]);
    // Parse as many complete `Content-Length: N\r\n\r\n<body>` frames as buffered.
    for (;;) {
      const headerEnd = this.buf.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const header = this.buf.slice(0, headerEnd).toString('ascii');
      const m = header.match(/Content-Length:\s*(\d+)/i);
      if (!m) {
        // Unrecoverable framing — drop what we have and wait for the next frame.
        this.buf = this.buf.slice(headerEnd + 4);
        continue;
      }
      const len = Number(m[1]);
      const start = headerEnd + 4;
      if (this.buf.length < start + len) return; // body not fully arrived yet
      const body = this.buf.slice(start, start + len).toString('utf8');
      this.buf = this.buf.slice(start + len);
      let msg;
      try {
        msg = JSON.parse(body);
      } catch {
        continue;
      }
      if (msg.method == null && msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message || 'lsp error')) : resolve(msg.result);
      } else if (msg.method && msg.id != null) {
        this._onServerRequest(msg);
      } else if (msg.method === '$/progress') {
        this._onProgress(msg.params);
      } else if (msg.method === 'textDocument/publishDiagnostics') {
        if (msg.params?.uri) this.diagnostics.set(msg.params.uri, msg.params.diagnostics || []);
      }
      // Any other server notification (logMessage, …) is still dropped — nothing
      // in the peek consumes them yet.
    }
  }

  // Answer a server→client request. These used to be ignored on the theory that
  // "the servers we use tolerate no reply", which is only true of some of them:
  // a server that blocks on `workspace/configuration` before analyzing, or that
  // never emits `$/progress` because we never created its token, silently
  // degrades into the flaky/partial behavior this whole file is trying to
  // avoid. None of these need a real answer — they need *an* answer:
  // `workspace/configuration` gets "defaults please" (one empty object per
  // requested item), everything else (registerCapability,
  // window/workDoneProgress/create, the various …/refresh) gets a plain ack.
  _onServerRequest(msg: JsonRpcMessage) {
    const result =
      msg.method === 'workspace/configuration'
        ? Array.from({ length: msg.params?.items?.length || 1 }, () => ({}))
        : null;
    try {
      this._send({ jsonrpc: '2.0', id: msg.id, result });
    } catch { /* server already gone — the exit handler reports it */ }
  }

  _onProgress(params: any) {
    const kind = params?.value?.kind;
    const token = JSON.stringify(params?.token ?? null);
    if (kind === 'begin') {
      if (this.progressTokens.has(token)) return;
      this.progressTokens.add(token);
      this.progressOpen++;
      this.progressCycles++;
    } else if (kind === 'end') {
      if (this.progressTokens.delete(token)) this.progressOpen--;
    }
  }

  // Block until no work-done progress cycle is running (or `deadline` passes /
  // the server dies). This is the "give the LSP enough time to index" primitive:
  // it waits exactly as long as the server says it needs, instead of guessing a
  // sleep.
  async awaitQuiet(deadlineAt: number) {
    while (!this.dead && this.progressOpen > 0 && Date.now() < deadlineAt) {
      await delay(50);
    }
  }

  // The message of the first error the server reports *on this line*, waiting up
  // to `deadline` for one to arrive — diagnostics are pushed asynchronously after
  // a file is opened (measured on this repo: ~700ms after didOpen, roughly when
  // the project finishes loading), so a lookup that gets there first has to give
  // them a moment. Null when the server says nothing is wrong with the line,
  // which is the honest answer for a server that publishes no diagnostics at all.
  async errorOnLine(uri: string, line: number, deadlineAt: number) {
    for (;;) {
      const hit = (this.diagnostics.get(uri) || []).find(
        (d): d is Diagnostic => (d as Diagnostic)?.severity === 1 && (d as Diagnostic).range?.start?.line === line,
      );
      if (hit && typeof hit.message === 'string') return hit.message.trim();
      if (this.dead || Date.now() >= deadlineAt) return null;
      await delay(DIAG_POLL_MS);
    }
  }

  _send(obj: Record<string, unknown>) {
    if (this.dead) throw new Error('language server is not running');
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    try {
      this.proc.stdin!.write(`Content-Length: ${body.length}\r\n\r\n`);
      this.proc.stdin!.write(body);
    } catch (e) {
      throw new Error(`language server write failed: ${(e as Error).message}`);
    }
  }

  notify(method: string, params?: unknown) {
    this._send({ jsonrpc: '2.0', method, params });
  }

  request(method: string, params?: unknown, timeoutMs = 15000) {
    const id = this.nextId++;
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`lsp ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        timer,
        resolve: (v: any) => { clearTimeout(timer); resolve(v); },
        reject: (e: Error) => { clearTimeout(timer); reject(e); },
      });
      try {
        this._send({ jsonrpc: '2.0', id, method, params });
      } catch (e) {
        // A dead server rejects this promise via the executor throw, but the
        // timer and the pending entry registered above must not outlive it, or
        // every request written to a dead server holds the entry (and an armed
        // timer) for the full timeout.
        clearTimeout(timer);
        this.pending.delete(id);
        throw e;
      }
    });
  }

  dispose() {
    try { this.proc.kill(); } catch { /* already gone */ }
  }
}

// A "source" is the tree a peek runs against, decoupled from what supplies it —
// a task's reviewed clone (review view) or a project's working tree / selected
// revision (Codebase tab). The Orchestrator builds it; LspManager only needs:
//   key           unique cache key (`task:<id>` / `cb:<projectId>:<rev>`)
//   hostDir       host-side path to mount read-only + read files from
//   containerName / cacheVol   podman names, derived host-side so teardown
//                              doesn't have to re-resolve hostDir
//   image         optional: the image to run the LSP container from, as an async
//                 thunk (resolving it reads git and may build the project's
//                 derived image). Defaults to config.image.
//   servers       optional: the project's own language→server entries, merged
//                 over the defaults and the user's global settings.
// This is what lets the exact same server/container/JSON-RPC machinery serve
// both surfaces — and what keeps every notion of tasks/projects/git out of this
// file: `image`/`servers` are the two places a project's own configuration
// enters, and both arrive pre-resolved on the source.
// What a peek answers with. Mirrored by the app in two places it cannot import
// from here — `LspQueryResult` in app/src/preload/index.ts and `LspResult` in
// app/src/renderer/src/env.d.ts — so this is the copy the other two follow.
export type LspLocation = { path: string; line: number; character: number; preview: string };
// What a peek asks for: a position in a file, which of the three lookups, and
// the renderer's handle on it (see query).
export type LspQueryParams = {
  file: string;
  line: number;
  character: number;
  kind: 'definition' | 'references' | 'hover';
  queryId?: string;
};

export type LspQueryResult =
  | {
      status: 'ok';
      kind: 'definition' | 'references' | 'hover';
      hover?: string | null;
      locations?: LspLocation[];
      note?: string;
    }
  // Conclusive, and distinct from a lookup that failed: this project configures
  // no language server for that file type.
  | { status: 'no-server'; ext: string }
  | { status: 'error'; reason: string };

// An error the retry loops must not spend their budget on, tagged rather than
// subclassed because what raises it is several unrelated failures that share
// one property: trying again cannot help. `missingBinary` names the command a
// project's lsp.json asked for and its image does not have.
type FatalError = Error & { fatal?: boolean; missingBinary?: string | boolean };

// The tree a peek runs against, resolved by the Orchestrator before it gets
// here: which container to run in, which image, where the tree is on the host,
// and the project's own language-server registry (its `.greenhouse/lsp.json`).
export type LspSource = {
  key: string;
  hostDir: string;
  containerName: string;
  cacheVol: string;
  // `podman run --label` arguments identifying this container as ours and saying
  // which project and request it is indexing (containers.ts's labelArgs). The
  // caller builds them, because what a source belongs to is the Orchestrator's
  // knowledge rather than this manager's.
  labels?: string[];
  // A string names the image; a thunk resolves (and may build) the project's
  // own. Absent means the base image, which is what a caller with no project
  // image to offer passes.
  image?: string | null | ((opts?: { onLog?: (line: string) => void }) => Promise<string>);
  servers: Record<string, LspServerSpec> | null;
};

// The names one source's container and cache volume are known by — the whole
// of what tearing one down needs, and all a caller holding a finished task has.
export type LspNames = Pick<LspSource, 'key' | 'containerName' | 'cacheVol'>;

// One language's entry in that registry.
export type LspServerSpec = {
  command: string[];
  extensions?: string[];
  preopenFiles?: { extensions?: string[]; skipIfProjectFile?: string[] };
};

// A live server for one language against one source, once its handshake is done.
type Session = {
  client: LspClient;
  opened: Set<string>;
  rootDir: string;
  preopened: boolean;
};

// The little the manager asks of the Orchestrator, so a test can stand in for it.
export type LspHost = {
  emit: (name: string, data: any) => void;
  getConfig?: () => { settings?: Record<string, any> };
  // The live setting, when there is an Orchestrator behind this rather than a
  // bare manager built by a test or a bench.
  lspIdleTimeoutMs?: () => number;
  // The image and build target the peek's agent-agnostic containers run on: the
  // default vendor's, since the peek needs a project's language servers rather
  // than any agent (Orchestrator#reviewImage). Absent behind a bare manager, in
  // which case the base config.image is used unchanged.
  reviewImage?: () => { image: string; target: 'base' | 'claude' | 'codex' };
};

export class LspManager {
  declare orch: LspHost;
  declare config: Record<string, any>;
  declare sessions: Map<string, Map<string, Promise<Session> & { settled?: boolean }>>;
  declare containers: Map<string, any>;
  declare containerOps: Map<string, Promise<any>>;
  // Remembered so a teardown can recover a source's names once the query that
  // created it is gone; those names are all a teardown reads.
  declare sources: Map<string, LspNames>;
  declare watchers: Map<string, Set<string>>;
  declare idleTimers: Map<string, NodeJS.Timeout>;
  declare phases: Map<string, { phase: string } & Record<string, any>>;
  declare imageLogs: Map<string, any>;
  declare imageLogTimers: Map<string, NodeJS.Timeout>;

  // orch: the Orchestrator, used for settings/config.
  constructor(orch: LspHost, cfg: Record<string, any>) {
    this.orch = orch;
    this.config = cfg;
    // source.key -> Map<langId, Promise<{ client, opened: Set<abs>, rootDir, seeded }>>
    // The promise resolves only once the server's `initialize` handshake has
    // completed, so awaiting it is enough — there is no separate ready signal.
    this.sessions = new Map();
    // source.key -> { name, image } of the container we believe is up for it,
    // recorded only once a launch has succeeded. The image is part of it because
    // a container is only reusable while it runs the image the source *now*
    // resolves to — a project that edits its `.greenhouse/Containerfile` (or
    // whose derived image finished building since) must get a new container, not
    // the old one silently missing the servers it just installed.
    this.containers = new Map();
    // source.key -> Promise of the in-flight container resolution. Each call
    // chains onto the previous one (_ensureContainer), which is what lets the
    // liveness/image re-check be async without two concurrent peeks racing into
    // two `podman run --name <same name>` — the second would die with "container
    // name is already in use". A single review peek fires definition and
    // references at once, so this is the common case, not an edge one.
    this.containerOps = new Map();
    // source.key -> source, so teardown (close/evict) can recover a session's
    // container/cache names without the caller re-resolving them.
    this.sources = new Map();
    // source.key -> Set<queryId> of peeks currently waiting on this source.
    // Progress ("Starting container…", "Looking up…", "Retrying…") is emitted to
    // every one of them, not just whichever query happened to trigger the work:
    // container/session startup is shared, so a peek that merely *joins* an
    // in-flight launch must still be told what it's waiting for.
    this.watchers = new Map();
    // source.key -> its pending idle teardown. See _touchIdle.
    this.idleTimers = new Map();
    // source.key -> the last phase reported for it, watched or not. A peek very
    // often lands *while* the hover prefetch is already starting the container
    // (the prefetch runs with no queryId, so nothing was emitted at the time);
    // replaying the recorded phase to a late joiner is what lets that peek say
    // "Starting container…" instead of an unexplained "Looking up…".
    this.phases = new Map();
    // source.key -> the tail of the image build it is waiting on, and the timer
    // that pushes that tail to the sheet. See _imageLog.
    this.imageLogs = new Map();
    this.imageLogTimers = new Map();
  }

  // Tell the UI what this source is doing right now. `phase` is a stable enum
  // the renderer maps to copy (see app/src/renderer/src/lsp-peek.tsx); `detail`
  // carries the error text for the retry phases, and the build log for 'image'.
  // Fire-and-forget: status is a nicety and must never break a lookup.
  _status(source: LspSource, phase: string, detail: Record<string, any> | null = null) {
    const status = { phase, ...(detail || {}) };
    this.phases.set(source.key, status);
    for (const queryId of this.watchers.get(source.key) || []) this._statusTo(queryId, status);
  }

  // …and the same, for a phase that belongs to one lookup rather than to the
  // source as a whole. Startup is shared (every peek waiting on this source is
  // waiting on the same container), but "looking up" is not: broadcasting it
  // would let the hover prefetch's own queries narrate over an open sheet.
  _statusTo(queryId: string, status: Record<string, any>) {
    if (!queryId) return;
    try {
      this.orch.emit('lsp:status', { queryId, ...status });
    } catch { /* no emitter (tests / headless) */ }
  }

  // The registry for one source, which is the project's own and nothing else:
  // `source.servers`, its committed `.greenhouse/lsp.json` as the Orchestrator
  // resolved it. There is no global layer and no built-in one, because a mapping
  // is only worth anything alongside the image that has the binary — and that
  // image is built from the project's own `.greenhouse/Containerfile`. Naming a
  // command anywhere else would be configuring half of a thing whose other half
  // has to be committed to the repo regardless.
  _registry(source: LspSource) {
    return source?.servers || {};
  }

  serverFor(langId: string, source: LspSource) {
    const entry = this._registry(source)[langId];
    return entry && Array.isArray(entry.command) && entry.command.length ? entry : null;
  }

  // ext → server-registry key for one source, built entirely from what the merged
  // registry's entries claim in `extensions` — a project maps its own languages
  // (`.greenhouse/lsp.json`), and an extension nobody claims has no language and
  // so no server. Later entries win, i.e. the project's mapping beats the global
  // settings' for the same extension.
  _extMap(source: LspSource) {
    const map: any = {};
    for (const [langId, entry] of Object.entries(this._registry(source))) {
      for (const ext of entryExtensions(entry)) map[ext] = langId;
    }
    return map;
  }

  _langIdFor(source: LspSource, filePath: string) {
    return this._extMap(source)[extOf(filePath)] || null;
  }

  // See JSX_LANGID_OVERRIDES: the didOpen languageId, which differs from the
  // server-registry key only for the JSX dialects.
  _lspLanguageIdFor(source: LspSource, filePath: string) {
    return JSX_LANGID_OVERRIDES[extOf(filePath)] || this._langIdFor(source, filePath) || 'plaintext';
  }

  // The image this source's LSP container runs, built if it isn't built yet: the
  // base sandbox image, then the project's own derived image on top of it. A
  // project installs the language servers it wants by committing them into
  // `.greenhouse/Containerfile` (container-sandbox.md §3) — the base image ships
  // none — so the peek runs that *derived* image, the same one its agent works in.
  //
  // The first build of it is a real `podman build` and takes minutes, and the peek
  // **waits it out**: the alternative would be answering about an image that has
  // no server in it, or telling the reviewer to come back later and try the same
  // click again. So the wait is made legible instead — narrated as the 'image'
  // phase, with the build's own log streaming to the sheet (_imageLog) — and the
  // time it takes comes off this lookup's deadline, since a container start and a
  // handshake that happen to follow a build deserve their usual patience.
  //
  // Serialized with every other launch for this source (_ensureContainer's chain),
  // so the two queries of one peek wait on one build, and the build itself is
  // shared with whatever else asked for the image (Orchestrator#projectImageFor).
  async _prepareImage(source: LspSource, deadline: Deadline) {
    const started = Date.now();
    this._resetImageLog(source);
    this._status(source, 'image');
    const onLog = (line: string) => this._imageLog(source, line);
    try {
      // Rebuild the sandbox image if its sources changed since it was last built,
      // the same guard the task-container path uses (Orchestrator#ensureContainer).
      // The LSP container `podman exec`s servers out of the image; if the image
      // predates the LSP-server layer in the Containerfile, that exec exits 127
      // ("typescript-language-server not found in $PATH"). A task created before
      // this feature landed keeps its old image — nothing on the review peek path
      // rebuilds it — so ensure it here before we depend on the servers being
      // present. Skipped when imageDir doesn't point at a real Containerfile
      // (packaged deployments that pre-build the image), matching the task path.
      // Must come before the project image: that one is built FROM this one, and
      // its cache key folds in this one's labels.
      // Pass the SAME Claude Code pin the task path passes (settings'
      // claudeCodeVersion, Orchestrator#claudeCodeVersion): it goes into the build
      // as CLAUDE_CODE_VERSION, so building from here without it would reinstall
      // the CLI as an unpinned `latest` — a review peek quietly undoing the version
      // the task containers are pinned to. Read, never resolved: filling in a
      // missing pin means a network fetch, which belongs on the task/update paths,
      // not on a peek.
      const review = this.orch.reviewImage?.() ?? { image: this.config.image, target: 'claude' as const };
      if (this.config.imageDir && fs.existsSync(path.join(this.config.imageDir, 'Containerfile'))) {
        await ensureImage(review.image, this.config.imageDir, {
          target: review.target,
          claudeVersion: readSettings(this.config.settingsFile).claudeCodeVersion || '',
          codexVersion: readSettings(this.config.settingsFile).codexVersion || '',
          onLog,
        });
      }
      if (typeof source.image !== 'function') return source.image || review.image;
      return await source.image({ onLog });
    } catch (e) {
      // A build that fails needs a human (a broken `.greenhouse/Containerfile`),
      // and nothing about a second and third container launch would fix it — so
      // mark it fatal and let the peek report it rather than spending the retry
      // budget on the same failure twice more.
      const err: FatalError = new Error(`could not prepare this project's image: ${errorMessage(e)}`);
      err.fatal = true;
      throw err;
    } finally {
      deadline.extend(Date.now() - started);
      this._resetImageLog(source);
    }
  }

  // Push the build's log to whoever is watching this source, as the tail of the
  // output so far — a whole box each time, so a peek that opens mid-build renders
  // the same thing as one that watched it from the first line.
  //
  // The first line goes out at once, so the box appears as soon as the build has
  // anything to say; the flood that follows is coalesced into one message per
  // IMAGE_LOG_FLUSH_MS, since a build prints far more lines than a reviewer can
  // read (an `npm install` alone is thousands).
  _imageLog(source: LspSource, line: string) {
    const text = String(line).replace(/\s+$/, '');
    if (!text) return;
    let buf = this.imageLogs.get(source.key);
    if (!buf) {
      buf = { lines: [], count: 0 };
      this.imageLogs.set(source.key, buf);
    }
    buf.lines.push(text);
    buf.count++;
    if (buf.lines.length > IMAGE_LOG_TAIL_LINES) buf.lines.splice(0, buf.lines.length - IMAGE_LOG_TAIL_LINES);
    if (this.imageLogTimers.has(source.key)) return; // the pending flush carries this line
    this._flushImageLog(source);
    const sent = buf.count;
    const timer = setTimeout(() => {
      this.imageLogTimers.delete(source.key);
      if (this.imageLogs.get(source.key)?.count !== sent) this._flushImageLog(source);
    }, IMAGE_LOG_FLUSH_MS);
    timer.unref?.(); // narrating a build is never a reason to hold the process open
    this.imageLogTimers.set(source.key, timer);
  }

  _flushImageLog(source: LspSource) {
    const buf = this.imageLogs.get(source.key);
    if (buf?.lines.length) this._status(source, 'image', { log: buf.lines.join('\n') });
  }

  // Drop a build's log once it's over (either way), so the next phase's status
  // carries no log and the sheet's box goes away with the build it belonged to.
  _resetImageLog(source: LspNames) {
    const timer = this.imageLogTimers.get(source.key);
    if (timer) clearTimeout(timer);
    this.imageLogTimers.delete(source.key);
    this.imageLogs.delete(source.key);
  }

  // (Re)start a source's idle countdown, after which its server processes and
  // container are dropped — the peek's half of the container idle-stop
  // (orchestrator.ts's scheduleContainerIdleStop), and a separate clock on
  // purpose: a human can browse a request's code long after its agent container
  // has been reclaimed, so what keeps a peek container alive is being peeked at.
  // Armed when a query *finishes* (see query's finally for why not when it
  // starts), so the clock measures time since the last answer. The index cache
  // survives (see close's keepCache), so what a reclaimed container costs the
  // next peek is a container start, not a reindex.
  _touchIdle(source: LspSource) {
    const prev = this.idleTimers.get(source.key);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.idleTimers.delete(source.key);
      this.close(source, { keepCache: true }).catch(() => {});
    }, this._idleTimeoutMs());
    timer.unref?.(); // a teardown is never a reason to hold the process open
    this.idleTimers.set(source.key, timer);
  }

  // Through the Orchestrator, so the human's Configuration override applies to
  // the next query rather than to the next restart. Falls back to the config
  // default, then to our own, for the bare manager the tests/benches build.
  _idleTimeoutMs() {
    const live = this.orch?.lspIdleTimeoutMs?.() ?? 0;
    if (live > 0) return live;
    return (this.config.lspIdleTimeoutSec || 0) * 1000 || IDLE_TIMEOUT_MS;
  }

  // Forget the container we believe is up so the next launch recreates it. Called
  // when a server exec fails: a dead/missing container is by far the likeliest
  // cause.
  _dropContainer(source: LspSource) {
    this.containers.delete(source.key);
  }

  // `podman run -d` resolves as soon as the container is *created*, which is not
  // the same as being able to exec into it. Poll until an actual `exec … true`
  // succeeds so the first thing we run inside it isn't the language server
  // gambling on the container being up.
  async _awaitContainerReady(name: string, until: number) {
    let lastErr = '';
    while (Date.now() < until) {
      if (await isRunning(name).catch(() => false)) {
        const { code, err } = await run(['exec', name, 'true']);
        if (code === 0) return;
        lastErr = err;
      }
      await delay(CONTAINER_PROBE_MS);
    }
    throw new Error(`LSP container did not become ready${lastErr ? `: ${lastErr}` : ''}`);
  }

  // Dedicated read-only LSP container for a source (production path). Runs the
  // source's image (_prepareImage: the project's derived image where it has one,
  // so it carries whatever servers the project installed, else the base image);
  // mounts the source's tree read-only at /workspace/repo (source.hostDir: a
  // task's reviewed clone/materialized checkout, or a project's working tree /
  // materialized revision) and a persistent named volume for the server's
  // index/cache, keyed to the source so it survives review sessions and is
  // removed only when the source is (close, called from destroy/adopt/merge or a
  // revision switch).
  //
  // Calls are serialized per source rather than memoized: the reuse decision
  // depends on an async liveness + image check, and two concurrent peeks (a single
  // review peek fires definition and references at once) must never both get past
  // it into `podman run --name <same name>` — the first wins, the other crashes
  // with "container name ... is already in use". Chaining makes the second peek
  // wait for the first launch and then just re-verify it, one `podman inspect`.
  _ensureContainer(source: LspSource, deadline = new Deadline(QUERY_DEADLINE_MS)) {
    const prev = this.containerOps.get(source.key);
    const next = (prev ? prev.catch(() => {}) : Promise.resolve()).then(() =>
      this._resolveContainer(source, deadline),
    );
    this.containerOps.set(source.key, next);
    // A rejected op must not poison the chain (the next call `.catch`es it above)
    // nor surface as an unhandled rejection if nobody else awaits it.
    next.catch(() => {});
    return next;
  }

  async _resolveContainer(source: LspSource, deadline: Deadline) {
    const image = await this._prepareImage(source, deadline);
    // Reuse the container we already have only if it is *actually still there*,
    // and still running the image we just resolved. The reuse used to be
    // unconditional, which turned any container that died behind our back —
    // podman restarted, the host slept, someone pruned — into a permanent
    // failure: every later peek `podman exec`s a container that no longer exists,
    // the exec exits 1, and the cached name means the next attempt does exactly
    // the same thing forever ("lsp process exited (1)", on repeat). One `podman
    // inspect` per *session* launch (not per query — sessions are memoized too)
    // buys automatic recovery.
    const have = this.containers.get(source.key);
    if (have?.image === image && (await isRunning(have.name).catch(() => false))) return have.name;
    this.containers.delete(source.key);
    const name = source.containerName;
    const repoDir = source.hostDir;
    const cacheVol = source.cacheVol;
    // Override the image's ENTRYPOINT (sandbox/entrypoint.sh). That script is
    // for a *task* container: under `set -euo pipefail` it hard-requires
    // TASK_ID/BASE_BRANCH and clones the host repo into /workspace/repo — none
    // of which this container is given or needs (the clone is already
    // bind-mounted read-only above, the servers are baked into the image, and
    // the index cache is a separate volume). Left as the entrypoint, it aborts
    // on the missing env before its final `exec sleep infinity`, so the
    // detached container exits the instant it starts. `podman run -d` still
    // reports success (it only waits for the container to *start*), so the name
    // gets cached and the next `podman exec` then dies with "can only create
    // exec sessions on running containers: container state improper". Run
    // `sleep` directly so the container just idles, holding the mounts open for
    // the server execs.
    //
    // Starting a container is the one step here that routinely takes seconds
    // and can fail for reasons that clear up on their own (a name still being
    // reaped, a storage lock), so it gets its own patient retry loop rather
    // than surfacing the first `podman run` hiccup as "no language server".
    let lastErr = '';
    for (let attempt = 1; attempt <= CONTAINER_START_ATTEMPTS; attempt++) {
      this._status(source, attempt === 1 ? 'container' : 'container-retry', {
        attempt,
        error: lastErr || undefined,
      });
      // podman.ts's rm(), not a bare `podman rm`, so that a container left over
      // from a build this project has since superseded takes that image with it:
      // the build's own collection was refused while this container held it.
      await rm(name).catch(() => {});
      const { code, err } = await run([
        'run', '-d', '--name', name,
        ...(source.labels ?? []),
        // …and `--init`, for the same reason the agent's container gets one
        // (orchestrator.ts's ensureContainer): with `sleep` as PID 1 nothing
        // ever calls wait(), so every language server we exec in here — and
        // every child it spawns — becomes a permanent zombie when it exits,
        // and a peek container that outlives many servers accumulates them.
        '--init',
        '--entrypoint', 'sleep',
        '-v', `${repoDir}:/workspace/repo:ro`,
        '-v', `${cacheVol}:/workspace/.lsp-cache`,
        '-w', '/workspace/repo',
        image, 'infinity',
      ]);
      try {
        if (code !== 0) throw new Error(err || `podman run exited ${code}`);
        await this._awaitContainerReady(name, Math.min(deadline.at, Date.now() + CONTAINER_READY_TIMEOUT_MS));
        this.containers.set(source.key, { name, image });
        return name;
      } catch (e) {
        lastErr = errorMessage(e);
        if (attempt === CONTAINER_START_ATTEMPTS || deadline.passed) break;
      }
    }
    throw new Error(`could not start LSP container: ${lastErr}`);
  }

  // Launch the language server process for a source+language. Container by
  // default; host-side spawn over the tree when config.lspHost (dev/base).
  async _spawnServer(source: LspSource, server: LspServerSpec, deadline = new Deadline(QUERY_DEADLINE_MS)) {
    if (this.config.lspHost) {
      return spawn(server.command[0], server.command.slice(1), {
        cwd: source.hostDir,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    }
    const container = await this._ensureContainer(source, deadline);
    return spawnPodman(['exec', '-i', '-w', '/workspace/repo', container, ...server.command]);
  }

  // The dir the server sees as its root — the host path in host mode, the
  // in-container mount path otherwise. URIs the server returns are relative to
  // whichever this is.
  _rootDir(source: LspSource) {
    return this.config.lspHost ? source.hostDir : '/workspace/repo';
  }

  // Memoized like _ensureContainer, and for the same reason: the queries a
  // single peek fires share one langId, so without memoization each would spawn
  // its own server (the extras then orphaned, only the last kept in `byLang`).
  // The map holds the in-flight promise so they all await one server launch.
  // The launch itself is retried — a failed exec usually means a container that
  // vanished, which the next attempt recreates.
  _ensureSession(source: LspSource, langId: string, deadline = new Deadline(QUERY_DEADLINE_MS)) {
    let byLang = this.sessions.get(source.key);
    if (!byLang) { byLang = new Map(); this.sessions.set(source.key, byLang); }
    const existing = byLang.get(langId);
    if (existing) return existing;

    const server = this.serverFor(langId, source);
    if (!server) return Promise.reject(new Error(`no language server configured for ${langId}`));

    const promise: Promise<any> & { settled?: boolean } = (async () => {
      let lastErr: FatalError | null = null;
      for (let attempt = 1; attempt <= SERVER_START_ATTEMPTS; attempt++) {
        if (attempt > 1) this._status(source, 'server-retry', { attempt, error: lastErr?.message });
        let client = null;
        try {
          // _spawnServer reports the container phase itself when it has to start
          // one, so the UI narrates container-then-server in the order they
          // actually happen.
          const proc = await this._spawnServer(source, server, deadline);
          this._status(source, 'server', { attempt });
          // When the server dies, evict this session so the next query respawns a
          // fresh one instead of reusing a poisoned (dead-stdin) session forever.
          client = new LspClient(proc, {
            onExit: () => {
              const m = this.sessions.get(source.key);
              if (m && m.get(langId) === promise) m.delete(langId);
            },
          });
          const rootUri = pathToUri(this._rootDir(source));
          await client.request(
            'initialize',
            {
              // NOT process.pid. A server started with a processId watches that
              // pid and exits when it disappears — and in container mode the pid
              // it checks is looked up in the *container's* PID namespace, where
              // the orchestrator's host pid does not exist. tsserver's watchdog
              // then kills the server ~3s after every launch, with exit code 1:
              // measured, and the direct cause of the "lsp process exited (1)"
              // that made this feature feel like a coin flip. `null` is the
              // spec's "not started by another process"; the exec's stdin closing
              // when we go away is what actually reaps the server.
              processId: this.config.lspHost ? process.pid : null,
              rootUri,
              capabilities: {
                // Declaring workDoneProgress is what makes a server tell us when
                // it starts and finishes loading a project — the signal
                // _resolveReferences waits on instead of guessing (LspClient's
                // progress bookkeeping).
                window: { workDoneProgress: true },
                workspace: { configuration: true, workspaceFolders: true },
                textDocument: {
                  // Diagnostics are how the server explains an import it can't
                  // resolve (LspClient#errorOnLine) — the peek's answer when a
                  // definition dead-ends on one.
                  publishDiagnostics: {},
                  definition: { linkSupport: true },
                  references: {},
                  hover: { contentFormat: ['plaintext', 'markdown'] },
                },
              },
              workspaceFolders: [{ uri: rootUri, name: 'clone' }],
            },
            Math.max(1000, Math.min(INITIALIZE_TIMEOUT_MS, deadline.left)),
          );
          client.notify('initialized', {});
          return { client, opened: new Set(), rootDir: this._rootDir(source), preopened: false };
        } catch (e) {
          lastErr = e instanceof Error ? e : new Error(String(e));
          client?.dispose();
          // The one failure worth no patience at all: the server binary isn't in
          // the image. Retrying (and dropping a perfectly good container to do
          // it) can't install it — stop here and let query() report where it
          // should be installed instead.
          const missing = missingServerBinary(lastErr, server);
          if (missing) {
            lastErr.fatal = true;
            lastErr.missingBinary = missing;
          }
          // …and the same for anything already marked fatal on the way up (an
          // image that isn't built yet, a `.greenhouse/Containerfile` that won't
          // build): retrying costs another wait and answers the same.
          if (lastErr.fatal) break;
          // The overwhelmingly likely reason an exec+handshake failed is that the
          // container isn't there any more, so don't reuse it on the next try.
          this._dropContainer(source);
          if (attempt === SERVER_START_ATTEMPTS || deadline.passed) break;
          await delay(SERVER_START_RETRY_MS);
        }
      }
      throw lastErr || new Error('language server did not start');
    })();
    byLang.set(langId, promise);
    // Marked on the promise rather than tracked in a side map, so it can't drift
    // out of sync with eviction/exit/close: a query can then tell "the server is
    // up, this is just a lookup" from "a launch is still in flight, and here's
    // the phase it's in".
    promise.then(() => { promise.settled = true; }, () => {});
    // A failed launch must not poison the slot: drop the rejected promise so the
    // next query retries instead of re-awaiting the same rejection forever.
    promise.catch(() => {
      const m = this.sessions.get(source.key);
      if (m && m.get(langId) === promise) m.delete(langId);
    });
    return promise;
  }

  // textDocument/didOpen a file (from the clone) once per session so the server
  // has its content. Read host-side from the clone regardless of launcher. The
  // languageId is derived from the file's own extension (_lspLanguageIdFor), not
  // the session's server key, so a .tsx/.jsx file is opened with JSX enabled.
  _ensureOpen(source: LspSource, session: Session, relPath: string) {
    const abs = path.posix.join(session.rootDir, relPath);
    if (session.opened.has(abs)) return;
    const hostAbs = path.join(source.hostDir, relPath);
    const text = fs.readFileSync(hostAbs, 'utf8');
    session.client.notify('textDocument/didOpen', {
      textDocument: {
        uri: pathToUri(abs),
        languageId: this._lspLanguageIdFor(source, relPath),
        version: 1,
        text,
      },
    });
    session.opened.add(abs);
  }

  // Give the server the rest of the project, when it has no other way to find
  // it. This is the fix for "references in other files basically never show up".
  //
  // `textDocument/references` can only report hits in files the server has in
  // its program. Servers that discover a project themselves (pyright walks the
  // workspace, gopls reads go.mod, rust-analyzer reads Cargo.toml) need nothing
  // from us — and say so by declaring no `preopenFiles`. tsserver is the one that
  // does: with a tsconfig/jsconfig it loads that project and sees every file, but
  // a tree with *no* such file gets an "inferred project" containing only the
  // files the editor has opened — for us, the single file the reviewer clicked
  // in. Everything reachable by import gets pulled in, so definitions still work,
  // but references stop at that file's boundary. Measured on a plain-ESM tree: 1
  // location before, 6 after. (`orchestrator/` is exactly this shape — plain ESM,
  // no tsconfig anywhere, which is why this repo's own `.greenhouse/lsp.json`
  // asks for pre-opening.)
  //
  // So: only when the entry asked for it, only for the extensions it named, only
  // when none of its `skipIfProjectFile` covers the clicked file — then open the
  // tree's other source files once per session. Bounded by PREOPEN_MAX_FILES /
  // PREOPEN_MAX_BYTES so a huge repo degrades to "sees a subset" rather than
  // stalling the peek.
  _preopenProject(source: LspSource, session: Session, langId: string, relPath: string) {
    if (session.preopened) return;
    session.preopened = true; // one attempt per session either way
    const rule = preopenRule(this.serverFor(langId, source));
    if (!rule) return;
    if (!rule.exts.includes(path.extname(relPath).toLowerCase())) return;
    if (this._hasProjectFile(source, rule, relPath)) return;

    let files = 0;
    let bytes = 0;
    const walk = (dir: string) => {
      if (files >= PREOPEN_MAX_FILES || bytes >= PREOPEN_MAX_BYTES) return;
      let entries;
      try {
        entries = fs.readdirSync(path.join(source.hostDir, dir), { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (files >= PREOPEN_MAX_FILES || bytes >= PREOPEN_MAX_BYTES) return;
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) {
          // A subtree with its own tsconfig/jsconfig is a configured project the
          // server loads by itself — opening it would only make the inferred
          // project bigger and slower for no extra reference coverage.
          if (!PREOPEN_IGNORE_DIRS.has(e.name) && !this._hasProjectFileIn(source, rule, rel)) walk(rel);
          continue;
        }
        if (!e.isFile() || !rule.exts.includes(path.extname(e.name).toLowerCase())) continue;
        let size = 0;
        try {
          size = fs.statSync(path.join(source.hostDir, rel)).size;
        } catch {
          continue;
        }
        try {
          this._ensureOpen(source, session, rel);
        } catch {
          continue; // unreadable file — skip, the rest still counts
        }
        files++;
        bytes += size;
      }
    };
    walk('');
  }

  // Does one of the rule's project files (tsconfig.json/jsconfig.json, for
  // tsserver) sit at or above `relPath`, inside the tree? If so the server
  // already knows the whole project and pre-opening would be pure cost.
  _hasProjectFile(source: LspSource, rule: PreopenRule, relPath: string) {
    let dir = path.dirname(relPath);
    for (;;) {
      if (this._hasProjectFileIn(source, rule, dir)) return true;
      if (dir === '.') return false;
      dir = path.dirname(dir);
    }
  }

  // …and the single-directory form the tree walk uses.
  _hasProjectFileIn(source: LspSource, rule: PreopenRule, relDir: string) {
    const base = relDir === '.' ? source.hostDir : path.join(source.hostDir, relDir);
    return rule.projectFiles.some((name: string) => fs.existsSync(path.join(base, name)));
  }

  // "Go to definition" on an imported symbol resolves only to the nearest
  // binding — for imported code that's the `import { foo }` specifier or a
  // re-export line, not the declaration the reviewer actually wants. Follow the
  // chain: while a hop lands on an import/re-export, re-run definition *at* that
  // binding to move one link closer to the source, stopping when it reaches a
  // real declaration (a non-import line). Only hops within the clone (files we
  // can open and read); an external dep already resolved *into* the tree
  // (node_modules/@types/react/index.d.ts) is a declaration like any other and
  // is returned as-is.
  //
  // Returns `{ loc, why }`: `why` is the server's own complaint about the import
  // the chain dead-ended on (an error diagnostic on that line — see
  // LspClient#errorOnLine), set only when there is one. That's the one case where
  // the binding is worse than no answer at all: the peek would otherwise present
  // the import line the reviewer clicked as its own definition.
  async _followToSource(source: LspSource, session: Session, loc: Location, deadline: Deadline) {
    let current = loc;
    const seen = new Set();
    for (let hop = 0; hop < MAX_DEF_HOPS; hop++) {
      const ur = locUriRange(current);
      if (!ur) return { loc: current };
      const key = `${ur.uri}#${ur.range.start.line}:${ur.range.start.character}`;
      if (seen.has(key)) return { loc: current }; // cycle guard
      seen.add(key);

      const abs = uriToPath(ur.uri);
      if (!abs || !abs.startsWith(session.rootDir + '/')) return { loc: current }; // outside clone
      const rel = abs.slice(session.rootDir.length + 1);

      // A real declaration is the answer — only an import/re-export binding is
      // worth chasing past. This also lets a self-referential definition result
      // (declaration whose definition is itself) terminate the loop.
      const lineText = this._lineAt(source, rel, ur.range.start.line);
      if (!isImportLine(rel, lineText)) return { loc: current };

      try {
        this._ensureOpen(source, session, rel);
      } catch {
        return { loc: current }; // unreadable → can't hop, keep what we have
      }
      const forward = await this._resolveForward(session, ur, deadline);
      if (!forward) {
        // An import we couldn't resolve past. Keep the binding, unless the server
        // has already said why it didn't resolve — asking it is the whole of our
        // "why": resolving a module specifier is its job, not ours.
        const why = await session.client.errorOnLine(
          ur.uri,
          ur.range.start.line,
          Math.min(deadline?.at ?? Infinity, Date.now() + DIAG_WAIT_MS),
        );
        return { loc: current, why };
      }
      current = forward;
    }
    return { loc: current };
  }


  // The initial go-to-definition query hits the same cold-server race as an
  // import hop (see DEF_RESOLVE_RETRIES): while tsserver loads the containing
  // project it echoes the *clicked position itself* as a fallback, then resolves
  // the very same query to the real declaration once loading finishes. Without
  // this, a definition lookup on a usage whose project isn't warm yet returns
  // the clicked line as its own "definition" — the exact same line the reviewer
  // clicked. Retry while the result doesn't move forward; return as soon as it
  // does.
  //
  // An *empty* answer is the other shape that race takes, and it needs the same
  // patience — which it didn't get until bash-language-server was configured
  // here. That server indexes the tree in the background, unannounced, and while
  // it does it answers every definition — even one whose declaration is in the
  // clicked file — with an empty result rather than an echo. Measured on this
  // repo: the first peek of a session on `ok` in demo.sh got 0 locations, and the
  // same query 1.5s later got its declaration. Reading empty as "genuine no
  // definition" therefore made the *first* peek on a .sh file answer "No
  // definition found" for a function defined 50 lines up.
  //
  // Only for a lookup a human is waiting on (`thorough`), for the reason
  // _resolveReferences gives for its own cold-answer net: the hover-resolvability
  // prefetch asks this same question for every identifier in a file, and most of
  // those positions genuinely have no definition, so spending the retry budget on
  // each would trade one slow peek for a slow whole file. The bound past that is
  // _keepRetryingDef's, which stops as soon as a progress-reporting server says
  // it's quiet — so, measured on this repo, a click with genuinely no definition
  // costs all 8 attempts (~1.9s) against bash-language-server, which reports no
  // progress at all, but 844ms against a tsserver still loading its project and
  // 3ms against a warm one.
  async _resolveInitialDefinition(
    session: Session,
    uri: string,
    position: Position,
    thorough: boolean,
    deadline: Deadline,
  ) {
    const from = { uri, range: { start: position, end: position } };
    let locs: unknown;
    for (let attempt = 0; attempt < DEF_RESOLVE_RETRIES; attempt++) {
      const before = this._progressMark(session.client);
      try {
        locs = await session.client.request(
          'textDocument/definition',
          { textDocument: { uri }, position },
          requestTimeout(deadline),
        );
      } catch (e) {
        // A failure after an answer keeps the answer (an echo is still more
        // useful than nothing). A failure with nothing gathered yet (the
        // server died or timed out on the very first request) is the lookup
        // failing, and must say so: swallowing it here answered "No definition
        // found" for a lookup that never ran, while the same failure on the
        // references path was retried with a fresh server. Throw so query()
        // gives this one that retry too.
        if (locs === undefined) throw e;
        return locs;
      }
      if (hasLocations(locs) ? this._pickForward(locs, from) : !thorough) return locs;
      if (deadline.passed || !this._keepRetryingDef(session.client, before)) return locs;
      if (attempt < DEF_RESOLVE_RETRIES - 1) await delay(DEF_RESOLVE_RETRY_MS);
    }
    return locs;
  }

  // The progress state to compare an answer against afterwards (see
  // _keepRetryingDef).
  _progressMark(client: LspClient) {
    return { cycles: client.progressCycles, busy: client.progressOpen > 0 };
  }

  // Is a definition answer that didn't move forward worth asking for again? Same
  // trust rule _resolveReferences uses, and for the same reason: an answer whose
  // request overlapped a work-done progress cycle predates a loaded project, so
  // the retry has something to gain. Once the server reports itself quiet, the
  // answer is as good as it will get and the remaining attempts only add latency
  // — measured on this repo with no `node_modules` installed (so `react` is
  // genuinely unresolvable): tsserver reports its whole project load as one
  // begin/end pair inside the *first* request, so the loop now stops after one
  // extra attempt (~130ms) instead of spending all 8 (~2s per unresolvable
  // binding, twice over: initial query and hop) to learn the same thing.
  //
  // A server that reports no `$/progress` at all keeps the old blind patience
  // during its warm-up window — for those we have nothing better to go on.
  // What the server was doing when the last attempt started, so "has anything
  // moved since?" is answerable.
  _keepRetryingDef(client: LspClient, before: { cycles: number; busy: boolean }) {
    if (before.busy || client.progressOpen > 0 || client.progressCycles !== before.cycles) return true;
    return client.progressCycles === 0 && Date.now() - client.startedAt < INDEX_WARMUP_MS;
  }

  // Re-query definition at an import/re-export binding until it yields a location
  // that moves *forward* (a different file/position). Retries absorb the async
  // project-load race (see DEF_RESOLVE_RETRIES): a cold tsserver first echoes the
  // import specifier, then resolves the same query to the declaration once the
  // project finishes loading. Returns null if it never gets past the binding.
  async _resolveForward(session: Session, ur: { uri: string; range: Range }, deadline: Deadline) {
    for (let attempt = 0; attempt < DEF_RESOLVE_RETRIES; attempt++) {
      const before = this._progressMark(session.client);
      let res;
      try {
        res = await session.client.request(
          'textDocument/definition',
          {
            textDocument: { uri: ur.uri },
            position: { line: ur.range.start.line, character: ur.range.start.character },
          },
          requestTimeout(deadline),
        );
      } catch {
        return null; // mid-chain failure: keep the binding we already have
      }
      const fwd = this._pickForward(res, ur);
      if (fwd) return fwd;
      if (deadline.passed || !this._keepRetryingDef(session.client, before)) return null;
      if (attempt < DEF_RESOLVE_RETRIES - 1) await delay(DEF_RESOLVE_RETRY_MS);
    }
    return null;
  }

  // `references`, but patient about a server that is still indexing.
  //
  // The definition path has retried around the cold-server race since it
  // shipped; references never did, and it is the request that suffers most from
  // it. Answered mid-project-load, tsserver returns whatever program exists so
  // far — in practice just the declaration — and the peek shows "References (1)"
  // pointing at the line you clicked. Measured on this repo's own tree: 1
  // location during the load, 19 the moment it finished.
  //
  // Two signals decide whether an answer is trustworthy:
  //   1. Did a work-done progress cycle (the server's own "loading project…")
  //      overlap the request? If so its answer predates a loaded index. This is
  //      exact, and free, for every server that reports progress.
  //   2. Is it declaration-only (≤1 location) from a session that only just
  //      started? Servers that report no progress at all get this cruder net —
  //      it costs a couple of extra round trips on a genuinely unreferenced
  //      symbol, and only within the session's first REF_WARMUP_MS. Reserved for
  //      lookups a human is waiting on (`thorough`): the hover-resolvability
  //      prefetch asks this same question for *every* identifier in a file and
  //      only needs a yes/no, so paying (2) hundreds of times over would slow
  //      the warm-up to a crawl for nothing.
  // Keep the best (largest) answer seen, so a retry can never lose ground.
  async _resolveReferences(session: Session, uri: string, position: Position, deadline: Deadline, thorough: boolean) {
    const client = session.client;
    const params = { textDocument: { uri }, position, context: { includeDeclaration: true } };
    let best = null;
    for (let attempt = 0; attempt < REF_ATTEMPTS; attempt++) {
      const cyclesBefore = client.progressCycles;
      const busyBefore = client.progressOpen > 0;
      const res = await client.request('textDocument/references', params, requestTimeout(deadline));
      if (countLocations(res) > countLocations(best)) best = res;
      const overlapped = busyBefore || client.progressOpen > 0 || client.progressCycles !== cyclesBefore;
      const coldAndThin =
        thorough && countLocations(best) <= 1 && Date.now() - client.startedAt < INDEX_WARMUP_MS;
      if (!overlapped && !coldAndThin) return best;
      if (attempt === REF_ATTEMPTS - 1 || deadline.passed) return best;
      await client.awaitQuiet(deadline.at); // wait out the load, however long it says it needs
      await delay(REF_RETRY_MS);
    }
    return best;
  }

  // From a definition result (Location | Location[] | LocationLink[]), pick a
  // location that moves *forward* from `from` (different file, or different
  // position in the same file). Returns null when every candidate is the
  // location we queried at — i.e. the binding didn't resolve any further.
  _pickForward(result: unknown, from: { uri: string; range: Range }) {
    if (!result) return null;
    const arr = Array.isArray(result) ? result : [result];
    for (const loc of arr) {
      const ur = locUriRange(loc);
      if (!ur) continue;
      const same =
        ur.uri === from.uri &&
        ur.range.start.line === from.range.start.line &&
        ur.range.start.character === from.range.start.character;
      if (!same) return loc;
    }
    return null;
  }

  // Read a single 0-based line from a file in the clone (host-side), or '' if
  // unreadable. Used to classify a definition hop as import vs declaration.
  // Detached (see `detached`) because the caller holds the line across the awaits
  // of the rest of its hop, and a view onto a whole .d.ts is a lot to hold.
  _lineAt(source: LspSource, rel: string, line: number) {
    try {
      const text = fs.readFileSync(path.join(source.hostDir, rel), 'utf8');
      return detached(text.split('\n')[line] || '');
    } catch {
      return '';
    }
  }

  // Trace every initial definition location to its source, then drop duplicates
  // that collapsed onto the same declaration. Returns `{ locs, why }` — a location
  // whose chain dead-ended on an import the server itself reports an error for is
  // dropped (it's the clicked import line, not a definition) and that error
  // returned as `why` instead.
  async _traceDefinitions(source: LspSource, session: Session, locs: unknown, deadline: Deadline) {
    if (!locs) return { locs, why: null };
    const arr = Array.isArray(locs) ? locs : [locs];
    const traced = [];
    const seen = new Set();
    let why = null;
    for (const loc of arr) {
      const { loc: final, why: complaint } = await this._followToSource(source, session, loc, deadline);
      if (complaint) {
        why = why || complaint;
        continue;
      }
      const ur = locUriRange(final);
      const key = ur ? `${ur.uri}#${ur.range.start.line}:${ur.range.start.character}` : String(traced.length);
      if (seen.has(key)) continue;
      seen.add(key);
      traced.push(final);
    }
    return { locs: traced, why };
  }

  // Normalize an LSP Location | Location[] | LocationLink[] into our shape,
  // repo-relative with a one-line preview read from the clone.
  _normalizeLocations(source: LspSource, session: Session, locs: unknown) {
    if (!locs) return [];
    const arr = Array.isArray(locs) ? locs : [locs];
    const out = [];
    const byFile = new Map(); // rel → [entry, 0-based line][], filled by _addPreviews
    for (const loc of arr) {
      const uri = loc.uri || loc.targetUri;
      const range = loc.range || loc.targetSelectionRange || loc.targetRange;
      if (!uri || !range) continue;
      const abs = uriToPath(uri);
      if (!abs) continue;
      const rel = abs.startsWith(session.rootDir + '/') ? abs.slice(session.rootDir.length + 1) : abs;
      const entry = {
        path: rel,
        line: range.start.line + 1, // 1-based for display
        character: range.start.character,
        preview: '',
      };
      out.push(entry);
      let hits = byFile.get(rel);
      if (!hits) byFile.set(rel, (hits = []));
      hits.push([entry, range.start.line]);
    }
    this._addPreviews(source, byFile);
    return out;
  }

  // Fill in the one-line previews for `byFile` (rel → [entry, 0-based line][]) in
  // place: one read per *file*, not one per location. `references` on a widely
  // used symbol names the same file hundreds of times, and the files it names are
  // often the biggest in the tree (`electron.d.ts`: 2 MB). Only one file's text is
  // live at a time here, and none of it outlives the loop — see `detached`.
  // repo-relative path -> the answers found in it, each paired with the line to
  // read a preview off.
  _addPreviews(source: LspSource, byFile: Map<string, [LspLocation, number][]>) {
    for (const [rel, hits] of byFile) {
      let lines: string[] | null;
      try {
        lines = fs.readFileSync(path.join(source.hostDir, rel), 'utf8').split('\n');
      } catch {
        continue; // file outside clone or unreadable → no preview
      }
      for (const [entry, line] of hits) {
        entry.preview = detached((lines?.[line] || '').trim().slice(0, PREVIEW_CHARS));
      }
    }
  }

  // The one method the IPC layer calls. `source` is the tree to run against
  // (built by the Orchestrator — a task's reviewed tree or a project's
  // working-tree/revision); `params`: { file (repo-relative), line,
  // character (0-based), kind: 'definition'|'references'|'hover', queryId }.
  //
  // `queryId` is the renderer's handle on this lookup: while it's registered,
  // every phase change on this source ("Starting container…", "Looking up…",
  // "Lookup failed. Retrying…") is emitted to it as an `lsp:status` event so the
  // sheet can open immediately and narrate the wait instead of showing one
  // undifferentiated spinner. Omit it (the hover-resolvability prefetch does)
  // and the lookup is silent.
  // Answers one of exactly three shapes, tagged by `status` (LspQueryResult
  // below), so a caller can't read a location off a failure or a reason off a
  // hit.
  async query(source: LspSource, params: LspQueryParams): Promise<LspQueryResult> {
    const { file, queryId } = params;
    // Both "we don't know this extension" and "we know it but have no server"
    // are the same thing: this project configures no language server for the
    // file. It carries only the extension, which is all the UI needs to say so
    // (app/src/renderer/src/lsp-peek.tsx owns that copy) — there is no error
    // here to report, nothing ran.
    const langId = this._langIdFor(source, file);
    if (!langId || !this.serverFor(langId, source)) {
      return { status: 'no-server', ext: `.${extOf(file)}` };
    }
    this.sources.set(source.key, source); // remembered so teardown can recover its names

    if (queryId) {
      let ids = this.watchers.get(source.key);
      if (!ids) { ids = new Set(); this.watchers.set(source.key, ids); }
      ids.add(queryId);
    }
    // Everything below is bounded by this one deadline, so no combination of
    // container/server/query retries can leave the sheet spinning indefinitely.
    // The one wait it excludes is an image *build* (_prepareImage extends it by
    // however long that took), which is minutes of work the sheet narrates.
    const deadline = new Deadline(QUERY_DEADLINE_MS);
    // Say something before the first `await`. On a warm source the honest first
    // (and only) phase is "looking up" and the sheet shouldn't flash a startup
    // message it isn't waiting on; on a cold one — including when the hover
    // prefetch is already mid-launch — pick up wherever that launch has got to.
    const live = this.sessions.get(source.key)?.get(langId);
    if (live?.settled) this._statusTo(queryId ?? '', { phase: 'query' });
    else {
      const pending = (live || this.containerOps.has(source.key)) && this.phases.get(source.key);
      this._statusTo(queryId ?? '', pending || { phase: 'starting' });
    }
    // A server that won't start or dies mid-request is a degraded-but-expected
    // condition for a best-effort peek — not an orchestrator error. Report it as
    // unsupported (the peek UI shows `reason`) rather than rejecting the IPC
    // call, which Electron logs as an unhandled "orchestrator:cmd" handler error.
    // But try again first: a failure here is usually a container or a server
    // process that went away, and both are re-creatable.
    try {
      let lastErr: FatalError | null = null;
      for (let attempt = 1; attempt <= QUERY_ATTEMPTS; attempt++) {
        if (attempt > 1) {
          this._status(source, 'retry', { attempt, error: lastErr?.message });
          this._evictSession(source, langId);
          await delay(QUERY_RETRY_MS);
        }
        try {
          return await this._queryOnce(source, langId, params, deadline);
        } catch (e) {
          lastErr = e instanceof Error ? e : new Error(String(e));
          if (lastErr.fatal || deadline.passed) break;
        }
      }
      return { status: 'error', reason: this._failureReason(lastErr, langId) };
    } finally {
      const ids = this.watchers.get(source.key);
      if (queryId && ids) {
        ids.delete(queryId);
        if (!ids.size) this.watchers.delete(source.key);
      }
      // Only here, never on the way in: a lookup can legitimately take a minute
      // (a cold container, a big project), and a clock started at the question
      // would tear the container down underneath the answer. Nothing needs one
      // while a query is in flight — the query itself is what's using it, and
      // it's bounded by QUERY_DEADLINE_MS. Skipped if the source was closed
      // meanwhile (a revision switch), which would re-arm a timer for a peek
      // nobody has any more.
      if (this.sources.has(source.key)) this._touchIdle(source);
    }
  }

  // What the peek says when a lookup couldn't run. A server that is configured
  // but not *installed* is the one failure with an actionable answer, so it gets
  // one — the language servers a peek can use are the ones the project's image
  // carries (container-sandbox.md §3), and that's a line in a file the reviewer
  // can open. Everything else reports the underlying error as before.
  _failureReason(err: FatalError | null, langId: string) {
    if (!err?.missingBinary) return err?.message || 'language server unavailable';
    const where = this.config.lspHost
      ? 'is not on PATH'
      : "is not installed in this project's image — add it to .greenhouse/Containerfile";
    return `${err.missingBinary} ${where} (language "${langId}")`;
  }

  // One attempt at a lookup: session up, file (and, when needed, the project)
  // open, then the request itself. Throws so query() can retry it.
  async _queryOnce(
    source: LspSource,
    langId: string,
    { file, line, character, kind, queryId }: LspQueryParams,
    deadline: Deadline,
  ): Promise<LspQueryResult> {
    const session = await this._ensureSession(source, langId, deadline);
    try {
      this._ensureOpen(source, session, file);
    } catch (e) {
      // Nothing about a fresh server would make an unreadable file readable, so
      // don't spend the retry budget (and two container launches) finding out.
      const err: FatalError = new Error(`cannot read ${file}: ${errorMessage(e)}`);
      err.fatal = true;
      throw err;
    }
    if (!session.preopened) {
      this._status(source, 'indexing');
      this._preopenProject(source, session, langId, file);
    }
    const uri = pathToUri(path.posix.join(session.rootDir, file));
    const position = { line, character };
    this._statusTo(queryId ?? '', { phase: 'query' });

    if (kind === 'hover') {
      const hover = await session.client.request(
        'textDocument/hover',
        { textDocument: { uri }, position },
        requestTimeout(deadline),
      );
      return { status: 'ok', kind, hover: hoverText(hover) };
    }
    if (kind === 'definition') {
      // Resolve the initial query, absorbing the cold-server race where
      // tsserver echoes the clicked position while loading the project…
      const initial = await this._resolveInitialDefinition(session, uri, position, !!queryId, deadline);
      // …then, since a definition on an imported symbol lands on the
      // import/re-export rather than the declaration, trace the chain the rest
      // of the way to the source.
      const { locs, why } = await this._traceDefinitions(source, session, initial, deadline);
      const locations = this._normalizeLocations(source, session, locs);
      // With nothing to show, pass on the server's own complaint rather than
      // leaving the reviewer with a bare "No definition found" for a symbol that
      // plainly has a definition somewhere.
      const note = locations.length || !why ? undefined : `The language server can't resolve this import: ${why}`;
      return { status: 'ok', kind, locations, ...(note ? { note } : {}) };
    }
    const locs = await this._resolveReferences(session, uri, position, deadline, !!queryId);
    return { status: 'ok', kind, locations: this._normalizeLocations(source, session, locs) };
  }

  // Drop (and kill) a source's server for one language so the next query starts
  // a fresh one. The session may be a still-pending launch promise, so settle it
  // before disposing rather than leaking a process that arrives late.
  _evictSession(source: LspSource, langId: string) {
    const byLang = this.sessions.get(source.key);
    const entry = byLang?.get(langId);
    if (!entry) return;
    byLang!.delete(langId);
    Promise.resolve(entry).then((s) => s?.client?.dispose(), () => {});
  }

  // Tear down all of one source's LSP state: server processes, the container,
  // and its persistent cache volume. `source` need only carry key/containerName/
  // cacheVol (teardown never touches hostDir), so a caller that only has the
  // names — task destroy, without re-materializing the tree — can pass those.
  //
  // keepCache spares the server's index/cache volume, for the two teardowns that
  // aren't the end of the thing being browsed: the idle sweep (_touchIdle) and
  // app shutdown. Those reclaim memory, and the volume is disk — dropping it
  // would only mean the next peek re-indexes the same tree from scratch.
  async close(source: LspNames, { keepCache = false }: { keepCache?: boolean } = {}) {
    const idle = this.idleTimers.get(source.key);
    if (idle) clearTimeout(idle);
    this.idleTimers.delete(source.key);
    const byLang = this.sessions.get(source.key);
    if (byLang) {
      this.sessions.delete(source.key);
      // Entries are in-flight session promises; wait for each to settle so an
      // in-progress launch is disposed rather than leaked past teardown.
      for (const p of byLang.values()) {
        try { (await p).client.dispose(); } catch { /* launch failed → nothing to dispose */ }
      }
    }
    const inflight = this.containerOps.get(source.key);
    this.containerOps.delete(source.key);
    this.containers.delete(source.key);
    if (!this.config.lspHost) {
      if (inflight) await Promise.resolve(inflight).catch(() => {}); // let any in-progress `podman run` finish first
      // Removed by name, not gated on this manager having launched anything:
      // the names are deterministic (LspNames) precisely so a teardown can
      // reclaim what an *earlier* session created: a task destroyed after an
      // idle teardown or an app restart used to skip this branch (no in-memory
      // containerOps entry) and leak its container and cache volume for good.
      // Both removals are cheap no-ops when nothing exists under the name.
      await rm(source.containerName).catch(() => {});
      if (!keepCache) await run(['volume', 'rm', source.cacheVol]).catch(() => {});
    }
    this.sources.delete(source.key);
    this.phases.delete(source.key);
    this._resetImageLog(source);
  }

  // Tear down every session whose key starts with `prefix` except `keepKey` (the
  // one just queried). The shape both browsing surfaces want: they keep at most
  // one live server per project, so switching what you're looking at leaves the
  // previous one's server/container orphaned unless it's dropped here.
  async closeByPrefix(prefix: string, keepKey: string | null = null) {
    const stale = [...this.sources.values()].filter((s) => s.key.startsWith(prefix) && s.key !== keepKey);
    await Promise.all(stale.map((s) => this.close(s).catch(() => {})));
  }

  // The Codebase tab's sessions for one project: switching revision spins up a
  // distinct container, so the previous revision's is dropped when the new one is
  // queried. With no keepKey, closes all of them (project deletion). Task sessions
  // (key `task:*`) are untouched.
  async closeProjectCodebase(projectId: string, keepKey: string | null = null) {
    await this.closeByPrefix(`cb:${projectId}:`, keepKey);
  }

  // The same for a project's GitHub PR reviews (key `pr:<projectId>:<n>:<headOid>`):
  // a PR review is a sitting, not a long-lived entity like a task, so switching to
  // another PR evicts the one before it.
  async closeProjectPrs(projectId: string, keepKey: string | null = null) {
    await this.closeByPrefix(`pr:${projectId}:`, keepKey);
  }

  // Tear down every session (app shutdown). Every LSP container is a detached
  // `sleep infinity` with no process of ours inside it, so all of them outlive
  // the orchestrator otherwise — a task's peek container as much as the Codebase
  // tab's, which used to be the only kind dropped here on the grounds that task
  // sessions "are torn down with their tasks": true of Adopt/Merge/Delete, and
  // no help at all to a request still under review when the app quits.
  async closeAll(opts: any = {}) {
    await Promise.all([...this.sources.values()].map((s) => this.close(s, opts).catch(() => {})));
  }
}
