# Pointer cost in the review diff

A profile taken while scrolling a Files-changed diff and moving the mouse over it
reported **INP 784ms ("poor")**, CLS 0.03 (good), LCP absent. This is what that
turned out to be, what changed, and the two larger things it uncovered that
deliberately did *not* change.

The trace referenced in the request (`/context/Desktop/Trace-20260807T143258.json`)
was not in the mount, so none of this reads it. Everything below was measured
from scratch with **[`app/scripts/bench-hover.sh`](../app/scripts/bench-hover.sh)**,
added for this: the real `ReviewView` over a 12-file / 4160-line synthetic diff
(one file carrying 1300 of those lines) in the same `.detail` scroller
`RequestDetail` provides, driven headlessly through the same Xvfb + CDP mechanism
as the other `bench-*.sh` scripts. It bundles React's **production** build, since
what several of these phases measure is reconciliation.

## First, what INP is and isn't

INP counts **clicks, taps and key presses**. It never counts `mousemove`, `wheel`
or scroll. So a janky-feeling scroll-and-hover does not produce a bad INP
directly — it produces one *indirectly*, as input delay on whatever click lands
while the main thread is busy. That reframes the search: find what blocks the main
thread during pointer movement, and find what a click itself costs.

## Finding 1 — every pointer sample paid for two caret hit tests (fixed)

`document.caretRangeFromPoint` is how `columnAtPoint` (`lsp-peek.tsx`) turns a
pointer position into a column in a code line. It is a hit test, so it flushes
layout: **~2.8ms per call** over this diff. A CPU profile of a pointer sweep put
it at **58% of all main-thread time** (814ms of 1400ms), with nothing else within
an order of magnitude of it.

It ran **twice per sample**. `updateResolvableHighlight` resolved the identifier
under the pointer, then — on the common cache-warm path — called
`updateTokenHighlight`, which resolved it again from the same point to reach the
same answer. The debounced-lookup callback did the same thing a third time, 120ms
later, at coordinates that were stale by then.

Two changes, both in `lsp-peek.tsx`:

- The drawing half is split out as `paintTokenHighlight(span, id)`, so a caller
  that already has the identifier paints it instead of re-deriving it. One hit
  test per sample, exactly. `updateTokenHighlight` (resolve *and* paint) had no
  callers left after that and is gone; `updateResolvableHighlight` is now the
  single hover entry point.
- `codeGestures`' `onMouseMove` reads the point off the event synchronously but
  **defers the work to one `requestAnimationFrame`**, keeping only the most recent
  sample. The only output is where one highlight box sits when the frame paints, so
  every sample but the last is invisible. Same shape, and the same reason, as the
  rAF-coalesced scroll listener in `RequestDetail.tsx`. `hideTokenHighlight` cancels
  a queued sample, so a pointer that has left cannot have the box painted back on
  behind it.

### Before / after

Both columns are one paired run of the same script across the fix (`git stash`,
re-run) — there is no reimplemented "old" pattern in the harness; every phase
drives production. 40 frames per phase, 1400×900, ~46k DOM nodes. Frame times in
this environment wobble by a few ms between runs, so the **hit-test counts and
script totals are the durable numbers**; a frame average that moves by less than
about 2ms says nothing.

| phase | caret hit tests | avg frame (ms) | long frames | script (s) |
|---|---|---|---|---|
| `sweep:1` — pointer travelling, 1 sample/frame | 76 → **39** | 16.6 → 16.8 | 18 → 22 | 0.21 → **0.21** |
| `sweep:4` — same, 4 samples/frame | 295 → **39** | 35.3 → **16.7** | 40 → **22** | 0.85 → **0.22** |
| `dwell:1` — pointer inside one identifier | 80 → **40** | 16.4 → 16.1 | 9 → 13 | 0.32 → **0.24** |
| `dwell:4` — same, 4 samples/frame | 320 → **40** | 17.7 → **16.2** | 22 → **12** | 0.68 → **0.25** |
| `scroll` — fling, pointer off the code (control) | 0 → 0 | 16.8 → 18.0 | 10 → 26 | 0.006 → 0.006 |
| `scroll-sweep:1` — fling with the pointer on the code | 62 → **17** | 24.8 → 27.5 | 40 → 40 | 0.012 → 0.12 |

