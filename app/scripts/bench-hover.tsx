// React entry for the review-diff pointer benchmark (bench-hover.html /
// bench-hover.sh). Mounts the REAL ReviewView (src/renderer/src/ReviewView.tsx)
// on a review-sized synthetic diff inside the same `.detail` scroller
// RequestDetail wraps it in, so moving the pointer over a code line runs the
// production hover path — lsp-peek.tsx's codeGestures → updateResolvableHighlight
// → columnAtPoint/rectForColumns — against production CSS, not a port of it.
//
// The scenario it reproduces is the one a reviewer actually reports as jank:
// scrolling down a large Files-changed diff while the pointer sits over the code,
// which fires a `mousemove` per pointer sample *and* a `scroll` per wheel tick.
//
// window.__runPhase(name, movesPerFrame) drives:
//   sweep        — the pointer travelling across code lines (a new identifier
//                  most samples): the cache-warm hover path, hit-test + rect
//                  measure per sample.
//   dwell        — the pointer jittering within one identifier, which is what
//                  "moving my mouse around" mostly is: every sample re-runs the
//                  hit-test and then finds nothing changed.
//   scroll       — a wheel fling with the pointer off the code: the control that
//                  says how much of the next one is the scroll itself.
//   scroll-sweep — both at once, i.e. the profile that was filed.
//   click        — one click on an identifier (open its peek), which is a gesture
//                  INP actually counts, timed to the frame that paints it.
//
// `movesPerFrame` is how many pointer samples a frame gets. Chromium coalesces
// continuous input, so a real mouse — however fast it polls — delivers about
// **one** `mousemove` per frame to the page while the main thread keeps up
// (measured: 9 dispatches reached the page out of 205 driven through the
// browser's own input pipeline, see the `inp` phase). 1 is therefore the honest
// default; higher values are the burst case, which is what a frame that ran long
// hands the page on the frame after it.
//
// Each reports per-frame timings (the thing a dropped frame *is*) plus counts of
// the two DOM calls that force a synchronous layout on the hover path —
// `document.caretRangeFromPoint` and `Range#getBoundingClientRect`, counted by
// wrapping them here rather than by instrumenting production — which is the
// metric that says whether a fix removed work or just moved it.
//
// Before/after: run it, `git stash` the fix, run it again. Both phases drive
// production code, so there is no "old" pattern to reimplement here — the
// numbers to compare are two runs of the same script across the commit.
import React from 'react';
import { createRoot } from 'react-dom/client';
import ReviewView from '../src/renderer/src/ReviewView';
import { makeCommit, makeConfig, makeReview, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { DiffFile, DiffHunk, DiffLine } from '../src/renderer/src/env';

// ---- counting the forced layouts -------------------------------------------
// The two DOM calls the hover path makes that flush layout, wrapped so a phase
// can report how many it caused. Wrapped here, in the harness, so production
// carries no bench-only counter: both are plain methods on standard prototypes,
// and every caller in the renderer goes through them.
const counts = { caret: 0, rect: 0 };
type CaretDoc = Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
const nativeCaret = (document as CaretDoc).caretRangeFromPoint?.bind(document);
if (nativeCaret) {
  (document as CaretDoc).caretRangeFromPoint = (x, y) => {
    counts.caret++;
    return nativeCaret(x, y);
  };
}
const nativeRangeRect = Range.prototype.getBoundingClientRect;
Range.prototype.getBoundingClientRect = function (this: Range): DOMRect {
  counts.rect++;
  return nativeRangeRect.call(this);
};

const TASK_ID = 'bench-task';
const SOURCE = { kind: 'task' as const, taskId: TASK_ID };
const HEAD = 'a1b2c3d4';

// A diff the size of a real one on this repo: a dozen files, a few hundred
// changed lines each, mostly context. Generated rather than read (the harness is
// a static page with no fs) — same shape of content, so the real highlighter and
// the real `.lines` table do a realistic amount of work per line.
function bigDiff(files: number, linesPerFile: number): DiffFile[] {
  const out: DiffFile[] = [];
  for (let f = 0; f < files; f++) {
    const lines: DiffLine[] = [];
    // One file carries most of the change, as a real review's usually does — and
    // it's the one the pointer/click phases aim at, since what a gesture inside a
    // file costs scales with that file's own line count, not the diff's total.
    const count = f === 0 ? linesPerFile * 5 : linesPerFile;
    for (let i = 0; i < count; i++) {
      const no = i + 1;
      const type: DiffLine['type'] = i % 9 === 0 ? 'add' : i % 17 === 0 ? 'del' : 'context';
      lines.push({
        type,
        oldNo: type === 'add' ? null : no,
        newNo: type === 'del' ? null : no,
        text:
          i % 4 === 0
            ? `  const resolvedValue${no} = buildSomething(sourceTree, filePath, { deep: true });`
            : i % 4 === 1
              ? `  registerHandler${no}(target, (event) => applyPointerSample(event, threshold${no}));`
              : i % 4 === 2
                ? `  // section ${no}: what this part of the review view is responsible for`
                : `  return highlightDiffLines(hunkLines, languageFor(filePath), fileContext);`,
      });
    }
    const hunk: DiffHunk = {
      oldStart: 1,
      oldCount: count,
      newStart: 1,
      newCount: count,
      header: `@@ -1,${count} +1,${count} @@`,
      lines,
    };
    out.push({ path: `app/src/renderer/src/module_${f}.tsx`, oldPath: null, status: 'modified', hunks: [hunk] });
  }
  // A prose file, last so the .tsx indices the click phases address don't move.
  // Not decoration: `.md` is a type this project (like most) configures no
  // language server for, and a diff that touches docs is the ordinary case;
  // the profile in design/review-pointer-perf.md was taken scrolling one. The
  // hover path through a server-less file is therefore its own thing to
  // measure, not a variant of the .tsx one.
  const prose: DiffLine[] = [];
  for (let i = 0; i < linesPerFile; i++) {
    const no = i + 1;
    const type: DiffLine['type'] = i % 9 === 0 ? 'add' : i % 17 === 0 ? 'del' : 'context';
    prose.push({
      type,
      oldNo: type === 'add' ? null : no,
      newNo: type === 'del' ? null : no,
      text:
        i % 3 === 0
          ? `- the reviewer reads section ${no} before deciding whether the change holds`
          : i % 3 === 1
            ? `Paragraph ${no} explaining what the orchestrator does with a submitted turn.`
            : `  See \`design/review-view.md\` for the line migration this relies on (${no}).`,
    });
  }
  out.push({
    path: 'design/notes.md',
    oldPath: null,
    status: 'modified',
    hunks: [
      { oldStart: 1, oldCount: linesPerFile, newStart: 1, newCount: linesPerFile, header: `@@ -1,${linesPerFile} +1,${linesPerFile} @@`, lines: prose },
    ],
  });
  return out;
}

const FILES = bigDiff(12, 260);
// Index of the .md file above, for the phases that aim at it.
const PROSE_FILE = 12;

// The extensions this project's .greenhouse/lsp.json actually maps to a server.
// Everything else answers `no-server`, so the .md file above exercises the path
// a real Markdown diff takes.
const SERVED_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.css', '.sh', '.bash', '.py', '.pyi'];

// In a served file every identifier resolves, so the hover gate (lsp-peek.tsx's
// `updateResolvableHighlight`) reaches its cache-warm `cached === true` branch —
// the path a reviewer is on once a file has been open for a moment, and the only
// one that actually paints a highlight box. Answered synchronously so the warm
// prefetch drains without a timer between batches.
installStubApi({
  getReview: async () =>
    makeReview({
      task: makeTask({ id: TASK_ID, project_id: 'p1', head_commit: HEAD }),
      diff: { files: JSON.parse(JSON.stringify(FILES)) },
      commits: [makeCommit({ sha: HEAD, shortSha: 'a1b2c3d', subject: 'bench' })],
      headCommit: HEAD,
    }),
  getConfig: async () => makeConfig({ settings: { mode: 'dark', theme: 'blue' } as never }),
  onEvent: () => () => {},
  lspQuery: async (_s, p) => {
    lspCalls++;
    // Answer by *extension*, the way orchestrator/src/lsp.ts does: a file type
    // the project configures no server for is refused synchronously, before
    // anything launches, with `no-server`. Answering `ok` for everything (which
    // this stub used to) is not a simplification but a different program: it
    // makes the hover gate's `cached === true` branch universal when in a real
    // session it is per-file-type, and it hides the prefetch's largest waste.
    if (!SERVED_EXTS.some((e) => p.file.endsWith(e))) {
      return { status: 'no-server' as const, ext: p.file.slice(p.file.lastIndexOf('.')) };
    }
    return {
      status: 'ok' as const,
      kind: p.kind,
      locations: [{ path: 'app/src/renderer/src/other.ts', line: 12, character: 2, preview: 'export const x = 1;' }],
    };
  },
  getDiffContext: async () => ({ lines: [] }),
});

// Every `lspQuery` the review makes. In the app each one is an IPC round trip to
// the orchestrator, a `podman exec` into the project's LSP container and a real
// tsserver request — none of which this stub pays, so the *count* is the only part
// of that cost the harness can honestly report. It is driven by lsp-peek.tsx's
// `warmResolvable`, which warms every identifier position on every line of every
// file the reviewer scrolls past.
let lspCalls = 0;
(window as unknown as { __lspCalls: () => number }).__lspCalls = () => lspCalls;

function Harness(): React.ReactElement {
  return (
    <div className="detail">
      <ReviewView source={SOURCE} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);

// ---- the sweeps -------------------------------------------------------------

type Timing = {
  wallMs: number;
  frames: number;
  moves: number;
  avgFrameMs: number;
  maxFrameMs: number;
  // Frames that missed a 60Hz budget — the dropped ones.
  longFrames: number;
  // Caret hit-tests + range rect measures the phase performed. Each forces a
  // layout flush, so these are the phase's real cost drivers.
  hitTests: number;
  rectMeasures: number;
  hitTestsPerMove: number;
};

const FRAMES = 40;
let movesPerFrame = 1;

const scroller = (): HTMLElement => document.querySelector<HTMLElement>('.detail')!;

// The code lines currently on screen with their boxes, top to bottom — the ones a
// pointer over the diff can be over. Measured once per phase, never inside the
// timed loop: reading 3000 rects per sample would swamp the production cost this
// is here to measure (it did, in the first version of this file).
function visibleLines(): { el: HTMLElement; x: number; y: number; w: number }[] {
  const h = window.innerHeight;
  const out: { el: HTMLElement; x: number; y: number; w: number }[] = [];
  for (const el of document.querySelectorAll<HTMLElement>('.linetext')) {
    const r = el.getBoundingClientRect();
    if (r.top > 60 && r.bottom < h - 20 && r.width > 200) {
      out.push({ el, x: r.left + 12, y: r.top + r.height / 2, w: Math.max(40, Math.floor(r.width - 24)) });
    }
  }
  return out;
}

// One pointer sample, dispatched on the element under it so React's delegated
// listener sees the same `currentTarget` a real move would. Coordinates are real
// viewport coordinates inside the line's own box, which is what makes the
// production caret hit-test do its real work.
function moveTo(el: HTMLElement, x: number, y: number): void {
  dispatched++;
  el.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true, cancelable: true }));
}

