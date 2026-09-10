// Reopening a request puts each of its tabs back where it was left. Every tab
// scrolls in a box of its own (tab-body.tsx) that mounts with the tab, so the
// offset is per tab: the conversation stays where it was read to while the diff
// is scrolled, each is stored on its own column of the task row, and each comes
// back on the next visit, in this session or after a restart.
//
// The part that keeps breaking is that the box is still *filling* when that
// happens: the conversation arrives over IPC after mount, and its screenshots
// measure later still, so the remembered offset is re-applied on every content
// resize until it sticks (the ResizeObserver in RequestDetail.tsx).
//
// What's pinned here is the bookkeeping around that re-chase. A restore the
// scroller has no room for yet lands clamped and dispatches a 'scroll' event
// reporting the clamped position, and reading that as a human scroll replaced
// the offset being chased with the one reachable so far: the pane settled short
// of where it was left, and the shortfall was saved onto the row (measured on a
// seeded 26-message conversation: left at 3893, reopened at 3267, and the row's
// offset rewritten to 3267 with the wheel untouched).
//
// The content also gets shorter, when a turn ends and folds its activity peek
// box away, and the same re-chase is what has to notice: this box does not clamp
// its own offset the way a natively scrolled one does, because its overlay
// scrollbars hold its scrollHeight at wherever it already is.
//
// jsdom does layout-free rendering, so the scroller is modelled here: a
// viewport, a content height the test sets, and per box a scrollTop that clamps
// to what that box can reach and defers its 'scroll' event to the next frame,
// the way a real one does. Per box, because a tab switch mounts a fresh box that
// starts at 0.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import RequestDetail from './RequestDetail';
import type { DiffFile, Task } from './env';
import { makeCommit, makeReviewOf, makeTask, stubLineMap } from './test-fixtures';

const VIEWPORT = 800;
const isScroller = (el: Element): boolean => el.classList?.contains('tab-body');

let content = 0; // scrollHeight, of whichever box is mounted
const tops = new WeakMap<Element, number>(); // scrollTop, per box
let scrollPending: Element | null = null; // the box whose 'scroll' event is due
let resized = false;

/** What the content lets the box scroll to, ignoring its scrollbars. */
const endOfContent = (): number => Math.max(0, content - VIEWPORT);

// The box's own limit, which is not that: its two overlay scrollbar elements
// hold its scrollHeight at the offset it is already at, so an offset stays
// reachable after the content under it has gone (overlay-scrollbars.ts). Which
// is why a shrink needs the clamp mocked below. Nothing about the box brings it
// back by itself.
const reachable = (el: Element): number => Math.max(endOfContent(), tops.get(el) ?? 0);

// The pane asks for that clamp from its content observer, and this is what the
// real one does to a box sitting past the end of its content: untranslate the
// pair, at which point the browser's own arithmetic brings the offset back and
// dispatches the 'scroll' event that reports it.
vi.mock('./overlay-scrollbars', () => ({
  clampScrollerToContent: (el?: HTMLElement | null): void => {
    if (!el || !isScroller(el) || (tops.get(el) ?? 0) <= endOfContent()) return;
    tops.set(el, endOfContent());
    scrollPending = el;
  },
}));

// The frame loop, in the browser's own order: 'scroll' events first, then the
// animation-frame callbacks, then the resize observations.
const rafQueue: FrameRequestCallback[] = [];
const observers: { cb: ResizeObserverCallback; targets: Element[] }[] = [];

function scrollerEl(): HTMLElement {
  return document.querySelector('.tab-body') as HTMLElement;
}
const topOf = (el: Element): number => tops.get(el) ?? 0;
/** The mounted box's offset. */
const top = (): number => topOf(scrollerEl());
const clamp = (v: number, el: Element = scrollerEl()): number => Math.max(0, Math.min(v, reachable(el)));

// One rendered frame. `size` sets the new content height first, which is what a
// conversation arriving (or a screenshot measuring, or an activity peek box
// collapsing) does to the box. Nothing is clamped here: the box keeps the offset
// it has whichever way its content went, and only the observed clamp above
// brings it back.
function frame(size?: number): void {
  if (size != null) {
    content = size;
    resized = true;
  }
  act(() => {
    if (scrollPending) {
      const el = scrollPending;
      scrollPending = null;
      el.dispatchEvent(new Event('scroll'));
    }
    rafQueue.splice(0).forEach((cb) => cb(0));
    if (resized) {
      resized = false;
      const contentEl = document.querySelector('.tab-body > .tab-content');
      for (const o of observers) {
        if (o.targets.some((t) => t === contentEl)) o.cb([], null as never);
      }
    }
  });
}

// The human's own scroll: the position changes and the event follows, with no
// write of ours behind it.
function humanScrollTo(px: number): void {
  const el = scrollerEl();
  tops.set(el, clamp(px));
  scrollPending = el;
  frame();
}

