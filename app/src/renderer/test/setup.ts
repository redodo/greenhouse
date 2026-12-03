import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// Vitest's jsdom environment builds a jsdom and copies that window's keys onto
// globalThis, but its `getWindowKeys` keeps a key Node itself already declares
// only when that key is in Vitest's own hardcoded list of DOM interfaces, and
// `localStorage`/`sessionStorage` are in no version of that list (checked in
// 2.1.9, 3.2.7 and 4.1.11) because until recently no Node declared them. Node 26
// declares both, unflagged: `localStorage` as a getter answering `undefined`
// with a warning unless the process was started with `--localstorage-file`, and
// `sessionStorage` as a Storage of its own that lives for the whole *process*,
// so it outlives the jsdom of the file that wrote to it and is shared with every
// file after that one in the same worker. jsdom's own storage stays behind
// either way, and the renderer reads storage on ordinary paths rather than only
// in tests that opt into it (App.tsx's sidebar width and folded sections, each
// review's collapsed files, a sheet's width, a composer draft), so under Node 26
// <App> threw on mount and took 186 tests across 38 files with it, on a commit
// whose suite was green under Node 22.
//
// So do the copy the environment skipped, from the jsdom instance it publishes
// as `globalThis.jsdom`. That storage is per test file (a fresh jsdom per file,
// cleared by the `localStorage.clear()` in the cases that write), and it is the
// same object every green run under Node 22 has been using. It goes on as a
// plain writable property, so `vi.stubGlobal` and the environment's own teardown
// still work over it, and defining over Node's getter rather than reading it
// keeps that getter's ExperimentalWarning (once per worker, 39 lines of a full
// run) out of the suite's output.
const jsdomWindow = (globalThis as { jsdom?: { window: Window } }).jsdom?.window;
if (jsdomWindow) {
  for (const key of ['localStorage', 'sessionStorage'] as const) {
    Object.defineProperty(globalThis, key, {
      value: jsdomWindow[key],
      configurable: true,
      writable: true,
    });
  }
}

// jsdom implements no layout, so it has no scrollIntoView at all — a component
// that scrolls something into view (a file sheet opened at a line, a chat
// scrolling to its newest turn) would throw on mount rather than fail an
// assertion. Stub it as a no-op so those paths are exercisable.
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView(): void {};
}

// jsdom (25) implements no PointerEvent at all, and Testing Library silently
// falls back to a bare Event when the constructor is missing — which drops
// `button`, `clientX`/`clientY` and `pointerId`, so a fired pointerdown reaches
// the component as a left-button press at the origin. Anything driven by which
// button is down would be untestable, and worse, would look like it passed. MouseEvent carries all of those already.
if (typeof window !== 'undefined' && typeof window.PointerEvent === 'undefined') {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  window.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
}

// jsdom implements no Web Animations API either, so `el.animate()` is missing
// outright rather than a no-op — and the renderer animates on ordinary paths, not
// just in cases that opt into asserting on it (useFlipMove on every list reorder,
// project-drag.ts on every drop). Answer with an object that carries the parts
// those callers use: an animation that is over as soon as it starts, which is the
// truth in an engine that renders no frames. A test that wants to count or
// inspect animations still replaces this per-case.
if (typeof Element !== 'undefined' && !Element.prototype.animate) {
  Element.prototype.animate = function animate(): Animation {
    const anim = { cancel(): void {}, finish(): void {}, playState: 'finished' };
    return { ...anim, finished: Promise.resolve(anim) } as unknown as Animation;
  } as unknown as typeof Element.prototype.animate;
}

// jsdom has no canvas either: getContext() raises a "Not implemented" jsdomError
// on the virtual console for every component that paints one. The renderer
// already treats a missing 2D context as "nothing to paint", so answer
// null explicitly and keep the noise out of unrelated tests' output. A test that
// wants to assert on painting can stub this back per-case.
if (typeof HTMLCanvasElement !== 'undefined') {
  HTMLCanvasElement.prototype.getContext = function getContext(): null {
    return null;
  };
}

// jsdom has no ResizeObserver, and the renderer constructs one on ordinary
// paths (sticky-head.ts under every RequestDetail), so a case that opens a
// request without stubbing it throws inside a layout effect. Answer with an
// observer that never reports, which is what a document without layout would
// see. A test that drives resizes, or that deletes the global to exercise a
// fallback, still replaces this per-case.
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
}

// Unmount React trees between tests so each case starts from a clean DOM.
afterEach(() => {
  cleanup();
});

// A note on the teardown a test file writes itself, since this is where the
// shared hooks live: a `window.api` stub installed per case wants no teardown at
// all, and no file in this suite has one. Each `beforeEach` hands out a fresh
// stub, the environment above is rebuilt per file, and the stubs are plain
// `vi.fn()`s rather than spies, so `restoreAllMocks` has nothing to restore and
// instead leaves every method with no implementation. A tree that is still
// committing when the case returns (the review mounts its files over several
// commits) then reaches a preload method on the way out and finds
// `undefined.then`, failing a case that had already passed, on exactly the busy
// machines that push that commit past teardown. The `cleanup()` above unmounts
// what a case rendered, and it runs after the file's own hooks, so a teardown
// there gets to keep only the parts that undo something: `unstubAllGlobals()`
// where a global really is stubbed, `useRealTimers()`, `localStorage.clear()`, a
// document selection. design/test-suite-cost.md has the measured flake rates.
