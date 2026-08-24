# LSP peek: why it was flaky, and what changed

**Status:** implemented. Companion to [`lsp-review-spike.md`](./lsp-review-spike.md)
(the engine's design and the container placement it argues for), which stays
correct — nothing here changes *where* a language server runs or what it is
allowed to touch. This doc records three concrete defects found by measurement,
the fix for each, and the before/after numbers, so the next person hitting a
flaky peek can tell "known and fixed" from "new".

Written in response to: *"It is hit or miss whether the process won't die […]
'lsp process exited (1)'"*, *"Rarely do references in other files actually show
up"*, and *"the LSP sheet shows the same thing four times"*.

All numbers below were taken against this repo's own tree, with a real
`typescript-language-server` in a real read-only-mounted container, driven
through the real `LspManager`.

---

## 1. The server killed itself every ~3 seconds

`initialize` was sent with `processId: process.pid`.

That field is a **watchdog**: a language server polls the pid and exits when it
disappears, so it can't outlive an editor that crashed. The pid we sent was the
*orchestrator's host pid*, and the server resolves it in the **container's** PID
namespace — where that number is almost never a live process. `tsserver` then
concludes its client is gone and exits, with code **1**.

Measured, same container and image, only `processId` differing:

| `processId` | outcome |
|---|---|
| `process.pid` (host pid) | `EXIT code=1` after ~3.1s, every launch |
| `null` | still alive after 12s (and indefinitely) |

That is the literal source of *"lsp process exited (1)"*, and of its
hit-or-miss feel: a peek that finished inside the ~3s window worked, one that
didn't, didn't. It also explains a subtler symptom — repeatedly querying the
same symbol returned the full reference set most of the time and the
declaration alone every ~3s, because the server had died and been respawned
cold in between:

```
before:  +2586ms refs=1   +3122ms refs=19  … +5712ms refs=1   … +8858ms refs=1   (the ~3s watchdog cycle)
after:   +3773ms refs=19  +4284ms refs=19  … stable, no respawns
```

**Fix:** send `processId: null` (the spec's "not started by another process")
whenever the server runs in a container. The exec's stdin closing when the
orchestrator goes away is what reaps it. Host-mode (`GREENHOUSE_LSP_HOST=1`) still
sends the real pid, where it means what it says.

## 2. A container that died stayed dead forever

`_ensureContainer` memoized the container name as a promise and never checked it
again. If the container went away behind our back — podman restarted, the host
slept, a prune — every subsequent peek `podman exec`'d a container that no
longer existed, which exits 1, forever:

```
#1 cold:     ok
#2 warm:     ok
--- container killed behind the manager's back ---
#3:  supported:false  "language server exited (code 137)"
#4:  supported:false  "language server exited (code 1): No such container"
#5:  supported:false  "language server exited (code 1): No such container"   ← and so on, permanently
```

**Fix:** three layers, all of them "be patient, then retry":

- the memoized container is verified with one `podman inspect` per *session*
  launch (not per query) and recreated if it's gone;
- `podman run -d` is followed by polling until an actual `podman exec … true`
  succeeds, because `run -d` returning is not the same as being exec-able;
- container start, server start+handshake, and the query itself each retry a
  couple of times, dropping the container in between when the exec is what
  failed. The whole of one `query()` is bounded by a single 90s deadline that
  every loop re-checks, so no combination of retries can hang the sheet.

After the same kill: `#3`, `#4`, `#5` all return the full result.

## 3. References were asked too early, and sometimes of the wrong project

Two independent causes, both producing the same symptom — "References (1)",
pointing at the line you clicked.

**(a) The question was asked before the index existed.** The definition path had
retried around a cold server since it shipped; `references` had no retry at all,
and it is the request that suffers most. Firing all queries at once (what the
sheet does) at a cold server:

```
cold, parallel:  defs=1  refs=1     ← only the declaration
warm, re-query:  refs=19            ← 29ms later
```

Servers announce this: with `window.workDoneProgress` declared, a
begin…end pair wraps "Initializing JS/TS language features…" — the project
load. Answering inside that window gets whatever program exists so far.

*Fix:* declare the capability, track the begin/end pairs in `LspClient`, and
retry `references` while either (i) a progress cycle overlapped the request —
exact, and free — or (ii) the answer is declaration-only from a session that
only just started, which catches servers that report no progress at all. Keep
the largest answer seen, so a retry can't lose ground.

**(b) The server was answering for a project of one file.** `tsserver` puts a
file that no `tsconfig.json`/`jsconfig.json` covers into an **inferred project**
containing only what the editor opened — for us, the single clicked file.
Imports still resolve (so definitions worked), but references stop at that
file's boundary. `orchestrator/` is exactly this shape: plain ESM, no tsconfig
anywhere.

```
click `spawnPodman` in orchestrator/src/podman.ts
  before: 1 location   (its own declaration)
  after:  5 locations  (podman.ts, lsp.ts ×2, orchestrator.ts ×2)
```

*Fix:* when the clicked file has no project file above it, `didOpen` the tree's
other source files once per session, bounded to 600 files / 8 MB and skipping
dependency and build directories — and skipping any subtree that has its own
`tsconfig`, since the server loads those itself. Only the ts/js family does
this; pyright, gopls and rust-analyzer discover the project on their own.

**(c) …and a third, found on the way: server→client requests went unanswered.**
`LspClient` dropped them, on the theory that our servers tolerate it. Pyright
does not — it waits on `workspace/configuration` before analysing the workspace:

```
python, click `frobnicate` in pkg/util.py
  before: 1 location    (permanently — warm re-queries didn't help)
  after:  3 locations   (pkg/util.py, pkg/main.py ×2)
```

*Fix:* answer them. `workspace/configuration` gets one empty object per
requested item ("defaults, please"); `client/registerCapability`,
`window/workDoneProgress/create` and the various `…/refresh` get a plain ack.
Answering `workDoneProgress/create` is also what makes (a)'s progress signal
arrive at all.

## 4. The sheet says what it's waiting for

Startup is now sometimes deliberately slower (we wait for the index instead of
answering wrong), so the sheet stops pretending it's instant. It opens
immediately and narrates: **Starting container… → Starting language server… →
Indexing project… → Looking up…**, plus **Lookup failed. Retrying… (error)** if
a retry is happening.

Mechanically: the renderer generates a `queryId` per sheet and passes it with
its queries; `LspManager` emits an `lsp:status` orchestrator event per phase to
every lookup currently waiting on that source. Two details worth knowing:

- Startup phases are **broadcast** to all waiters (they're all waiting on the
  same container), but "looking up" is sent only to the lookup it belongs to —
  otherwise the hover-resolvability prefetch, which runs constantly and carries
  no `queryId`, would narrate over an open sheet.
- The last phase per source is **recorded even when nobody is listening**, and
  replayed to a lookup that arrives mid-launch. A peek very often lands while
  the prefetch is already starting the container; without this it would say
  "Looking up…" while actually waiting on `podman run`.

## 5. Two sections, no repetition

The sheet used to show four blocks that, for the common case of clicking a
declaration, were the same line four times: a snippet of where you clicked, the
hover type, the definition, and references (which include the declaration).

It now shows **Definition** and **References**, with the definition filtered out
of the references and the exact spot you clicked marked — tinted *and* labelled
`clicked`, so it doesn't rely on colour alone — in whichever list it lands in.
Where you clicked is named in the header (`path/to/file.ts:56`) instead of
getting its own snippet. The hover type is gone: it repeated the definition, and
in an untyped tree it was an `any`-fest.

`kind: 'hover'` stays in the engine and on the IPC surface — it is a supported
request the sheet simply no longer asks for
([`lsp-features-spike.md`](./lsp-features-spike.md) Tier 2b wants it back on
hover rather than on click).

## 6. A definition asked too early, of a server that announces nothing

Found when `bash-language-server` was added to this repo's own
[`.greenhouse/lsp.json`](../.greenhouse/lsp.json). §3(a) taught `references` to
distrust a cold answer; `definition` had its own retry loop already, but only for
the shape **tsserver** produces while loading — an *echo* of the clicked
position. An empty answer was read as a settled "no definition, nothing to wait
for".

`bash-language-server` produces the other shape. It indexes the tree in the
background, unannounced (no `$/progress`, only a log line), and until that
finishes it answers every definition — including one whose declaration is in the
clicked file — with nothing at all:

```
click `ok` (a function declared 51 lines up) in orchestrator/sandbox/scripts/demo.sh
  first peek of the session: 0 locations   → "No definition found"
  same query 1.5s later:     1 location    orchestrator/sandbox/scripts/demo.sh:22
```

*Fix:* retry an empty definition under exactly the rule §3(a) already uses —
while a progress cycle overlapped the request, or (for a server that reports no
progress at all) inside the session's warm-up window. Only for a lookup a human
is waiting on, because the hover-resolvability prefetch asks the same question
for every identifier in a file and most of those positions really have no
definition. Measured cost of a click with genuinely nothing to find: ~1.9s (all 8
attempts) against bash-language-server, 844ms against a tsserver still loading,
3ms against a warm one. The first peek on a `.sh` file now answers in 878ms.

The other half is §3(b)'s, and it turned out not to be a ts/js special case after
all: bash-language-server does glob the workspace itself, but the peek that races
that glob sees only part of it, so this repo's shell entry asks for the same
pre-opening. On a first peek of `cleanup` in `app/scripts/screenshot.sh`: **16**
locations without it, **29** (every script that declares one) with.

## What is still true

Nothing above changes the isolation story in
[`lsp-review-spike.md`](./lsp-review-spike.md): the server still runs in a
dedicated container over a read-only mount, its index still lives in a
per-source volume torn down with the source, and the registry is still global
config with per-source execution. The seeding in §3(b) opens more files *at the
server*, all of them from the same read-only tree it was already indexing.

The known gap it does not close is the one
[`lsp-features-spike.md`](./lsp-features-spike.md) already names: the indexed
tree never has its **dependencies installed**, so a symbol that resolves into
`node_modules`/site-packages is still out of reach.
