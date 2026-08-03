# Heap diagnostics: making a heap-limit crash say who died

Status: **implemented**. Behavior described here is live in
`app/src/main/orchestrator-client.ts`, `orchestrator/bin/server.js`,
`orchestrator/src/mem-log.js` and `app/src/renderer/src/ServerCrashBanner.tsx`.

## 1. The problem

Every "JavaScript heap out of memory" report so far has been a paste of V8's
fatal-error dump:

```
FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory
----- Native stack trace -----
 1: 0xe46bbe node::OOMErrorHandler(char const*, v8::OOMDetails const&) [node]
 2: 0x1243740 v8::Utils::ReportOOMFailure(...) [node]
 …
```

That names **nothing**: not the process (every frame is `[node]`, and Greenhouse
runs several node processes — the app's main process, the orchestrator server,
`claude` inside each container), not the heap it died holding, not the code that
grew it. Four of these have been diagnosed by auditing readers and guessing,
rather than from evidence.

The fix is three artifacts, each answering a different question, arranged so that
the cheap ones are always on and the expensive one is a deliberate choice.

| Artifact | Answers | Cost | Default |
|---|---|---|---|
| stderr identity + memory ramp (`src/mem-log.js`) | which process, and how fast was it growing | one line/minute | on |
| fatal-error report (`--report-on-fatalerror`) | which process (its argv), which JS stack, which heap spaces, what rss | ~20 KB, written instantly | on |
| heap snapshot (`--heapsnapshot-near-heap-limit=1`) | what was **retaining** the memory | minutes of stall, several × the heap in rss | **off** — a setting |
| in-app crash banner (`ServerCrashBanner.tsx`) | that it died at all, and where the above landed | — | on |

Everything lands in `~/.greenhouse/diagnostics/` (or `~/.adoption/diagnostics/`,
following `resolveHomeDir`) — next to the DB and tasks the crash came from.

## 2. What the server says while it's alive

`bin/server.js` writes one line at startup naming itself, and
`src/mem-log.js` keeps the heap ramp in the same stream the fatal dump lands in:

A real ramp to death, from a server capped at `--max-old-space-size=64` with the
heartbeat turned down to 15 s so it fits here (`GREENHOUSE_MEM_LOG_MS=15000`):

```
[orchestrator-server] up pid=5698 node=v22.23.1 flags="--experimental-sqlite --report-on-fatalerror --report-directory=… --diagnostic-dir=… --max-old-space-size=64 --require /tmp/ramp5.js"
[orchestrator-server] mem start pid=5698 rss=55M heapUsed=6M heapTotal=8M external=2M limit=112M (7% of limit)
[orchestrator-server] mem pressure pid=5698 rss=90M heapUsed=29M heapTotal=63M external=5M limit=112M (56% of limit)
[orchestrator-server] mem pressure pid=5698 rss=108M heapUsed=39M heapTotal=73M external=13M limit=112M (65% of limit)
[orchestrator-server] mem pressure pid=5698 rss=125M heapUsed=57M heapTotal=78M external=10M limit=112M (70% of limit)

<--- Last few GCs --->
[5698:0x34fed000]    28525 ms: Mark-Compact 63.3 (70.1) -> 63.3 (70.1) MB …
FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory
Writing Node.js report to file: report.20260726.193004.5698.0.001.json
```

Two cadences, because a healthy week should be quiet but the last minute before a
crash is where resolution matters:

- `tick` — a heartbeat, `GREENHOUSE_MEM_LOG_MS` (default 60 s).
- `pressure` — an extra line each time the heap crosses a new 10%-of-limit band
  above 50%, checked every 5 s. Bands ratchet: one line per band, re-armed if the
  heap drops back below it.
- `exit` — one final line on SIGTERM/SIGINT, so an orderly shutdown after a ramp
  records where it had got to.

Two things about that percentage, both learned the hard way while building this:

- **`heap_size_limit` is an upper bound on the death point, not the death point.**
  The run above reports `limit=112M` for a 64 MiB cap and takes the fatal dump
  with `heapUsed` at 63 M — 56% of "the limit". A pressure signal based on
  `heapUsed` alone stayed *completely silent* through that crash, which is why the
  ratio is the *committed* heap (`heapTotal`, which V8 grows toward the cap) or
  `heapUsed`, whichever is higher, and why the floor is 50%.
