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
// ADOPTION_LSP_HOST=1 spawns the server directly over the clone instead — safe
// only for trusted (base-side / dev) code, and what the tests use to exercise
// the real JSON-RPC client without podman.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { spawnPodman, run, ensureImage } from './podman.js';

// File extension → server-registry key. Deliberately small: the languages we
// ship a default server for (config.lspServers). Unknown extension → no server →
// the UI shows "no language server for .x". This is a *server-selection* key,
// not the didOpen languageId (see lspLanguageIdForPath): one
// `typescript-language-server` serves .ts and .tsx alike, so both key to
// 'typescript' here.
const EXT_LANGID = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', pyi: 'python',
  go: 'go',
  rs: 'rust',
};

export function langIdForPath(filePath) {
  const ext = (filePath.split('.').pop() || '').toLowerCase();
  return EXT_LANGID[ext] || null;
}

// The languageId for a file's textDocument/didOpen. It is an *override* of
// langIdForPath (above, the server-registry key): only the extensions in the map
// below — the JSX dialects — get a different didOpen languageId; every other
// extension (.ts, .js, .py, .go, .rs, …) falls straight through to langIdForPath
// and keeps its existing languageId. So this is NOT a second full ext→lang table
// to keep in sync, and the server registry (config.lspServers) stays keyed by the
// family name from langIdForPath, never these dialects — which is why .ts and
// .tsx still share one server.
//
// Why override at all: tsserver picks its parser (ScriptKind) from the
// languageId, so a .tsx/.jsx file opened as plain 'typescript'/'javascript' has
// JSX *off* and misparses every `<Tag …>` as a comparison / type assertion —
// silently breaking definition/references/hover for any identifier sharing a line
// with a JSX element (the most common thing a reviewer clicks in a React file,
// and the bug this fixes). 'plaintext' backstops a hopped-into file with an
// extension we don't map.
const JSX_LANGID_OVERRIDES = { tsx: 'typescriptreact', jsx: 'javascriptreact' };

function lspLanguageIdForPath(filePath) {
  const ext = (filePath.split('.').pop() || '').toLowerCase();
  return JSX_LANGID_OVERRIDES[ext] || langIdForPath(filePath) || 'plaintext';
}

function pathToUri(absPath) {
  // Minimal file:// URI. Encode each segment but keep the separators.
  const enc = absPath.split('/').map(encodeURIComponent).join('/');
  return 'file://' + (enc.startsWith('/') ? enc : '/' + enc);
}

function uriToPath(uri) {
  if (!uri.startsWith('file://')) return null;
  return decodeURIComponent(uri.slice('file://'.length));
}

// Pull the (uri, selection-range) out of an LSP Location | LocationLink. For a
// LocationLink we want the *selection* range (the identifier), not targetRange
// (the whole declaration body), so re-querying definition lands on the symbol.
function locUriRange(loc) {
  const uri = loc.uri || loc.targetUri;
  const range = loc.range || loc.targetSelectionRange || loc.targetRange;
  return uri && range ? { uri, range } : null;
}

// Does a definition/references result carry at least one usable location? Lets
// us tell an empty result (a genuine "no definition") apart from an echo of the
// query position (the cold-server fallback that's worth retrying).
function hasLocations(result) {
  if (!result) return false;
  const arr = Array.isArray(result) ? result : [result];
  return arr.some((loc) => locUriRange(loc));
}

// Follow a definition chain across at most this many hops. A usage → import
// specifier → re-export → declaration chain is only a few links; the cap (plus
// the per-chain `seen` set) is just a backstop against a pathological cycle.
const MAX_DEF_HOPS = 10;