// How many samples actually reached a code line — a phase that silently found
// nothing to hover would otherwise look like a phase that got the work for free.
let dispatched = 0;

async function nextFrame(): Promise<void> {
  await new Promise((res) => requestAnimationFrame(() => res(null)));
}

// Drive `move(i)` MOVES_PER_FRAME times per frame for FRAMES frames, timing each
// frame. `move` is what each phase varies.
async function sweep(move: (sample: number) => void): Promise<Timing> {
  const frameTimes: number[] = [];
  const caret0 = counts.caret;
  const rect0 = counts.rect;
  dispatched = 0;
  let sample = 0;
  let last = performance.now();
  const t0 = last;
  for (let f = 0; f < FRAMES; f++) {
    for (let m = 0; m < movesPerFrame; m++) move(sample++);
    await nextFrame();
    const now = performance.now();
    frameTimes.push(now - last);
    last = now;
  }
  await nextFrame();
  const hitTests = counts.caret - caret0;
  return {
    wallMs: +(performance.now() - t0).toFixed(1),
    frames: frameTimes.length,
    moves: dispatched,
    avgFrameMs: +(frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length).toFixed(2),
    maxFrameMs: +Math.max(...frameTimes).toFixed(2),
    longFrames: frameTimes.filter((t) => t > 17).length,
    hitTests,
    rectMeasures: counts.rect - rect0,
    hitTestsPerMove: +(hitTests / sample).toFixed(2),
  };
}