Clicks are untouched by it, as expected — worst click 48.6ms → 47.6ms, and INP over
five real clicks 96ms → 88ms (72ms on a later run; five interactions is a small
sample). See finding 3 for why.

Read honestly, that says:

- **The hit-test halving is unconditional**: 1.9 → 1.0 per sample at every rate.
  It buys back ~2.8ms of a 16.7ms frame budget.
- **The coalescing matters when samples arrive in bursts** — 35.3ms → 16.7ms per
  frame, i.e. every frame dropped versus about half. How often that happens in
  the app is bounded by something outside our control: Chromium coalesces
  continuous input, and a real mouse delivers roughly **one** `mousemove` per frame
  while the main thread keeps up. Driving 205 pointer samples through the browser's
  own input pipeline landed **9** of them on the page. So `sweep:1` is the everyday
  case and `sweep:4` is the frame-after-a-long-frame case; the coalescer makes the
  cost per *frame* by construction rather than by relying on that policy.
- **Scrolling was never the problem.** The scroll control costs 0.006s of script
  over 40 frames. The frame-time wobble in the two scroll rows is this
  environment's software rasterizer (headless, `--disable-gpu`), which is
  paint-bound at ~16.7ms regardless; those two rows carry no signal beyond their
  hit-test counts.

## Finding 2 — one scroll through a diff issues 36,000 LSP round trips (not fixed)

`warmResolvable` (`lsp-peek.tsx`) prefetches "does the language server resolve
this?" for **every identifier position on every line of every file the reviewer
scrolls past**, and `ensureResolvable` asks for `definition` *and* `references` at
each one. Capped at 1500 positions per file, which this diff hits in every file:

    12 files × 1500 positions × 2 queries = 36,000

Counted, not estimated — the harness's stub records them.

In the app each of those is an IPC hop to the orchestrator, a `podman exec` into
the project's LSP container and a real tsserver request, `references` being a
project-wide search. The harness answers them in-process, so it can honestly
report the *count* and nothing else — but a renderer chewing through a stream of
that many replies while you scroll is a very plausible source of the input delay
INP was reporting, and it is the largest single thing in here by a wide margin.

Left alone on purpose: how eagerly to warm is a latency-versus-load policy with a
real trade-off on both sides (the gate exists so a token only lights up when it is
genuinely clickable, and the prefetch exists so that gate isn't felt as lag).
That is the human's call, not a detail to change under a performance fix — see
[`asking-first.md`](./asking-first.md). Filed as a suggestion instead.

## Finding 3 — a click in the diff re-renders that file's whole table (not fixed)

Clicking an identifier sets `sheet` state inside `FileDiff`, and pressing a line's
`+` sets `drag`. Both re-run `renderLine` for every line of that file, and nothing
can bail out of it: `gestures(l, side)` hands each row a **freshly allocated**
`lsp` object per render, and `CodeCell` is not memoized.

Measured as script time per click, 5 clicks per file:

| clicked file | rendered lines | script (s / 5 clicks) | median click (ms) |
|---|---|---|---|
| `module_0` | 1300 | 0.119 | 25.9 |
| `module_5` | 260 | 0.024 | 23.9 |

So roughly **+20ms of reconciliation per 1000 changed lines in the clicked file**,
on top of a ~24ms floor for the gesture itself that doesn't scale at all. Real, and
scaling the wrong way, but an order of magnitude short of 784ms at this size.

The fix is a restructure of the diff's row renderer (a memoized row component with
referentially stable per-line handlers, or lifting `sheet` out of `FileDiff` so the
peek doesn't touch the table at all). That is more than a performance patch should
quietly do to the centre of the review view, so it is filed as a suggestion too.

## What this does not claim

784ms was not reproduced. This environment is headless with a software
rasterizer, against a synthetic diff and a stubbed `window.api` — no orchestrator,
no container, no tsserver. Findings 1 and 3 are measured here end to end; finding
2 is a counted volume whose real cost lives entirely on the other side of the IPC
boundary this harness replaces. If the number is still poor after finding 1 lands,
finding 2 is where to look next, and the trace file would settle it in one reading.

## Still on the table

- `dwell:1` still spends one hit test per frame (~2.8ms) for a pointer sitting
  *inside* the token that is already highlighted, where nothing can have changed.
  Short-circuiting on the cached token rect would remove it, but the rect goes
  stale on scroll, so it needs an invalidation story — not worth it until the two
  findings above are settled.