// When a hop lands on an import/re-export but re-querying can't yet get past it,
// retry: tsserver answers "go to definition" on an imported symbol with the
// *import specifier* as a fallback while it loads the containing project
// asynchronously, then resolves the very same query straight to the declaration
// once loading finishes (~1-2s on a cold server) — with no project-loaded
// notification we can key off. Bounded so a genuinely unresolvable import
// (missing module, external dep) gives up quickly.
const DEF_RESOLVE_RETRIES = 8;
const DEF_RESOLVE_RETRY_MS = 250;

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// Does this source line begin an import/re-export binding (as opposed to a real
// declaration)? Used to decide whether a definition hop is worth chasing
// further. Best-effort and per-language; a false negative just stops the trace
// early (no worse than not tracing), a false positive wastes a couple of hops.
function isImportLine(langId, text) {
  if (!text) return false;
  const t = text.trim();
  switch (langId) {
    case 'typescript':
    case 'javascript':
      // `import ...` or a re-export `export { x } from '...'` / `export * from '...'`.
      return /^import\b/.test(t) || (/^export\b/.test(t) && /\bfrom\b/.test(t));
    case 'python':
      return /^(import|from)\b/.test(t);
    case 'rust':
      return /^(pub\s+)?use\b/.test(t);
    case 'go':
      return /^import\b/.test(t);
    default:
      return false;
  }
}

// Pull plain text out of an LSP Hover result (MarkupContent | MarkedString |
// MarkedString[]). We only want the type/signature line for the peek header.
function hoverText(hover) {
  if (!hover || !hover.contents) return null;
  const c = hover.contents;
  const one = (v) => (typeof v === 'string' ? v : v && typeof v.value === 'string' ? v.value : '');
  const raw = Array.isArray(c) ? c.map(one).join('\n') : one(c);
  return raw.trim() || null;
}