// The pointer travelling across code: each sample lands on a different column of
// a different line, so most of them are over a new identifier.
function sweepPhase(): Promise<Timing> {
  const lines = visibleLines();
  if (!lines.length) throw new Error('no visible code lines to hover');
  return sweep((i) => {
    const l = lines[i % lines.length];
    moveTo(l.el, l.x + ((i * 13) % l.w), l.y);
  });
}

// The same sweep, but over the `.md` file, a type this project maps no language
// server to, so no token in it can ever light up. The filed profile was taken
// over exactly this. Scrolls it into view first, since it is the last file.
async function proseSweepPhase(): Promise<Timing> {
  const file = document.querySelectorAll<HTMLElement>('.file')[PROSE_FILE];
  if (!file) throw new Error(`no file at index ${PROSE_FILE}`);
  file.scrollIntoView({ block: 'start' });
  scroller().scrollTop += 200; // clear the sticky file header
  await nextFrame();
  await nextFrame();
  const lines = visibleLines().filter((l) => file.contains(l.el));
  if (!lines.length) throw new Error('no visible prose lines to hover');
  return sweep((i) => {
    const l = lines[i % lines.length];
    moveTo(l.el, l.x + ((i * 13) % l.w), l.y);
  });
}

// The pointer jittering inside one identifier — the common case, and the one
// where nothing about the highlight needs to change between samples.
function dwellPhase(): Promise<Timing> {
  const lines = visibleLines();
  if (!lines.length) throw new Error('no visible code lines to hover');
  const l = lines[Math.floor(lines.length / 2)];
  return sweep((i) => moveTo(l.el, l.x + 18 + (i % 3), l.y));
}

