// Reopening a request puts the conversation back where it was left. The part
// that keeps breaking is that the pane is still *filling* when that happens:
// the conversation arrives over IPC after mount, and its screenshots measure
// later still, so the remembered offset is re-applied on every content resize
// until it sticks (the ResizeObserver in RequestDetail.tsx).
//
// What's pinned here is the bookkeeping around that re-chase. A restore the
// scroller has no room for yet lands clamped and dispatches a 'scroll' event
// reporting the clamped position, and reading that as a human scroll replaced
// the offset being chased with the one reachable so far: the pane settled short
// of where it was left, and the shortfall was saved onto the row (measured on a
// seeded 26-message conversation: left at 3893, reopened at 3267, and the row's
// scroll_top rewritten to 3267 with the wheel untouched).
//
// jsdom does layout-free rendering, so the scroller is modelled here: a
// viewport, a content height the test grows, and a scrollTop that clamps and
// defers its 'scroll' event to the next frame, the way a real one does.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import RequestDetail from './RequestDetail';
import { makeReviewOf, makeTask } from './test-fixtures';

const VIEWPORT = 800;
const isScroller = (el: Element): boolean => el.classList?.contains('detail');

let content = 0; // scrollHeight
let top = 0; // scrollTop
let scrollPending = false;
let resized = false;

// The frame loop, in the browser's own order: 'scroll' events first, then the
// animation-frame callbacks, then the resize observations.
const rafQueue: FrameRequestCallback[] = [];
const observers: { cb: ResizeObserverCallback; targets: Element[] }[] = [];

function scrollerEl(): HTMLElement {
  return document.querySelector('.detail') as HTMLElement;
}

// One rendered frame. `grow` sets the new content height first, which is what a
// conversation arriving (or a screenshot measuring) does to the pane.
function frame(grow?: number): void {
  if (grow != null) {
    content = grow;
    resized = true;
    // A shrinking pane clamps the scroller natively, before anything is observed.
    const max = Math.max(0, content - VIEWPORT);
    if (top > max) {
      top = max;
      scrollPending = true;
    }
  }
  act(() => {
    if (scrollPending) {
      scrollPending = false;
      scrollerEl().dispatchEvent(new Event('scroll'));
    }
    rafQueue.splice(0).forEach((cb) => cb(0));
    if (resized) {
      resized = false;
      const pane = document.querySelector('.detail-pane');
      const sticky = document.querySelector('.detail-sticky');
      for (const o of observers) {
        if (o.targets.some((t) => t === pane || t === sticky)) o.cb([], null as never);
      }
    }
  });
}

// The human's own scroll: the position changes and the event follows, with no
// write of ours behind it.
function humanScrollTo(px: number): void {
  top = Math.max(0, Math.min(px, Math.max(0, content - VIEWPORT)));
  scrollPending = true;
  frame();
}

function installScroller(): void {
  const define = (prop: string, desc: PropertyDescriptor): void => {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, ...desc });
  };
  define('scrollHeight', {
    get(this: HTMLElement) {
      return isScroller(this) ? content : 0;
    },
  });
  define('clientHeight', {
    get(this: HTMLElement) {
      return isScroller(this) ? VIEWPORT : 0;
    },
  });
  define('scrollTop', {
    get(this: HTMLElement) {
      return isScroller(this) ? top : 0;
    },
    set(this: HTMLElement, v: number) {
      if (!isScroller(this)) return;
      const next = Math.max(0, Math.min(v, Math.max(0, content - VIEWPORT)));
      if (next === top) return;
      top = next;
      scrollPending = true; // dispatched on the next frame, like a real scroller
    },
  });
  (globalThis as any).ResizeObserver = class {
    targets: Element[] = [];
    constructor(public cb: ResizeObserverCallback) {
      observers.push(this as never as { cb: ResizeObserverCallback; targets: Element[] });
    }
    observe(el: Element): void {
      this.targets.push(el);
    }
    unobserve(): void {}
    disconnect(): void {
      this.targets = [];
    }
  };
  (globalThis as any).IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => rafQueue.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  Element.prototype.scrollIntoView = vi.fn();
}

function installApi(): Record<string, ReturnType<typeof vi.fn>> {
  const api: Record<string, ReturnType<typeof vi.fn>> = {
    getConversation: vi.fn().mockResolvedValue({ messages: [], previews: [], widgets: [], suggestions: [] }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
    // The review tabs prefetch alongside the conversation; the catch-all below
    // answers undefined, which ReviewView then reads `.task` off.
    getReview: vi.fn().mockResolvedValue(makeReviewOf([])),
    getConfig: vi.fn().mockResolvedValue({ accounts: [], settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    saveTaskScroll: vi.fn().mockResolvedValue(undefined),
    markTaskRead: vi.fn().mockResolvedValue(undefined),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get: (target, prop: string) => target[prop] ?? vi.fn().mockResolvedValue(undefined),
  });
  return api;
}

// Opens the request with `content` px of content already laid out: at mount the
// pane holds little more than its header, the conversation being still in flight.
async function open(id: string, scrollTop: number | null, initial: number): Promise<void> {
  content = initial;
  top = 0;
  render(
    <div className="detail">
      <RequestDetail key={id} task={makeTask({ id, scroll_top: scrollTop, lifecycle: 'WORKING' })} />
    </div>,
  );
  await screen.findByText('demo');
  frame(); // the mount restore's own event, and the frame that arms onScroll
}

describe('a request comes back where it was left', () => {
  beforeEach(() => {
    content = 0;
    top = 0;
    scrollPending = false;
    resized = false;
    rafQueue.length = 0;
    observers.length = 0;
    installScroller();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (window as any).api;
  });

  it('keeps chasing the remembered offset through a conversation that fills in stages', async () => {
    installApi();
    await open('t1', 3893, 900);

    // The conversation arrives: room for 2600, still short of 3893 because none
    // of its screenshots have measured yet, so the re-chase lands clamped.
    frame(3400);
    expect(top, 'clamped as far as the half-filled pane allows').toBe(2600);
    frame(); // the clamped write's own 'scroll' event

    // The screenshots measure and the pane reaches its real height.
    frame(7289);
    expect(top, 'back where the human left it, not where the clamp landed').toBe(3893);
  });

  it('leaves the row’s persisted offset alone when only the pane moved', async () => {
    const api = installApi();
    await open('t2', 3893, 900);
    frame(3400);
    frame();
    frame(7289);
    await new Promise((r) => setTimeout(r, 600)); // past the save debounce

    expect(api.saveTaskScroll, 'nothing to persist: the human never scrolled').not.toHaveBeenCalled();
  });

  it('still records where the human scrolls to, and stops chasing the old offset', async () => {
    const api = installApi();
    await open('t3', 3893, 7289);
    expect(top).toBe(3893);

    humanScrollTo(1200);
    frame(9000); // more content arrives while they read
    expect(top, 'left where they scrolled to').toBe(1200);
    await new Promise((r) => setTimeout(r, 600));
    expect(api.saveTaskScroll).toHaveBeenCalledWith('t3', 1200);
  });
});