- **Not all growth is in that ratio.** Node backs a string over ~1 MB with
  external memory, so a heap of megabyte strings pushes `rss` past 500 M and
  `external` past 400 M while `heapUsed` sits at 7 M. Such a process doesn't die
  of a *heap* limit at all — it grows until the OS objects. That's what `rss` and
  `external` are doing on every line.

## 3. What V8 writes on the way down

The app spawns the server with (`orchestrator-client.ts`):

```
node --experimental-sqlite \
     --report-on-fatalerror \
     --diagnostic-dir=~/.greenhouse/diagnostics \
     --report-directory=~/.greenhouse/diagnostics \
     [--heapsnapshot-near-heap-limit=1]      # only when the setting is on
     orchestrator/bin/server.js
```

**Both** directory flags, and that's not belt-and-braces: measured on Node 22.23,
`--diagnostic-dir` places the `.heapsnapshot` but **not** the fatal-error report,
which follows `--report-directory` and otherwise lands in the process's cwd
(`orchestrator/`, where nobody looks — and inside the repo, where it shows up as
untracked clutter).

The report is the workhorse. `report.<date>.<pid>.<seq>.json`, ~20 KB, written
before the native stack is even printed:

```json
"header": {
  "event": "Allocation failed - JavaScript heap out of memory",
  "trigger": "OOMError",
  "commandLine": ["node", "--experimental-sqlite", …, "bin/server.js"],
  …
},
"javascriptStack": { … }, "javascriptHeap": { "heapSpaces": { … } },
"resourceUsage": { "rss": … }, "libuv": [ … ], "environmentVariables": { … }
```

`commandLine` alone settles the question the four previous reports couldn't:
*which* node process died.

## 4. Why the heap snapshot is a setting, not a default

The snapshot is the only artifact that names the retainer, so the temptation is to
arm it always. `orchestrator/scripts/bench-heapsnapshot.js` drives a child to a
real OOM at a given `--max-old-space-size`, with and without the flag, and reports
the difference (`node scripts/bench-heapsnapshot.js`):

Node 22.23, 32 cpus, 62 GiB RAM (44 GiB free); heap filled with ~1 MiB strings of
printable text — the shape an undrained event queue, or a pile of diffs and task
rows, actually has. (Filling a heap with *distinct* large strings takes some care:
`'x'.repeat(1 << 20)` inside the allocation loop is loop-invariant and V8 shares
one copy across every iteration, so the heap ends up holding millions of tiny
wrappers instead — measured, 500 × 1 MiB of them grew `heapUsed` by 0.7 MiB. The
bench builds each string from random bytes.)

| heap ceiling | snapshot flag | died in | peak rss | died as | file on disk |
|---|---|---|---|---|---|
| 1 GiB | off | 7.0 s | 1.1 GiB | V8 heap OOM | — |
| 1 GiB | **on** | 107.7 s | 10.8 GiB | V8 heap OOM | 2586 MiB |
| 2 GiB | off | 18.3 s | 2.3 GiB | V8 heap OOM | — |
| 2 GiB | **on** | 388.8 s | 21.9 GiB | V8 heap OOM | 5411 MiB |
| 4 GiB *(the real ceiling)* | off | 31.4 s | 4.4 GiB | V8 heap OOM | — |
| 4 GiB *(the real ceiling)* | **on** | 204.2 s | **41.0 GiB** | **SIGKILL** — the kernel's OOM killer got there first | 2022 MiB, **truncated** |

Swapping the shape for tens of millions of small records changes nothing: 106.4 s
/ 10.8 GiB / 2593 MiB at 1 GiB, 377.3 s / 21.9 GiB / 5390 MiB at 2 GiB — within
noise of the string rows. (The 4 GiB *objects* run was dropped for time, since the
string rows at that size are the ones that describe a real crash.)

Reading it:

- The file is ~2.5× the heap it describes, and the peak **resident** memory to
  build one is ~10× it. That memory is native — outside the heap V8 has just
  capped, so capping the heap doesn't bound it.
- The stall is superlinear: ~1.8 min at 1 GiB, ~6.5 min at 2 GiB, and at 4 GiB it
  never finished at all.
