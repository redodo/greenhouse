# Pointer cost in the review diff

A profile taken while scrolling a Files-changed diff and moving the mouse over it
reported **INP 784ms ("poor")**, CLS 0.03 (good), LCP absent.

This doc was first written without the trace: it was not in the mount, so the
first pass measured a reconstruction instead and shipped one fix off it. The
trace has since been read. **It disagrees with that first pass on both of the
things that matter**, so the reading comes first here and the reconstruction
second, as the cautionary tale it turned out to be.

## First, what INP is and isn't

INP counts **clicks, taps and key presses**. It never counts `mousemove`, `wheel`
or scroll. So a janky-feeling scroll-and-hover does not produce a bad INP
directly; it produces one indirectly, as input delay on whatever click lands
while the main thread is busy. That reframes the search: find what blocks the
main thread during pointer movement, and find what a click itself costs. This
part of the first pass was right and is unchanged.

The filed trace carries no `EventTiming` events at all, so the 784ms itself
cannot be re-derived from it; only one `MouseDown` happened in the whole
recording. What the trace does carry is every frame of main-thread work behind
it, which is the part worth reading.

## What the trace says

`Trace-20260807T143258.json`, 11.4s of a real session: a wheel fling down a diff
for the first ~6s, then the pointer moving over it for the rest. Renderer main
thread **busy 3206ms of 11411ms (28%)**, 72 dropped frames, 239 `MouseMove` and
184 `MouseWheel` events, **41,646 DOM nodes / 41,566 layout objects**.

Self time (children subtracted) by pipeline stage:

| stage | self | share of busy | count |
|---|---|---|---|
| Paint | 868ms | 27% | 263 |
| HitTest | 611ms | 19% | 543 |
| PrePaint | 580ms | 18% | 973 |
| RunTask (own overhead) | 276ms | 9% | 2203 |
| **FunctionCall (all app JS)** | **129ms** | **4%** | 5836 |
| UpdateLayoutTree | 127ms | 4% | 796 |
| Layerize | 127ms | 4% | 438 |
| Layout | 84ms | 3% | 46 |

The shape of that is the whole answer: **this profile is rendering-pipeline
bound, not script bound.** Paint + PrePaint + HitTest alone are 64% of every
busy millisecond, over a 41.6k-node tree that is not virtualised. All JS the app
runs is 4%.

Two more splits matter.

**The hit tests are mostly not ours.** Of 611ms of `HitTest`, **561ms over 450
calls is Chromium's own event-target hit test**, run once per input event before
any listener is invoked, at ~1.25ms each because the tree is that big. Only
**50ms over 93 calls** is the app's `caretRangeFromPoint`. Counting the forced
style/layout/pre-paint flush that call drags with it, the CPU profile puts
`caretRangeFromPoint` at **181ms self, 5.6% of main-thread busy time**.

**Scrolling is the expensive half, not hovering.**

| phase | busy | of wall |
|---|---|---|
| wheel fling, 0-6s | 2375ms | **40%** |
| pointer moving, 6-11.4s | 831ms | 15% |

## Verdict on the first pass

| first pass said | the trace says |
|---|---|
| **1.** Every pointer sample ran `caretRangeFromPoint` twice; 58% of main-thread time. Fixed in `f503e0f`. | The double **never fired**: all **93 of 93** `react-mousemove` dispatches did exactly **one** hit test, on the pre-fix code the trace was recorded against. The one remaining call is 5.6% of busy time, not 58%. |
| **2.** One scroll issues 36,000 LSP round trips. Suggested as follow-up. | Neither `warmResolvable` nor `ensureResolvable` appears anywhere in the CPU profile; no prefetch work reached the main thread in these 11.4s. The volume is real (it is counted, not estimated) but its cost is not on this thread, so this trace neither confirms nor refutes it. |
| **3.** A click re-renders the clicked file's whole line table. Suggested as follow-up. | Not exercised: **one** `MouseDown` in the recording, and no React render frames in the profile at all. |
| **"Scrolling was never the problem."** | Wrong, and backwards. The scroll phase is 2.9x the busy time of the pointer phase. |

