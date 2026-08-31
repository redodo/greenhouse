// Sending a message from a conversation scrolled back into its history brings
// the pane to the foot, so the message just sent (and the answer to it) is what
// is on screen.
//
// Two things about that are easy to break and are pinned here. The message is
// not in the DOM when the send resolves. It arrives with the conversation
// reload a moment later, so the pane keeps going to the end of its content for
// a short window rather than being positioned once. And the scroll
// RequestDetail performs itself must not be recorded as the human scrolling,
// or it would overwrite the offset remembered for the request.
//
// jsdom does layout-free rendering, so the scroller is modelled the same way
// ScrollRestore.test.tsx models it: a viewport, a content height the test
// grows, and a scrollTop that clamps.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RequestDetail from './RequestDetail';
import { makeTask } from './test-fixtures';
import { flushComposerDrafts } from './composer-draft';

const VIEWPORT = 800;
const isScroller = (el: Element): boolean => el.classList?.contains('detail');

let content = 0; // scrollHeight
let top = 0; // scrollTop
let scrollPending = false;
let resized = false;

const rafQueue: FrameRequestCallback[] = [];
const observers: { cb: ResizeObserverCallback; targets: Element[] }[] = [];

const scrollerEl = (): HTMLElement => document.querySelector('.detail') as HTMLElement;
const bottom = (): number => Math.max(0, content - VIEWPORT);

// One rendered frame, in the browser's own order: scroll events first, then
// the animation-frame callbacks, then the resize observations.
function frame(grow?: number): void {
  if (grow != null) {
    content = grow;
    resized = true;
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

function humanScrollTo(px: number): void {
  top = Math.max(0, Math.min(px, bottom()));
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
      const next = Math.max(0, Math.min(v, bottom()));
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
    getConversation: vi.fn().mockResolvedValue({ messages: [], widgets: [], suggestions: [] }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
    getConfig: vi.fn().mockResolvedValue({ accounts: [], settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    sendMessage: vi.fn().mockResolvedValue(undefined),
    saveTaskScroll: vi.fn().mockResolvedValue(undefined),
    markTaskRead: vi.fn().mockResolvedValue(undefined),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get: (target, prop: string) => target[prop] ?? vi.fn().mockResolvedValue(undefined),
  });
  return api;
}

const box = (): HTMLElement => document.querySelector('.convo-composer .rich-input') as HTMLElement;

async function open(id: string): Promise<void> {
  render(
    <div className="detail">
      <RequestDetail
        key={id}
        task={makeTask({ id, lifecycle: 'WORKING', run_state: 'running', head_commit: null })}
      />
    </div>,
  );
  await screen.findByLabelText(/Message the agent/);
  frame();
}

async function sendAMessage(): Promise<void> {
  await userEvent.type(box(), 'try the other flag');
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));
}

describe('sending a message scrolls the conversation to the latest', () => {
  beforeEach(() => {
    content = 7289;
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
    delete (window as any).api;
    flushComposerDrafts();
    localStorage.clear();
  });

  it('goes to the foot of the pane, and follows the sent message rendering into it', async () => {
    installApi();
    await open('s1');
    humanScrollTo(1200);

    await sendAMessage();
    expect(top, 'at the end of the content').toBe(6489);

    // The conversation reload renders the message that was just sent.
    frame(7800);
    expect(top, 'and at the end of it once it has grown').toBe(7000);
  });

  it('remembers the foot as this request\u2019s position, not the offset it was sent from', async () => {
    const api = installApi();
    await open('s2');
    humanScrollTo(1200);
    await sendAMessage();
    frame(7800);

    // Past the follow window, which is what records the landing position.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1400));
    });
    expect(api.saveTaskScroll).toHaveBeenLastCalledWith('s2', 7000);

    // Nothing pulls the pane back to where it was before the send when the
    // content next changes size, and nothing keeps pinning it to the end
    // either, now that the window has closed: the pane is anchored where the
    // send left it, like any other position the human is at.
    frame(8200);
    expect(top).toBe(7000);
  });

  it('gives up the foot as soon as the human scrolls somewhere else', async () => {
    installApi();
    await open('s3');
    await sendAMessage();

    humanScrollTo(2000);
    frame(9000); // more content arrives while they read
    expect(top, 'left where they scrolled to').toBe(2000);
  });
});