// One language server process speaking LSP JSON-RPC (Content-Length framing)
// over a child's stdio. Not a full client — just request/notify + response
// routing, which is all the review peek needs.
class LspClient {
  // onExit: called once when the server process dies (exit or spawn failure),
  // so the manager can drop the now-dead session instead of caching it.
  constructor(proc, { onExit } = {}) {
    this.proc = proc;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = Buffer.alloc(0);
    this.dead = false;
    // Keep the tail of the server's stderr for diagnostics: a server that dies
    // during startup (missing binary, bad flag, crash) explains itself here, and
    // draining the pipe also stops a chatty server from stalling once the OS
    // buffer fills. Bounded so a long-running noisy server can't grow unbounded.
    this.stderr = '';
    proc.stdout.on('data', (d) => this._onData(d));
    // Writing to a server that has already exited emits an async EPIPE on stdin;
    // without this listener Node rethrows it as an unhandled 'error' and crashes
    // the orchestrator. Swallow it — the `exit` handler below is what actually
    // reports the failure and rejects pending requests.
    proc.stdin.on('error', () => {});
    if (proc.stderr) {
      proc.stderr.on('data', (d) => {
        this.stderr = (this.stderr + d.toString('utf8')).slice(-4000);
      });
    }
    const die = (reason) => {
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

  _onData(chunk) {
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
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message || 'lsp error')) : resolve(msg.result);
      }
      // Server-initiated requests (e.g. workspace/configuration) are ignored;
      // the servers we use tolerate no reply for the read-only slice we drive.
    }
  }

  _send(obj) {
    if (this.dead) throw new Error('language server is not running');
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    try {
      this.proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
      this.proc.stdin.write(body);
    } catch (e) {
      throw new Error(`language server write failed: ${e.message}`);
    }
  }

  notify(method, params) {
    this._send({ jsonrpc: '2.0', method, params });
  }

  request(method, params, timeoutMs = 15000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`lsp ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this._send({ jsonrpc: '2.0', id, method, params });
    });
  }

  dispose() {
    try { this.proc.kill(); } catch { /* already gone */ }
  }
}

export class LspManager {
  // orch: the Orchestrator, used for getTask/taskRepoDir and settings.
  constructor(orch, cfg) {
    this.orch = orch;
    this.config = cfg;
    // taskId -> Map<langId, Promise<{ client, initialized: Promise, opened: Set<abs> }>>
    this.sessions = new Map();
    // taskId -> Promise<container name> (production launcher), lazily created.
    // A promise (not the bare name) so concurrent peek queries share one launch.
    this.containers = new Map();
  }

  // Merged registry: baked-in defaults overlaid with the user's global
  // `lspServers` settings blob (shared across all projects — the config is just
  // a launch-command map, so sharing it crosses no isolation boundary).
  _registry() {
    let user = {};
    try {
      user = this.orch.getConfig().settings.lspServers || {};
    } catch { /* settings unreadable → defaults only */ }
    return { ...this.config.lspServers, ...user };
  }

  serverFor(langId) {
    const entry = this._registry()[langId];
    return entry && Array.isArray(entry.command) && entry.command.length ? entry : null;
  }

  // Dedicated read-only LSP container for a task (production path). Reuses the
  // agent image (has the toolchains); mounts the task's reviewed tree read-only
  // at /workspace/repo (taskRepoDir: the live clone, or the materialized
  // adopted_sha checkout once the task is finished) and a persistent named
  // volume for the server's index/cache, keyed to the task so it survives review
  // sessions and is removed only when the task is (closeTask, called from
  // destroy/adopt/merge).
  //
  // The map holds the in-flight creation *promise*, not just the finished name,
  // so concurrent callers share one `podman run`. A single review peek fires
  // three queries at once (hover/definition/references) and they'd otherwise all
  // race past a name-only check and each `podman run --name adoption-lsp-<id>` —
  // the first wins, the rest crash with "container name ... is already in use".
  _ensureContainer(task) {
    const existing = this.containers.get(task.id);
    if (existing) return existing;
    const name = `adoption-lsp-${task.id}`;
    const promise = (async () => {
      // Rebuild the sandbox image if its sources changed since it was last
      // built, the same guard the task-container path uses (Orchestrator#ensureContainer).
      // The LSP container reuses config.image and `podman exec`s the servers
      // baked into it; if the image predates the LSP-server layer in the
      // Containerfile, that exec exits 127 ("typescript-language-server not
      // found in $PATH"). A task created before this feature landed keeps its
      // old image — nothing on the review peek path rebuilds it — so ensure it
      // here before we depend on the servers being present. Skipped when
      // imageDir doesn't point at a real Containerfile (packaged deployments
      // that pre-build the image), matching the task path.
      if (this.config.imageDir && fs.existsSync(path.join(this.config.imageDir, 'Containerfile'))) {
        await ensureImage(this.config.image, this.config.imageDir);
      }
      const repoDir = this.orch.taskRepoDir(task);
      const cacheVol = `adoption-lsp-cache-${task.id}`;
      await run(['rm', '-f', name]).catch(() => {});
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
      const { code, err } = await run([
        'run', '-d', '--name', name,
        '--entrypoint', 'sleep',
        '-v', `${repoDir}:/workspace/repo:ro`,
        '-v', `${cacheVol}:/workspace/.lsp-cache`,
        '-w', '/workspace/repo',
        this.config.image, 'infinity',
      ]);
      if (code !== 0) throw new Error(`could not start LSP container: ${err}`);
      return name;
    })();
    this.containers.set(task.id, promise);
    // A failed launch must not poison the slot: drop the rejected promise so the
    // next query retries instead of re-awaiting the same rejection forever.
    promise.catch(() => {
      if (this.containers.get(task.id) === promise) this.containers.delete(task.id);
    });
    return promise;
  }

  // Launch the language server process for a task+language. Container by
  // default; host-side spawn over the clone when config.lspHost (dev/base).
  async _spawnServer(task, server) {
    if (this.config.lspHost) {
      return spawn(server.command[0], server.command.slice(1), {
        cwd: this.orch.taskRepoDir(task),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    }
    const container = await this._ensureContainer(task);
    return spawnPodman(['exec', '-i', '-w', '/workspace/repo', container, ...server.command]);
  }

  // The clone dir the server sees as its root — the host path in host mode, the
  // in-container mount path otherwise. URIs the server returns are relative to
  // whichever this is.
  _rootDir(task) {
    return this.config.lspHost ? this.orch.taskRepoDir(task) : '/workspace/repo';
  }

  // Memoized like _ensureContainer, and for the same reason: the three queries a
  // single peek fires share one langId, so without memoization each would spawn
  // its own server (two of them then orphaned, only the last kept in `byLang`).
  // The map holds the in-flight promise so all three await one server launch.
  _ensureSession(task, langId) {
    let byLang = this.sessions.get(task.id);
    if (!byLang) { byLang = new Map(); this.sessions.set(task.id, byLang); }
    const existing = byLang.get(langId);
    if (existing) return existing;

    const server = this.serverFor(langId);
    if (!server) return Promise.reject(new Error(`no language server configured for ${langId}`));

    const promise = (async () => {
      const proc = await this._spawnServer(task, server);
      const session = { client: null, initialized: null, opened: new Set(), rootDir: this._rootDir(task) };
      // When the server dies, evict this session so the next query respawns a
      // fresh one instead of reusing a poisoned (dead-stdin) session forever.
      const client = new LspClient(proc, {
        onExit: () => {
          const m = this.sessions.get(task.id);
          if (m && m.get(langId) === promise) m.delete(langId);
        },
      });
      const rootUri = pathToUri(this._rootDir(task));
      const initialized = client
        .request('initialize', {
          processId: process.pid,
          rootUri,
          capabilities: {
            textDocument: {
              definition: { linkSupport: true },
              references: {},
              hover: { contentFormat: ['plaintext', 'markdown'] },
            },
          },
          workspaceFolders: [{ uri: rootUri, name: 'clone' }],
        })
        .then(() => client.notify('initialized', {}));

      session.client = client;
      session.initialized = initialized;
      return session;
    })();
    byLang.set(langId, promise);
    // A failed launch must not poison the slot: drop the rejected promise so the
    // next query retries instead of re-awaiting the same rejection forever.
    promise.catch(() => {
      const m = this.sessions.get(task.id);
      if (m && m.get(langId) === promise) m.delete(langId);
    });
    return promise;
  }

  // textDocument/didOpen a file (from the clone) once per session so the server
  // has its content. Read host-side from the clone regardless of launcher. The
  // languageId is derived from the file's own extension (lspLanguageIdForPath),
  // not the session's server key, so a .tsx/.jsx file is opened with JSX enabled.
  _ensureOpen(task, session, relPath) {
    const abs = path.posix.join(session.rootDir, relPath);
    if (session.opened.has(abs)) return;
    const hostAbs = path.join(this.orch.taskRepoDir(task), relPath);
    const text = fs.readFileSync(hostAbs, 'utf8');
    session.client.notify('textDocument/didOpen', {
      textDocument: { uri: pathToUri(abs), languageId: lspLanguageIdForPath(relPath), version: 1, text },
    });
    session.opened.add(abs);
  }

  // "Go to definition" on an imported symbol resolves only to the nearest
  // binding — for imported code that's the `import { foo }` specifier or a
  // re-export line, not the declaration the reviewer actually wants. Follow the
  // chain: while a hop lands on an import/re-export, re-run definition *at* that
  // binding to move one link closer to the source, stopping when it reaches a
  // real declaration (a non-import line). Only hops within the clone (files we
  // can open and read); an external dep (node_modules, stdlib) is left as-is.
  async _followToSource(task, session, langId, loc) {
    let current = loc;
    const seen = new Set();
    for (let hop = 0; hop < MAX_DEF_HOPS; hop++) {
      const ur = locUriRange(current);
      if (!ur) return current;
      const key = `${ur.uri}#${ur.range.start.line}:${ur.range.start.character}`;
      if (seen.has(key)) return current; // cycle guard
      seen.add(key);

      const abs = uriToPath(ur.uri);
      if (!abs || !abs.startsWith(session.rootDir + '/')) return current; // outside clone
      const rel = abs.slice(session.rootDir.length + 1);

      // A real declaration is the answer — only an import/re-export binding is
      // worth chasing past. This also lets a self-referential definition result
      // (declaration whose definition is itself) terminate the loop.
      const lineText = this._lineAt(task, rel, ur.range.start.line);
      if (!isImportLine(langId, lineText)) return current;

      try {
        this._ensureOpen(task, session, rel);
      } catch {
        return current; // unreadable → can't hop, keep what we have
      }
      const forward = await this._resolveForward(session, ur);
      if (!forward) return current; // import we couldn't resolve past — keep the binding
      current = forward;
    }
    return current;
  }

  // The initial go-to-definition query hits the same cold-server race as an
  // import hop (see DEF_RESOLVE_RETRIES): while tsserver loads the containing
  // project it echoes the *clicked position itself* as a fallback, then resolves
  // the very same query to the real declaration once loading finishes. Without
  // this, a definition lookup on a usage whose project isn't warm yet returns
  // the clicked line as its own "definition" — the exact same line the reviewer
  // clicked. Retry while the result only echoes the query position; return as
  // soon as it moves forward, or immediately on an empty result (a genuine "no
  // definition", not the fallback — nothing to wait for).
  async _resolveInitialDefinition(session, uri, position) {
    const from = { uri, range: { start: position } };
    let locs;
    for (let attempt = 0; attempt < DEF_RESOLVE_RETRIES; attempt++) {
      try {
        locs = await session.client.request('textDocument/definition', {
          textDocument: { uri }, position,
        });
      } catch {
        return locs;
      }
      if (!hasLocations(locs) || this._pickForward(locs, from)) return locs;
      if (attempt < DEF_RESOLVE_RETRIES - 1) await delay(DEF_RESOLVE_RETRY_MS);
    }
    return locs;
  }

  // Re-query definition at an import/re-export binding until it yields a location
  // that moves *forward* (a different file/position). Retries absorb the async
  // project-load race (see DEF_RESOLVE_RETRIES): a cold tsserver first echoes the
  // import specifier, then resolves the same query to the declaration once the
  // project finishes loading. Returns null if it never gets past the binding.
  async _resolveForward(session, ur) {
    for (let attempt = 0; attempt < DEF_RESOLVE_RETRIES; attempt++) {
      let res;
      try {
        res = await session.client.request('textDocument/definition', {
          textDocument: { uri: ur.uri },
          position: { line: ur.range.start.line, character: ur.range.start.character },
        });
      } catch {
        return null;
      }
      const fwd = this._pickForward(res, ur);
      if (fwd) return fwd;
      if (attempt < DEF_RESOLVE_RETRIES - 1) await delay(DEF_RESOLVE_RETRY_MS);
    }
    return null;
  }

  // From a definition result (Location | Location[] | LocationLink[]), pick a
  // location that moves *forward* from `from` (different file, or different
  // position in the same file). Returns null when every candidate is the
  // location we queried at — i.e. the binding didn't resolve any further.
  _pickForward(result, from) {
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
  _lineAt(task, rel, line) {
    try {
      const text = fs.readFileSync(path.join(this.orch.taskRepoDir(task), rel), 'utf8');
      return text.split('\n')[line] || '';
    } catch {
      return '';
    }
  }

  // Trace every initial definition location to its source, then drop duplicates
  // that collapsed onto the same declaration.
  async _traceDefinitions(task, session, langId, locs) {
    if (!locs) return locs;
    const arr = Array.isArray(locs) ? locs : [locs];
    const traced = [];
    const seen = new Set();
    for (const loc of arr) {
      const final = await this._followToSource(task, session, langId, loc);
      const ur = locUriRange(final);
      const key = ur ? `${ur.uri}#${ur.range.start.line}:${ur.range.start.character}` : String(traced.length);
      if (seen.has(key)) continue;
      seen.add(key);
      traced.push(final);
    }
    return traced;
  }

  // Normalize an LSP Location | Location[] | LocationLink[] into our shape,
  // repo-relative with a one-line preview read from the clone.
  _normalizeLocations(task, session, locs) {
    if (!locs) return [];
    const arr = Array.isArray(locs) ? locs : [locs];
    const out = [];
    for (const loc of arr) {
      const uri = loc.uri || loc.targetUri;
      const range = loc.range || loc.targetSelectionRange || loc.targetRange;
      if (!uri || !range) continue;
      const abs = uriToPath(uri);
      if (!abs) continue;
      let rel = abs.startsWith(session.rootDir + '/') ? abs.slice(session.rootDir.length + 1) : abs;
      let preview = '';
      try {
        const lines = fs.readFileSync(path.join(this.orch.taskRepoDir(task), rel), 'utf8').split('\n');
        preview = (lines[range.start.line] || '').trim().slice(0, 200);
      } catch { /* file outside clone or unreadable → no preview */ }
      out.push({
        path: rel,
        line: range.start.line + 1, // 1-based for display
        character: range.start.character,
        preview,
      });
    }
    return out;
  }

  // The one method the IPC layer calls. `params`: { file (repo-relative),
  // line, character (0-based), kind: 'definition'|'references'|'hover' }.
  async query(taskId, { file, line, character, kind }) {
    const task = this.orch.getTask(taskId);
    if (!task) throw new Error('no such task');
    const langId = langIdForPath(file);
    if (!langId) return { supported: false, reason: `no language mapping for ${file}` };
    if (!this.serverFor(langId)) return { supported: false, reason: `no language server for ${langId}` };

    // A server that won't start or dies mid-request is a degraded-but-expected
    // condition for a best-effort review peek — not an orchestrator error. Report
    // it as unsupported (the peek UI shows `reason`) rather than rejecting the IPC
    // call, which Electron logs as an unhandled "orchestrator:cmd" handler error.
    try {
      const session = await this._ensureSession(task, langId);
      await session.initialized;
      this._ensureOpen(task, session, file);
      const uri = pathToUri(path.posix.join(session.rootDir, file));
      const position = { line, character };

      if (kind === 'hover') {
        const hover = await session.client.request('textDocument/hover', {
          textDocument: { uri }, position,
        });
        return { supported: true, kind, hover: hoverText(hover) };
      }
      let locs;
      if (kind === 'definition') {
        // Resolve the initial query, absorbing the cold-server race where
        // tsserver echoes the clicked position while loading the project…
        locs = await this._resolveInitialDefinition(session, uri, position);
        // …then, since a definition on an imported symbol lands on the
        // import/re-export rather than the declaration, trace the chain the rest
        // of the way to the source.
        locs = await this._traceDefinitions(task, session, langId, locs);
      } else {
        locs = await session.client.request('textDocument/references', {
          textDocument: { uri }, position, context: { includeDeclaration: true },
        });
      }
      return { supported: true, kind, locations: this._normalizeLocations(task, session, locs) };
    } catch (e) {
      return { supported: false, reason: e?.message || String(e) };
    }
  }

  // Tear down all of a task's LSP state: server processes, the container, and
  // its persistent cache volume. Called when the task itself goes away
  // (Adopt/Merge/delete), so the index never outlives the request.
  async closeTask(taskId) {
    const byLang = this.sessions.get(taskId);
    if (byLang) {
      this.sessions.delete(taskId);
      // Entries are in-flight session promises; wait for each to settle so an
      // in-progress launch is disposed rather than leaked past task teardown.
      for (const p of byLang.values()) {
        try { (await p).client.dispose(); } catch { /* launch failed → nothing to dispose */ }
      }
    }
    if (this.containers.has(taskId)) {
      const inflight = this.containers.get(taskId);
      this.containers.delete(taskId);
      await Promise.resolve(inflight).catch(() => {}); // let any in-progress `podman run` finish first
      await run(['rm', '-f', `adoption-lsp-${taskId}`]).catch(() => {});
      await run(['volume', 'rm', `adoption-lsp-cache-${taskId}`]).catch(() => {});
    }
  }
}