### Why the reconstruction was wrong

`bench-hover.tsx`'s stubbed `lspQuery` answered `{status:'ok', locations:[…]}`
for **every position in every file**. The doubled hit test only happens on
`updateResolvableHighlight`'s `cached === true` branch, so a stub that resolves
everything makes a branch that is per-file-type in reality fire on 100% of
samples. That single stub decision produced both the "1.9 hit tests per sample"
figure and the 58% share.

In the filed session the branch was not merely rare, it was unreachable: the
review being scrolled is almost entirely **Markdown**, and that project's
`.greenhouse/lsp.json` maps no language server to `.md`. Every identifier in it
answers `no-server`, so nothing could ever be
cached `true`, so `columnAtPoint` could never run twice.

The stub now answers by extension the way `orchestrator/src/lsp.ts` does, the
synthetic diff carries a `.md` file, and a `prose-sweep` phase drives the
pointer over it. A reconstruction that models the LSP as "everything resolves"
is not a simplified version of the app, it is a different one.

## What changed here

Once the profiled session is understood as a Markdown diff, the waste is
obvious and none of it is the hover algorithm: **for a file type the project
configures no server for, every one of these round trips and every one of these
hit tests is spent to learn something the file extension already decided.**

`no-server` is answered synchronously from the extension in
`orchestrator/src/lsp.ts`'s `query`, before anything launches. So it is memoised
per (tree, extension) in `lsp-peek.tsx`, and three call sites now short-circuit
on it:

- `ensureResolvable` returns `false` without a round trip.
- `warmResolvable` queues nothing at all, and `pumpWarm` drops what is already
  queued once the first few answers set the flag.
- `updateResolvableHighlight` returns **before `columnAtPoint`**. That is the
  bigger half: no token in the file can light up, so there is nothing to work
  out about the one under the pointer, and the pointer sample stops paying a
  forced layout for an answer it will not use. (This third one was deliberately
  reversed later, once a click in such a file started answering. See "Amended"
  below.)

This is a memo of an answer that is already a pure function of the extension.
It adds no staleness class the per-position `resolvableCache` beside it was not
already assuming.

### Before / after

One paired run of `scripts/bench-hover.sh` across the change, both columns
driving production. 40 frames per phase, 1400x900, 48.7k DOM nodes, a 13-file
diff (12 `.tsx` + 1 `.md`).

| | before | after |
|---|---|---|
| `lspQuery` calls issued by one scroll through the diff | 39,000 | **36,008** |
| `prose-sweep:1` caret hit tests (40 samples) | 37 | **0** |
| `prose-sweep:1` script (s / 40 frames) | 0.071 | **0.011** |
| `prose-sweep:1` task duration (s) | 0.194 | **0.143** |
| `sweep:1` hit tests, served `.tsx` (control) | 39 | 39 |
| `dwell:1` hit tests, served `.tsx` (control) | 40 | 40 |

The 3,000 queries a `.md` file used to issue collapse to **8**, the few in
flight before the first answer lands. The controls are unchanged by
construction: a file whose language *does* have a server takes exactly the path
it did.

Against the filed trace, the parts this removes are the 181ms of
`caretRangeFromPoint` (5.6% of busy time, since every hovered file there was
Markdown) and prefetch traffic that never showed on this thread. It does not
touch the 64%.

### Amended: the hover highlight is back in an unconfigured file, on purpose

The third short-circuit above stood on the premise that no token in such a file
can light up. That premise expired when the peek learned to answer a click in one
with a **text search for the clicked word** (`NoServerFallback`,
[`lsp-review-spike.md`](./lsp-review-spike.md)): the click now pays off, and an
affordance nobody can see is a feature nobody finds. So
`updateResolvableHighlight` resolves the token under the pointer in these files
again and paints the same box every other code surface paints. One look for both
answers is a review decision: the box means "clicking this answers", and which
answer arrived is the sheet's to say.

The other two short-circuits stand, and they are the two that took the traffic
out: the verdict is still a memo of the extension, so this path pays the caret
hit test and nothing else, with no round trip and no debounce behind it.

