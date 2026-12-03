import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import UsageBars from './UsageBars';

// The title bar's popovers sit in a gap below their trigger, so the pointer has
// to be allowed to travel across that gap without the popover closing under it.
// See hover-bridge.ts. jsdom lays nothing out, so both rects are stubbed to the
// geometry the real title bar has: a 30px-wide button in the strip with the
// 280px popover 8px below it.
const ITEM = { left: 900, top: 6, right: 930, bottom: 28, width: 30, height: 22, x: 900, y: 6 };
const POPOVER = { left: 900, top: 36, right: 1180, bottom: 256, width: 280, height: 220, x: 900, y: 36 };

function stub(el: Element, r: typeof ITEM) {
  el.getBoundingClientRect = () => ({ ...r, toJSON: () => r }) as DOMRect;
}

function widget(): HTMLElement {
  return screen.getByLabelText('Usage limits');
}

function popover(): HTMLElement | null {
  return document.querySelector('.usage-popover');
}

async function openThenLeave() {
  render(<UsageBars />);
  await screen.findByLabelText('Usage limits');
  stub(widget(), ITEM);
  await userEvent.hover(widget());
  expect(popover()).toBeInTheDocument();
  stub(popover()!, POPOVER);
  // Left the button at its bottom edge, heading down for the popover.
  fireEvent.mouseLeave(widget(), { clientX: 915, clientY: 28 });
}

describe('title bar popover hover bridge', () => {
  beforeEach(() => {
    const api = {
      usageStatus: vi
        .fn()
        .mockResolvedValue([{ accountId: 'a1', label: 'Work', fetchedAt: 1, session: null, week: null, error: null }]),
      refreshUsage: vi.fn().mockResolvedValue({ fetchedAt: 2, session: null, week: null, error: null }),
      onEvent: vi.fn().mockReturnValue(() => {}),
    };
    (window as unknown as { api: typeof api }).api = api;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stays open while the pointer crosses the gap towards it', async () => {
    await openThenLeave();

    fireEvent.mouseMove(window, { clientX: 918, clientY: 32 });
    expect(popover()).toBeInTheDocument();

    // ...and the popover's own mouseenter takes over from there.
    fireEvent.mouseEnter(popover()!);
    fireEvent.mouseMove(window, { clientX: 1000, clientY: 150 });
    expect(popover()).toBeInTheDocument();
  });

  // The item's fill says "this popover belongs to me", so it has to survive the
  // pointer arriving in the popover: by then the item is no longer under the
  // pointer, and the `active` class is what keeps the fill lit.
  it('keeps the item highlighted once the pointer is inside the popover', async () => {
    await openThenLeave();

    fireEvent.mouseEnter(popover()!);
    expect(widget().className).toContain('active');
  });

  it('closes at once when the pointer moves somewhere the popover is not', async () => {
    await openThenLeave();

    // Sideways along the strip: level with the button it just left, and so
    // heading for the button beside it rather than for the popover below.
    fireEvent.mouseMove(window, { clientX: 860, clientY: 20 });
    expect(popover()).not.toBeInTheDocument();
  });

  it('closes a pointer parked in the gap rather than hanging open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openThenLeave();

    fireEvent.mouseMove(window, { clientX: 918, clientY: 32 });
    expect(popover()).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(popover()).not.toBeInTheDocument();
  });
});