// The same fling with the pointer parked off the code — the control that says how
// much of scroll-sweep below is the scroll itself and how much is the hover.
function scrollPhase(): Promise<Timing> {
  const sc = scroller();
  return sweep(() => {
    sc.scrollTop += 9;
  });
}

// Both at once: a wheel fling down the diff with the pointer moving over it —
// the profile that was filed. The line under the pointer has to be found per
// sample here (the content is moving), so it uses `elementFromPoint`, one hit
// test — the same one the browser performs itself to route a real mousemove, and
// a different API from the caret hit test the counters track.
function scrollSweepPhase(): Promise<Timing> {
  const sc = scroller();
  const y = Math.round(window.innerHeight * 0.6);
  const x0 = 380;
  return sweep((i) => {
    sc.scrollTop += 9;
    const x = x0 + ((i * 13) % 320);
    const el = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('.linetext');
    if (el) moveTo(el, x, y);
  });
}

// One click on an identifier — the review's primary gesture (peek its
// definition/references) and, unlike a pointer move, something INP actually
// counts. Timed from the click to the frame that paints its result, then Escape
// to put the sheet away. Reported per click, because what one costs is the whole
// question: a click is not coalesced with anything.
// `fileIndex` picks which file's diff to click inside — the point of the phase:
// what a click costs is a function of that *file's* line count, because the
// gesture's state lives in its FileDiff and every row of it is re-rendered.
async function clickPhase(fileIndex: number): Promise<unknown> {
  const file = document.querySelectorAll<HTMLElement>('.file')[fileIndex];
  if (!file) throw new Error(`no file at index ${fileIndex}`);
  file.scrollIntoView({ block: 'start' });
  scroller().scrollTop += 200; // clear the sticky file header
  await nextFrame();
  await nextFrame();
  const lines = visibleLines().filter((l) => file.contains(l.el));
  if (!lines.length) throw new Error('no visible code lines to click');
  const took: number[] = [];
  for (let i = 0; i < 5; i++) {
    const l = lines[(i * 7) % lines.length];
    const x = l.x + 20;
    const t0 = performance.now();
    for (const type of ['mousedown', 'mouseup', 'click']) {
      l.el.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: l.y, bubbles: true, cancelable: true }));
    }
    await nextFrame();
    await nextFrame();
    took.push(+(performance.now() - t0).toFixed(1));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextFrame();
    await new Promise((res) => setTimeout(res, 120));
  }
  return {
    clickMs: took,
    worstMs: Math.max(...took),
    medianMs: took.slice().sort((a, b) => a - b)[Math.floor(took.length / 2)],
    // The clicked file's own rendered lines — the size the cost tracks.
    fileLines: file.querySelectorAll('.linetext').length,
  };
}