function installScroller(): void {
  const define = (prop: string, desc: PropertyDescriptor): void => {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, ...desc });
  };
  define('scrollHeight', {
    // Not the content's height: what the box reports while its scrollbars hold
    // the end of its overflow at the offset it is at (see `reachable`).
    get(this: HTMLElement) {
      return isScroller(this) ? reachable(this) + VIEWPORT : 0;
    },
  });
  define('clientHeight', {
    get(this: HTMLElement) {
      return isScroller(this) ? VIEWPORT : 0;
    },
  });
  define('scrollTop', {
    get(this: HTMLElement) {
      return isScroller(this) ? topOf(this) : 0;
    },
    set(this: HTMLElement, v: number) {
      if (!isScroller(this)) return;
      const next = clamp(v, this);
      if (next === topOf(this)) return;
      tops.set(this, next);
      scrollPending = this; // dispatched on the next frame, like a real scroller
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

// One changed file and one commit, so the request has a Files changed tab to
// switch to and something on it to find.
const FILE: DiffFile = {
  path: 'src/foo.ts',
  oldPath: null,
  status: 'modified',
  hunks: [
    {
      oldStart: 1,
      oldCount: 1,
      newStart: 1,
      newCount: 2,
      header: '',
      lines: [
        { type: 'context', oldNo: 1, newNo: 1, text: 'const a = 1;' },
        { type: 'add', oldNo: null, newNo: 2, text: 'const b = 2;' },
      ],
    },
  ],
};

function installApi(): Record<string, ReturnType<typeof vi.fn>> {
  const api: Record<string, ReturnType<typeof vi.fn>> = {
    getConversation: vi.fn().mockResolvedValue({ messages: [], suggestions: [] }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
    // The review tabs prefetch alongside the conversation.
    getReview: vi.fn().mockResolvedValue(makeReviewOf([FILE], { commits: [makeCommit()] })),
    getDiff: vi.fn().mockResolvedValue({ files: [FILE] }),
    headLineMap: vi.fn(stubLineMap),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    listSideQuestions: vi.fn().mockResolvedValue([]),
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
// box holds little more than a loading line, the conversation being still in
// flight.
async function open(id: string, row: Partial<Task>, initial: number): Promise<void> {
  content = initial;
  render(
    <div className="detail">
      <RequestDetail key={id} task={makeTask({ id, lifecycle: 'WORKING', ...row })} />
    </div>,
  );
  await screen.findByText('demo');
  frame(); // the mount restore's own event, and the frame that arms onScroll
}

async function showTab(label: RegExp): Promise<void> {
  await act(async () => {
    screen.getByRole('button', { name: label }).click();
  });
}

describe('a request comes back where it was left', () => {
  beforeEach(() => {
    content = 0;
    scrollPending = null;
    resized = false;
    rafQueue.length = 0;
    observers.length = 0;
    installScroller();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('keeps chasing the remembered offset through a conversation that fills in stages', async () => {
    installApi();
    await open('t1', { conversation_scroll_top: 3893 }, 900);

    // The conversation arrives: room for 2600, still short of 3893 because none
    // of its screenshots have measured yet, so the re-chase lands clamped.
    frame(3400);
    expect(top(), 'clamped as far as the half-filled box allows').toBe(2600);
    frame(); // the clamped write's own 'scroll' event

    // The screenshots measure and the box reaches its real height.
    frame(7289);
    expect(top(), 'back where the human left it, not where the clamp landed').toBe(3893);
  });

  it('comes back off the end when the conversation gets shorter under it', async () => {
    installApi();
    await open('t5', { conversation_scroll_top: 1200 }, 5000);
    expect(top()).toBe(1200);

    // A turn ends and its activity peek box collapses, taking 4000px of
    // conversation with it. The box is left 1000px past everything there is to
    // read, which is where the reply box stopped reaching the foot of the pane:
    // it is sticky at the bottom of this box, and being scrolled past its own
    // content leaves it that far above the pane's bottom edge.
    frame(1000);
    expect(top(), 'at the end of what is left, not past it').toBe(200);
    frame();
    expect(top(), 'and it stays there').toBe(200);
  });

  it('leaves the row’s stored offset alone when only the box moved', async () => {
    const api = installApi();
    await open('t2', { conversation_scroll_top: 3893 }, 900);
    frame(3400);
    frame();
    frame(7289);
    await new Promise((r) => setTimeout(r, 600)); // past the save debounce

    expect(api.saveTaskScroll, 'nothing to persist: the human never scrolled').not.toHaveBeenCalled();
  });

  it('still records where the human scrolls to, and stops chasing the old offset', async () => {
    const api = installApi();
    await open('t3', { conversation_scroll_top: 3893 }, 7289);
    expect(top()).toBe(3893);

    humanScrollTo(1200);
    frame(9000); // more content arrives while they read
    expect(top(), 'left where they scrolled to').toBe(1200);
    await new Promise((r) => setTimeout(r, 600));
    expect(api.saveTaskScroll).toHaveBeenCalledWith('t3', 'conversation', 1200);
  });

  it('keeps each tab at an offset of its own, stored on a column of its own', async () => {
    const api = installApi();
    await open(
      't4',
      { lifecycle: 'AWAITING_REVIEW', head_commit: 'abc1234', conversation_scroll_top: 1200, files_scroll_top: 6000 },
      9000,
    );
    expect(top(), 'the conversation where it was left').toBe(1200);

    // Files changed mounts a box of its own, at the offset stored for it rather
    // than the conversation's.
    await showTab(/Files changed/);
    await screen.findByText('src/foo.ts');
    frame(9000); // the diff measures
    expect(top(), 'the diff where it was left').toBe(6000);

    humanScrollTo(6500);
    await new Promise((r) => setTimeout(r, 600));
    expect(api.saveTaskScroll).toHaveBeenLastCalledWith('t4', 'files', 6500);

    // Back and forth: each tab comes back to its own offset, and the diff's is
    // the one the human scrolled to, not the one that was stored.
    await showTab(/Conversation/);
    frame(9000);
    expect(top(), 'the conversation untouched by the diff being scrolled').toBe(1200);
    await showTab(/Files changed/);
    await screen.findByText('src/foo.ts');
    frame(9000);
    expect(top(), 'the diff where the human scrolled it to').toBe(6500);
    expect(api.saveTaskScroll, 'nothing about the conversation was ever saved').not.toHaveBeenCalledWith(
      't4',
      'conversation',
      expect.anything(),
    );
  });
});
