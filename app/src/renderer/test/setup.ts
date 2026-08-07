import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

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
// button is down (the chalkboard: draw / erase / pan) would be untestable, and
// worse, would look like it passed. MouseEvent carries all of those already.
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
// on the virtual console for every component that paints one — the chalkboard's
// two layers, in any test that renders a project with no request selected. The
// renderer already treats a missing 2D context as "nothing to paint", so answer
// null explicitly and keep the noise out of unrelated tests' output. A test that
// wants to assert on painting can stub this back per-case.
if (typeof HTMLCanvasElement !== 'undefined') {
  HTMLCanvasElement.prototype.getContext = function getContext(): null {
    return null;
  };
}

// Unmount React trees between tests so each case starts from a clean DOM.
afterEach(() => {
  cleanup();
});