(window as unknown as { __runPhase: (which: string, n?: number) => Promise<unknown> }).__runPhase = async (
  which,
  n = 1,
) => {
  movesPerFrame = n;
  scroller().scrollTop = which.startsWith('scroll') ? 0 : 400;
  await nextFrame();
  await nextFrame();
  if (which === 'dwell') return dwellPhase();
  if (which === 'click') return clickPhase(n);
  if (which === 'scroll') return scrollPhase();
  if (which === 'scroll-sweep') return scrollSweepPhase();
  if (which === 'prose-sweep') return proseSweepPhase();
  return sweepPhase();
};

// ---- INP ---------------------------------------------------------------------
// The metric the filed profile flagged (Interaction to Next Paint, 784ms:
// "poor"). It counts clicks and key presses, never `mousemove` or scroll — so a
// pointer path that blocks the main thread doesn't show up as its own
// interaction; it shows up as *input delay* on whatever click lands behind it.
// Measuring it needs a real click, which only CDP can dispatch (a synthetic
// MouseEvent gets no `interactionId`), so this half is driven from bench-hover.sh
// and the page only collects.
type EventTiming = PerformanceEntry & { interactionId?: number; processingStart: number };
let interactions: { name: string; duration: number; delay: number }[] = [];
new PerformanceObserver((list) => {
  for (const e of list.getEntries() as EventTiming[]) {
    if (!e.interactionId) continue; // not a discrete interaction — not INP's business
    interactions.push({
      name: e.name,
      duration: e.duration,
      delay: +(e.processingStart - e.startTime).toFixed(1),
    });
  }
}).observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit);

// Real (browser-generated) pointer samples the page actually receives, and how
// many frames passed while they arrived. Chromium coalesces continuous input to
// roughly one dispatch per frame when it can keep up, so this is what says
// whether a per-frame coalescer in the app has anything left to coalesce — the
// question that decides how much of the pointer cost is per-sample and how much
// is per-frame.
let realMoves = 0;
let framesSeen = 0;
addEventListener('mousemove', (e) => e.isTrusted && realMoves++, { capture: true, passive: true });
const countFrame = (): void => {
  framesSeen++;
  requestAnimationFrame(countFrame);
};
requestAnimationFrame(countFrame);

(window as unknown as { __inpReset: () => void }).__inpReset = () => {
  interactions = [];
  realMoves = 0;
  framesSeen = 0;
};
(window as unknown as { __inp: () => unknown }).__inp = () => ({
  realMoves,
  framesSeen,
  movesPerFrame: framesSeen ? +(realMoves / framesSeen).toFixed(2) : 0,
  // INP is the worst interaction the session saw (p98 of many; the max here,
  // where there are a handful).
  inpMs: interactions.length ? +Math.max(...interactions.map((i) => i.duration)).toFixed(1) : 0,
  worstInputDelayMs: interactions.length ? +Math.max(...interactions.map((i) => i.delay)).toFixed(1) : 0,
  interactions,
});

// A point in the middle of a visible code line, for the CDP driver to move the
// real pointer along and click — it has no rects of its own to work from.
(window as unknown as { __hoverTarget: () => unknown }).__hoverTarget = () => {
  const lines = visibleLines();
  const l = lines[Math.floor(lines.length / 2)];
  return l ? { x: Math.round(l.x + 20), y: Math.round(l.y), w: l.w } : null;
};

// FileDiff mounts a file's line table lazily and promotion is one-way
// (ReviewView.tsx), so a diff nobody has scrolled through is one file of real
// rows and eleven placeholders — not the DOM a reviewer who has read down the
// page is hovering over. Walk the whole scroller once to promote every file,
// then come back to the top: that's the state the filed profile was taken in.
(window as unknown as { __prepare: () => Promise<number> }).__prepare = async () => {
  const sc = scroller();
  for (let top = 0; top <= sc.scrollHeight; top += Math.round(window.innerHeight * 0.8)) {
    sc.scrollTop = top;
    await nextFrame();
    await nextFrame();
  }
  sc.scrollTop = 0;
  await nextFrame();
  return document.querySelectorAll('.linetext').length;
};

(window as unknown as { __domCount: () => number }).__domCount = () => document.querySelectorAll('*').length;
(window as unknown as { __lineCount: () => number }).__lineCount = () =>
  document.querySelectorAll('.linetext').length;
(window as unknown as { __ready: boolean }).__ready = true;
