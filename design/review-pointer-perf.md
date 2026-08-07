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

The stub now answers by extension the way `orchestrator/src/lsp.js` does, the
synthetic diff carries a `.md` file, and a `prose-sweep` phase drives the
pointer over it. A reconstruction that models the LSP as "everything resolves"
is not a simplified version of the app, it is a different one.

## What changed here

Once the profiled session is understood as a Markdown diff, the waste is
obvious and none of it is the hover algorithm: **for a file type the project
configures no server for, every one of these round trips and every one of these
hit tests is spent to learn something the file extension already decided.**

`no-server` is answered synchronously from the extension in
`orchestrator/src/lsp.js`'s `query`, before anything launches. So it is memoised
per (tree, extension) in `lsp-peek.tsx`, and three call sites now short-circuit
on it:

- `ensureResolvable` returns `false` without a round trip.
- `warmResolvable` queues nothing at all, and `pumpWarm` drops what is already
  queued once the first few answers set the flag.
- `updateResolvableHighlight` returns **before `columnAtPoint`**. That is the
  bigger half: no token in the file can light up, so there is nothing to work
  out about the one under the pointer, and the pointer sample stops paying a
  forced layout for an answer it will not use.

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

## What the trace points at next, and why it is not done here

**Paint, PrePaint and hit test over an unvirtualised diff.** Every file in the
review renders every one of its lines: 41,646 nodes, 41,566 layout objects, and
the listener count still climbing (4351 to 4931) across the recording as more
files scroll in. Each paint is 3.3ms; Chromium's own per-input hit test is
1.25ms *before* a listener runs. Neither is something the app spends time in,
which is exactly why no amount of tuning JS moves them. The levers are
`content-visibility: auto` with `contain-intrinsic-size` on off-screen files, or
real row virtualisation.

That is a restructure of the centre of the review view with real trade-offs
(find-in-page, scroll anchoring, the sticky file headers, comment anchoring), so
it is filed as a suggestion rather than smuggled in under a performance patch.
Findings 2 and 3 from the first pass stay filed too, unrefuted but unmeasured
here.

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

`dwell:1` on a **served** file still spends one hit test per frame (~2.8ms) for
a pointer sitting inside the token that is already highlighted, where nothing
can have changed. Short-circuiting on the cached token rect would remove it, but
the rect goes stale on scroll, so it needs an invalidation story. Worth
noticeably less than the paint work above.