- The orchestrator server runs with V8's *default* ceiling, which on a developer
  machine is ~4 GiB (`limit=4096M` in a real server's memory lines) — so the 4 GiB
  row is the only one that describes a real crash. There, the snapshot machinery
  reached 41.0 GiB resident and the kernel's OOM killer took the process out
  mid-write, leaving a 2 GiB fragment DevTools won't open (the bench flags that as
  `TRUNCATED`). That was on a **62 GiB** machine with 44 GiB free; a 16 GiB laptop
  doesn't get a better answer, it gets the same one sooner and with more swapping.
  Arming this by default would mean trading a crashed process for an unusable
  machine *and* still having no snapshot.
- Neither heap shape is cheaper, so there's no "safe" workload to leave it on for.

So: off by default, on when you're chasing a specific crash and can accept the
machine stalling — Configuration → Development → "Write a heap snapshot when the
heap runs out", which takes effect the next time the app starts (the app reads it
when it *spawns* the server). The crash banner says so itself when it reports an
OOM with no snapshot next to it.

Once you have one: Chrome DevTools → Memory → Load profile → sort by Retained
Size.

## 5. Making it visible in the app

`server-exit` already fired but nothing listened, so a dead server showed up as a
UI that had silently stopped answering — and its evidence went to whichever
terminal launched the app, which for a packaged launch is nowhere.

Now `OrchestratorClient` pipes the server's stderr (still forwarded verbatim to
our own, so a terminal dev run reads as before), keeps the last 60 lines, and on
exit reports the code/signal, whether the tail carries V8's OOM dump, and the
paths of the report and snapshot it left. Electron main pushes that to every
window as `server:exited` **and holds it**, because the windows most likely to
need it are the ones that missed the event: a popout opened after the crash, or a
window the human force-reloaded (Ctrl+R) *because* the app had gone unresponsive.
`ServerCrashBanner` therefore asks (`serverExitInfo()`) as well as listens.

The banner is deliberately terminal: nothing restarts the server, so it says
"Nothing can run until Greenhouse is restarted" and stays. In-flight requests are
rejected rather than left on promises that can never settle, and any command
issued afterwards fails with "orchestrator server is not running" instead of an
EPIPE.

![How a heap-limit crash becomes evidence](./heap-crash-visibility.svg)

## 6. Reproducing it

`app/scripts/screenshot-server-crash.sh` captures the banner from a **real**
crash of the real server: a `node` shim first on PATH recognises the orchestrator
server in its own argv and starts that one process with a small
`--max-old-space-size` and a `--require` preload that retains until V8 gives up.
The forcing is entirely outside the app; everything after it — the spawn flags,
the stderr tail, `server:exited`, the banner, the artifacts on disk — is
production code. It runs the app against a throwaway `HOME`, so flipping the
snapshot setting and leaving a heap snapshot behind doesn't touch your own
`~/.greenhouse` (which is why the paths in the captured banner are under `/tmp`).

```sh
cd app && bun run build
bash scripts/screenshot-server-crash.sh /tmp/crash.png              # the default: report only
SNAPSHOT=1 HEAP_MB=32 bash scripts/screenshot-server-crash.sh /tmp/crash-snap.png
```

## 7. What it caught: the first one diagnosed from evidence

Two deaths on 2026-07-27, 27 minutes apart, in exactly the workflow §4 describes:
the 10:42 report's `commandLine` carries no `--heapsnapshot-near-heap-limit`, the
11:09 one does — the setting was turned on in between, and the second crash left a
report **and** a usable snapshot.

**The report already narrows it to a shape.** `javascriptHeap` at 11:09:

| space | used |
|---|---|
| `large_object_space` | 4288.2 MB |
| `old_space` | 97.6 MB |
| everything else | < 3 MB |

`usedMemory` 4.39 GB against a `memoryLimit` of 4.50 GB, `rss` 4.58 GB, and
`externalMemory` just 5.2 MB. A heap that is 98% large-object space is holding a
few thousand *huge* objects rather than millions of small ones, and with
`external` flat they are on-heap strings or arrays, not buffers. (The 10:42 report
has the same profile: 4186.2 MB / 97.9 MB — one bug, twice.)

**The snapshot names them.** 195350 nodes and 750668 edges: a tiny object count
for 4.3 GB, and the reason this snapshot cost nothing like §4's same-ceiling row
(204 s, 41 GiB rss, a truncated 2 GB fragment). This one is 15 MB, parses clean,
and its last write landed 0.3 s before the fatal report. Snapshot cost tracks the
number of objects, not the bytes in them.

