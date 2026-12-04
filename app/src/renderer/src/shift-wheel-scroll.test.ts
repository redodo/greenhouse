// Which wheel events the window applies itself and which it leaves to Chromium.
//
// The target is the innermost node under the pointer, and an inline `<svg>`
// icon puts a non-HTML element there: the asciinema player's control-bar
// buttons hold one each, and the player also draws its block characters into an
// `<svg>` overlay covering the whole recording. The scroller the handler moves
// has to be found from those targets too.
import { afterEach, describe, expect, it } from 'vitest';

import { installShiftWheelScroll } from './shift-wheel-scroll';

installShiftWheelScroll(); // once per window at startup, as main.tsx does

// A scroller with real overflow on both axes: jsdom lays nothing out, so the
// measurements the handler compares are defined here.
function scroller(): HTMLElement {
  const el = document.createElement('div');
  el.style.overflowX = 'scroll';
  el.style.overflowY = 'scroll';
  for (const [k, v] of [['scrollHeight', 900], ['clientHeight', 300], ['scrollWidth', 900], ['clientWidth', 300]] as const) {
    Object.defineProperty(el, k, { value: v, configurable: true });
  }
  document.body.append(el);
  return el;
}

// A fine-grained wheel event, the shape a touchpad and a high-resolution mouse
// wheel both send: a fractional delta whose legacy wheelDelta is not a multiple
// of 120.
function fineWheel(target: Element, init: WheelEventInit = {}): WheelEvent {
  const e = new WheelEvent('wheel', { deltaY: 24.5, bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, 'wheelDeltaY', { value: -29 });
  target.dispatchEvent(e);
  return e;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('shift-wheel scroll', () => {
  it('leaves a plain scroll to Chromium, so it keeps the smooth animation', () => {
    const pane = scroller();
    const e = fineWheel(pane);
    expect(e.defaultPrevented).toBe(false);
    expect(pane.scrollTop).toBe(0);
  });

  it('scrolls the pane horizontally under shift', () => {
    const pane = scroller();
    const e = fineWheel(pane, { shiftKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(pane.scrollLeft).toBe(24.5);
    expect(pane.scrollTop).toBe(0);
  });

  it('scrolls it horizontally from a target inside an SVG icon as well', () => {
    const pane = scroller();
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.append(path);
    pane.append(svg);

    fineWheel(path, { shiftKey: true });
    expect(pane.scrollLeft).toBe(24.5);
  });
});
