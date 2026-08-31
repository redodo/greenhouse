// Which element a touchpad scroll moves, given where the pointer was.
//
// A wheel event's target is the innermost node under the pointer, and an inline
// `<svg>` icon puts a non-HTML element there: the asciinema player's
// control-bar buttons hold one each, and the player also draws its block
// characters into an `<svg>` overlay covering the whole recording. The scroller
// the handler moves has to be found from those targets too.
import { afterEach, describe, expect, it } from 'vitest';

import { installTouchpadScroll } from './touchpad-scroll';

installTouchpadScroll(); // once per window at startup, as main.tsx does

// A vertical scroller with real overflow: jsdom lays nothing out, so the two
// measurements the handler compares are defined here.
function scroller(): HTMLElement {
  const el = document.createElement('div');
  el.style.overflowY = 'scroll';
  Object.defineProperty(el, 'scrollHeight', { value: 900, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: 300, configurable: true });
  document.body.append(el);
  return el;
}

// A touchpad scroll, which is what this handler applies by hand: a fine-grained
// delta whose legacy wheelDelta is not a multiple of 120 (wheel-device.ts).
function touchpadWheel(target: Element, init: WheelEventInit = {}): WheelEvent {
  const e = new WheelEvent('wheel', { deltaY: 24.5, bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, 'wheelDeltaY', { value: -29 });
  target.dispatchEvent(e);
  return e;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('touchpad scroll', () => {
  it('scrolls the pane under the pointer', () => {
    const pane = scroller();
    const e = touchpadWheel(pane);
    expect(e.defaultPrevented).toBe(true);
    expect(pane.scrollTop).toBe(24.5);
  });

  it('scrolls it from a target inside an SVG icon, not the unscrollable document', () => {
    const pane = scroller();
    const button = document.createElement('button');
    pane.append(button);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.append(path);
    button.append(svg);

    touchpadWheel(path);
    expect(pane.scrollTop).toBe(24.5);
  });

  it('scrolls it horizontally under shift from inside an SVG icon as well', () => {
    const pane = document.createElement('div');
    pane.style.overflowX = 'scroll';
    Object.defineProperty(pane, 'scrollWidth', { value: 900, configurable: true });
    Object.defineProperty(pane, 'clientWidth', { value: 300, configurable: true });
    document.body.append(pane);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    pane.append(svg);

    touchpadWheel(svg, { shiftKey: true });
    expect(pane.scrollLeft).toBe(24.5);
  });
});