Of 4281.3 MB in strings, **4199.9 MB is file text held alive by previews** — one
`textDocument/references` answer of 7372 locations:

| rows | file | retained by their previews |
|---|---|---|
| 1916 | `app/node_modules/electron/electron.d.ts` (2.01 MB) | 3855.6 MB |
| 1837 | `typescript/lib/lib.dom.d.ts`, inside the LSP container | — (see below) |
| 700 | `@types/node/inspector.generated.d.ts` | 142.7 MB |
| 288 | `@types/node/fs.d.ts` | 80.4 MB |
| 381 | `@types/node/http2.d.ts` | 44.8 MB |
| … | 5 more `@types/node` files | 76.3 MB |

The `lib.dom.d.ts` rows are the give-away for *what* was clicked (a DOM type), and
they retain nothing: they live in the server's own container image, outside the
clone, so the host-side read fails and the preview stays empty. Every row from the
clone is retained the same way:

```
(GC roots) → Array (7372 elements)
           → Object { path, line, character, preview }
           → preview: sliced string
           → parent: "// Type definitions for Electron 33.4.11…"   ← 2.01 MB
```

![Why 200-character previews cost 4.3 GB](./lsp-preview-retention.svg)

**The cause.** That object is the review peek's location row, and the array is one
`textDocument/references` answer, in `LspManager#_normalizeLocations`
(`orchestrator/src/lsp.js`). It read the file **per location** and cut the preview
straight out of the text:

```js
const lines = fs.readFileSync(path.join(source.hostDir, rel), 'utf8').split('\n');
preview = (lines[range.start.line] || '').trim().slice(0, 200);
```

V8 answers a substring of 13 characters or more with a **sliced string** — a
`(parent, offset, length)` view — so each 200-character preview kept its whole
2 MB file alive, and re-reading per hit meant a *fresh* 2 MB parent per hit rather
than one shared copy. Find-usages on a widely used identifier in this repo answers
with thousands of hits in the same handful of `.d.ts` files, and the review UI
fires one such query **per identifier it renders** (`ensureResolvable`'s prefetch,
up to 1500 positions per file) while discarding everything but `locations.length`.
Opening one review was enough.

Worth knowing for the next one, measured on Node 22.23: of the obvious ways to
copy a short string out of a big one, `Buffer.from(s, 'utf8').toString('utf8')`,
`JSON.parse(JSON.stringify(s))`, `(' ' + s).slice(1)` and
`s.padStart(s.length + 1).slice(1)` all detach it — and `s.repeat(1)` does not
(V8 returns the same string), so it leaks silently.

**The fix** (`_normalizeLocations` + `_addPreviews`): group the answer's locations
by file, read each file once, and copy each preview through a Buffer so it owns its
characters. `orchestrator/scripts/bench-lsp-preview.js` measures one answer over a
2 MB file, `before` being the ten lines this replaced:

| locations | mode | wall | retained heap | peak rss | file reads |
|---|---|---|---|---|---|
| 100 | before | 202 ms | 180.2 MB | 253.5 MB | 100 |
| 100 | after | 4 ms | 0.0 MB | 69.6 MB | 5 |
| 400 | before | 842 ms | 720.8 MB | 796.3 MB | 400 |
| 400 | after | 5 ms | 0.0 MB | 69.5 MB | 5 |
| 2000 | before | 3930 ms | 3603.9 MB | 3694.5 MB | 2000 |
| 2000 | after | 8 ms | 0.1 MB | 70.6 MB | 5 |
| 7372 *(the crash's own answer size)* | before | — | **heap OOM** | — | — |
| 7372 | after | 15 ms | 0.2 MB | 79.3 MB | 5 |

Two `orchestrator/test/lsp.test.js` cases hold it: a 400-hit answer must read its
file once, and its previews must retain under 32 MB (they retained 644 MB before).

## 8. Not done here

- **Nothing restarts the server.** A supervised restart (re-spawn, replay the
  handshake, re-fetch what the renderer holds) is a bigger change than making the
  death visible, and wants its own design.
- **The heap ceiling is untouched.** Capping the server's `--max-old-space-size`
  would make it die sooner *and* make a snapshot affordable, but it changes when
  legitimate heavy work (a huge diff) fails, so it isn't a diagnostics decision.
- **The app's own main/renderer processes** get none of this; they're Electron's
  node, spawned by nobody we control.
