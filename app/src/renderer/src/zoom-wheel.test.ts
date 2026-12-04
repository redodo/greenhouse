// Which gesture the window keeps and which it hands to Chromium.
//
// The three shapes below are the real numbers Chromium sends, measured against
// the built app (scripts/screenshot-pinch-zoom.sh drives the same input): a
// mouse notch is deltaY 100 with wheelDelta 120, a touchpad scroll is a small
// delta with a wheelDelta 1.2x it, and a pinch update is a fraction of a pixel
// with wheelDelta pinned to one tick (wheel-device.ts's isPinch).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdDrawingInput } from './drawing-input';
import { installShiftWheelScroll } from './shift-wheel-scroll';
import { installZoomWheel } from './zoom-wheel';

let zoomBy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  zoomBy = vi.fn();
  (window as unknown as { api: Partial<Window['api']> }).api = { zoomBy, suspendZoom: vi.fn() };
});
afterEach(() => {
  delete (window as unknown as { api?: unknown }).api;
});

// One wheel event of a given shape, dispatched at the window the same way
// Chromium delivers it. `wheelDeltaY` is Chromium's own legacy field, absent
// from jsdom's WheelEvent, so it is attached here.
function wheel(init: WheelEventInit & { wheelDeltaY?: number }): WheelEvent {
  const { wheelDeltaY, ...rest } = init;
  const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...rest });
  if (wheelDeltaY !== undefined) Object.defineProperty(e, 'wheelDeltaY', { value: wheelDeltaY });
  window.dispatchEvent(e);
  return e;
}

const mouseNotch = (): WheelEvent => wheel({ deltaY: -100, wheelDeltaY: 120, ctrlKey: true });
const touchpadScroll = (): WheelEvent => wheel({ deltaY: -12.5, wheelDeltaY: 15, ctrlKey: true });
const pinchUpdate = (): WheelEvent => wheel({ deltaY: -1.66, wheelDeltaY: 120, ctrlKey: true });

describe('ctrl+wheel', () => {
  installZoomWheel(); // once per window at startup, as main.tsx does

  it('zooms the window on a mouse notch', () => {
    const e = mouseNotch();
    expect(zoomBy).toHaveBeenCalledWith(0.5);
    expect(e.defaultPrevented).toBe(true);
  });

  it('zooms it proportionally on a ctrl-held touchpad scroll', () => {
    const e = touchpadScroll();
    expect(zoomBy).toHaveBeenCalledWith(0.0625);
    expect(e.defaultPrevented).toBe(true);
  });

  // The point of the feature: Chromium only magnifies the window if the page
  // leaves its synthetic ctrl+wheel alone, so a pinch must pass through
  // untouched and must not also move the (reflowing) window zoom.
  it('leaves a touchpad pinch to Chromium, and stays put itself', () => {
    const e = pinchUpdate();
    expect(zoomBy).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it('leaves the delta-less event that ends a pinch alone as well', () => {
    const e = wheel({ deltaY: 0, wheelDeltaY: 0, ctrlKey: true });
    expect(zoomBy).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it('holds even the pinch back while a drawing is open: it zooms its own canvas', () => {
    const release = holdDrawingInput();
    try {
      const e = pinchUpdate();
      expect(zoomBy).not.toHaveBeenCalled();
      expect(e.defaultPrevented).toBe(true);
    } finally {
      release();
    }
  });
});

describe('shift-scrolling while pinch-zoomed', () => {
  installShiftWheelScroll();

  // A horizontal scroller under the pointer, so the handler has something to
  // move if it decides to: shift-wheel-scroll.ts applies the delta to the
  // nearest horizontally scrollable ancestor and only takes the event when it
  // finds one.
  function scroller(): HTMLElement {
    const el = document.createElement('div');
    el.style.overflowX = 'scroll';
    Object.defineProperty(el, 'scrollWidth', { value: 900, configurable: true });
    Object.defineProperty(el, 'clientWidth', { value: 300, configurable: true });
    document.body.append(el);
    return el;
  }
  const pinchZoom = (scale: number): void => {
    Object.defineProperty(window, 'visualViewport', { value: { scale }, configurable: true });
  };

  afterEach(() => {
    document.body.innerHTML = '';
    pinchZoom(1);
  });

  it('applies a shift scroll itself', () => {
    pinchZoom(1);
    const el = scroller();
    const e = new WheelEvent('wheel', { deltaY: 24.5, shiftKey: true, bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(el.scrollLeft).toBe(24.5);
  });

  it('stands down while zoomed, so the gesture can pan the magnified view', () => {
    pinchZoom(2);
    const el = scroller();
    const e = new WheelEvent('wheel', { deltaY: 24.5, shiftKey: true, bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(el.scrollLeft).toBe(0);
  });
});