One paired run of `scripts/bench-hover.sh` across that change, two runs per
column, on a bigger tree than the table above (53.3k DOM nodes, 99.1k layout
objects, 4,420 code lines), so read each column against its own control rather
than against the numbers above.

| | before | after |
|---|---|---|
| `prose-sweep:1` caret hit tests (40 samples) | 0 | **38** |
| `prose-sweep:1` script (s / 40 frames) | 0.006 | **0.029** |
| `prose-sweep:1` task duration (s) | 0.058 | **0.132** |
| `prose-sweep:1` average frame (ms) | 16.3 | 16.3 |
| `prose-sweep:1` frames over 17ms (of 40) | 1-5 | 9-13 |
| `sweep:1` script, served `.tsx` (control) | 0.062 | 0.056 |
| `sweep:1` hit tests, served `.tsx` (control) | 37 | 37 |
| `lspQuery` calls issued by one scroll through the diff | 36,008 | 36,008 |

So a Markdown diff now pays for a hover roughly what a TypeScript diff pays, and
a little less: 0.029s of script per 40 samples against the served file's 0.056s,
because the answer is a memo lookup where the served path also consults the
per-position cache. The frame stays vsync-bound at 16.3ms either way, and the
prefetch traffic the memo removed is untouched.

## What the trace pointed at next: the 64%

**Paint, PrePaint and hit test over an unvirtualised diff.** Every file in the
review renders every one of its lines: 41,646 nodes, 41,566 layout objects, and
the listener count still climbing (4351 to 4931) across the recording as more
files scroll in. Each paint is 3.3ms; Chromium's own per-input hit test is
1.25ms *before* a listener runs. Neither is something the app spends time in,
which is exactly why no amount of tuning JS moves them.

This is now done, with the first of the two levers: **`content-visibility: auto`
plus `contain-intrinsic-height` on each mounted file's rows.** Row virtualisation
was not attempted, and on these numbers there is no case left for it.

### Where it had to go, and why not the two obvious places

Not on `.file`, and not on `.lines`. The rows live in a new `.file-body` wrapper
between them, which is the only place all three of these hold at once:

| candidate | why not |
|---|---|
| `.lines` (the `<table>`) | **Does nothing.** Chromium applies no containment to a `display: table`, so `content-visibility` computes to `auto` there and every table stays rendered. Measured, not assumed: the first attempt shipped this and moved no counter. |
| `.file` (the whole block) | Would pull the **sticky `.file-head`** inside the contained subtree, and would need a height guessed for a *collapsed* file (whose body isn't rendered at all), where the estimate is wrong by the whole file. |
| `.file-body` (the wrapper) | Header and file-level threads stay outside it; a collapsed file has no wrapper rather than a wrong size; the table is >99% of the nodes either way. |

`content-visibility` composes with the lazy mount already there rather than
replacing it: promotion still decides when a file's rows enter the DOM at all
(that is React render plus syntax highlighting, which containment cannot skip),
and containment decides whether the browser walks them once they have.

### The trade-offs the request asked about

Every one of these was driven headlessly against the real `ReviewView` over a
13-file, 80,889px diff (`scripts/bench-hover.tsx`'s harness).

- **In-diff search (Ctrl-F).** Works, unchanged, and needed no opt-out. Skipped
  content keeps all its text nodes, so `collectMatches` finds it; and Chromium
  upgrades the layout of a skipped subtree when script asks for geometry inside
  it, so `scrollRangeIntoView`'s own rect measure is what un-skips the file it is
  about to scroll to. Checked: 87 hits collected across the diff, the first one
  76,000px down, jumped to and highlighted. A `.diff.searching` escape hatch was
  written first and then deleted once this was measured.
- **Scrollbar stability / scroll anchoring.** `scrollHeight` held at exactly
  80,889px across a full fling to the bottom and back, one distinct value. That
  is `contain-intrinsic-height: auto` doing its job: after a file's rows have been
  laid out once, the remembered real height is what the skipped box stands in at,
  so nothing resizes as it scrolls away. The pre-render estimate is only there for
  a file whose rows have never been laid out, and it is close anyway (4698px
  estimated vs 4716px real, 0.4%).
- **Sticky per-file headers.** Outside the contained subtree by construction.
  `scripts/screenshot-sticky-hunk.sh` still shows the file header pinned and the
  per-hunk boundary row pinned under it, handing over to the next hunk.
- **Jumping into a file that is not rendered.** `selectFile` already flushes the
  file's mount before measuring; the skipped body then has the right size to
  measure against. Checked: the header lands 57px below the scroller top and the
  file's lines have boxes on the same frame.
- **Expand-context arrows.** Unaffected: they render inside the table like any
  other row, and a file being expanded is a file on screen.
- **Find-in-page** (the browser's own) is Chromium's documented reason for
  keeping `content-visibility: auto` searchable, and is what row virtualisation
  would have broken. It never worked on *unmounted* files and still doesn't.

### Does it render wrong, or jump anything around?

The two ways this class of change goes wrong are blank bands during a fling (the
browser has not rendered a file by the time it is on screen) and content moving
under the reader. Neither happens, and these are the checks rather than an
assurance:

| check | result |
|---|---|
| Blank/unpainted bands during a hard fling (250px per frame, 60 frames, every frame captured by screencast) | **none** in 119 of 121 frames; the 2 exceptions are the first and last, at `scrollTop` 0, where the top of the diff is legitimately sparse |
| `layout-shift` entries over that fling (CLS is literally "things jumping around") | **0 entries, CLS 0** |
| `scrollHeight` across the fling down and back | one distinct value, **80,889px** |
| Scroll offset round-trip (fling to 15,000px and back to 0) | lands on **0** |
| Revisit 5 offsets from the opposite direction: same row at the top? at the same sub-pixel y? | **same row, 0.00px drift**, at all five |
| Last row reachable at the bottom | yes, fully in view |
| Static geometry of every file, body, table and the scroller in two review fixtures | **identical to 3 decimals**, fractional heights included (e.g. 414.141px both arms) |
| Positioned descendants that paint containment could now clip | only the per-line `+` button, which sits well inside the box (392-408px within 302-913px). The LSP hover highlight is on `document.body`, and the selection-actions popover is outside the wrapper |

`content-visibility: auto` renders ahead of the viewport rather than on arrival,
which is why the fling produces no blank bands, and it composes with the existing
1600px `IntersectionObserver` overscan that mounts a file before it is reached.

The one thing that does differ: in the mid-sequence capture states of
`screenshot-review-state.sh` that have an inline comment composer open, the
composer's tab strip and everything below it in that card render 1px lower
(confirmed as a 1px shift by re-diffing at `dy=+1`: 11,079 differing pixels drop
to 1,781). It is not capture noise, since two runs of that script on identical
code are pixel-identical; but it is also not a size change that any of the
measurements above can see. The code rows above the card are untouched, the
unscrolled capture is pixel-identical, and the file heights and `scrollHeight` do
not move, so nothing shifts while reading. Left as is rather than chased further:
the honest statement is that a 1px difference inside the comment box is real and
its cause is not pinned down.

### Before / after

One paired run of `scripts/bench-hover.sh` across the change, 40 frames per
phase, on the same 48.7k-node / 4,420-line diff. Baseline is the median of three
runs (it varies by under 5%).

| phase | metric | before | after |
|---|---|---|---|
| `scroll` | avg frame | 19.1ms | **16.6ms** |
| | frames over 17ms | 40/40 | **6/40** |
| | task duration | 0.82s | **0.38s** |
| `scroll-sweep:1` | avg frame | 31.6ms | **16.7ms** |
| | worst frame | 47.1ms | **20.2ms** |
| | frames over 17ms | 40/40 | **18/40** |
| | task duration | 1.32s | **0.54s** |
| `sweep:1` | avg frame | 18.1ms | **16.3ms** |
| | task duration | 0.80s | **0.26s** |
| `dwell:1` | task duration | 0.36s | **0.21s** |

`scroll-sweep` is the gesture that was filed, and it goes from missing every
single frame to holding 16.7ms, i.e. from ~31fps to the 60Hz budget.

The DOM is deliberately unmoved: 48,677 nodes and 94,825 layout objects after,
against 48,664 / 94,745 before (the 13 extra nodes are the 13 wrappers).
`content-visibility` does not shrink the tree, it stops the pipeline walking it,
so the win is entirely in the phase timings. `bench-hover.sh` now prints the
layout-object and listener gauges alongside the node count so a run can be lined
up against a trace's.

### Against the pipeline stages the trace named

The bench reports Chromium's script/style/layout counters, which is exactly the
set that the reading above says *doesn't* contain the problem. So the stages were
re-read from a real trace of the same gesture, taken over the harness through
CDP's `Tracing` domain and totalled by self time the same way this doc reads
`Trace-20260807T143258.json`. Twelve alternating `scroll-sweep`/`scroll` phases
per arm, so the window is seconds of the gesture rather than one burst:

| stage | before | after | |
|---|---|---|---|
| main thread busy | 12,450ms | **5,984ms** | −52% |
| HitTest | 5,233ms (42%) | **2,364ms** (39%) | −55% |
| Paint | 3,333ms (27%) | **1,300ms** (22%) | −61% |
| PrePaint | 1,181ms (9.5%) | **338ms** (5.7%) | −71% |
| Layout | 347ms | **154ms** | −56% |
| FunctionCall (all app JS) | 140ms (1.1%) | 184ms (3.1%) | (unchanged in absolute terms) |

![Pipeline self time per stage, before and after](review-pipeline-containment.svg)

Per call rather than in total, which is the figure that says the tree got
cheaper to walk and not merely walked less often: **Paint 6.6ms → 2.6ms**,
**HitTest 5.8ms → 2.7ms**. Both are the same operation over the same number of
calls, on a tree the same size, costing well under half as much because Chromium
is no longer descending into eleven off-screen files to do it.

Note the harness dispatches its `mousemove`s straight at the element, so
Chromium's own per-input event-target hit test (the trace's 561ms/450 calls) never
runs; the `HitTest` above is the harness's `elementFromPoint` per sample, which is
the same operation and scales with the same tree.

Findings 2 and 3 from the first pass stay filed, unrefuted but unmeasured here.

## Reading notes for the next profile

- The recording is against the **Vite dev server** (`localhost:5173`), so React
  is its development build. That inflates script time, which was only 4% anyway.
- `Trace-*.json` from DevTools carries `Screenshot` events. Decoding a couple
  (`args.snapshot` is base64 JPEG) tells you what was on screen, and here that
  was the fact the whole reading turned on.
- A CPU profile whose top entry is `(program)` at 26% against `(idle)` at 71% is
  telling you the same thing this one did: the time is in the renderer's own
  pipeline, and the function list will not show it to you.

## The reconstruction, for the record

Everything above the verdict replaces what this doc used to lead with. The
harness itself stays and is still the right tool: **[`app/scripts/bench-hover.sh`](../app/scripts/bench-hover.sh)**
mounts the real `ReviewView` over a synthetic review-sized diff in the same
`.detail` scroller `RequestDetail` provides, driven headlessly through the same
Xvfb + CDP mechanism as the other `bench-*.sh` scripts, on React's **production**
build. What it got wrong was one stub, and the lesson generalises past this
change: a harness that stubs an external service decides, in that stub, which
branches of the code under test are hot. Check that decision against a real
session before quoting a percentage off it.

The fix the first pass shipped (`f503e0f`) is still in place and still correct
on a served file: `paintTokenHighlight` splits the drawing half out so a caller
holding the identifier does not re-derive it, and `codeGestures`' `onMouseMove`
is coalesced onto one animation frame. It is just much smaller than it was
reported to be, and on a `.md` file the short-circuit above now skips the path
entirely.

## Still on the table

`dwell:1` on a **served** file still spends one hit test per frame for a pointer
sitting inside the token that is already highlighted, where nothing can have
changed. Short-circuiting on the cached token rect would remove it, but the rect
goes stale on scroll, so it needs an invalidation story. It is worth less than it
looked: the hit test it saves now costs 2.7ms rather than 5.8ms, because the
containment above shrank what one walks.
