import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import UsageBars from './UsageBars';

// The status bar's popovers sit in a gap above their trigger, so the pointer has
// to be allowed to travel across that gap without the popover closing under it.
// See hover-bridge.ts. jsdom lays nothing out, so both rects are stubbed to the
// geometry the real status bar has: a 50px-wide item at the foot of the window
// with the 280px popover 8px above it.
const ITEM = { left: 60, top: 700, right: 110, bottom: 740, width: 50, height: 40, x: 60, y: 700 };
const POPOVER = { left: 60, top: 472, right: 340, bottom: 692, width: 280, height: 220, x: 60, y: 472 };

function stub(el: Element, r: typeof ITEM) {
  el.getBoundingClientRect = () => ({ ...r, toJSON: () => r }) as DOMRect;
}

function widget(): HTMLElement {
  return screen.getByTitle(/^Usage limits/);
}

function popover(): HTMLElement | null {
  return document.querySelector('.usage-popover');
}

async function openThenLeave() {
  render(<UsageBars />);
  await screen.findByText('Usage');
  stub(widget(), ITEM);
  await userEvent.hover(widget());
  expect(popover()).toBeInTheDocument();
  stub(popover()!, POPOVER);
  // Left the item at its top edge, heading up for the popover.
  fireEvent.mouseLeave(widget(), { clientX: 85, clientY: 700 });
}

describe('status bar popover hover bridge', () => {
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

    fireEvent.mouseMove(window, { clientX: 88, clientY: 696 });
    expect(popover()).toBeInTheDocument();

    // ...and the popover's own mouseenter takes over from there.
    fireEvent.mouseEnter(popover()!);
    fireEvent.mouseMove(window, { clientX: 200, clientY: 550 });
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

    // Sideways along the bar: level with the item it just left, and so heading
    // for the item beside it rather than for the popover overhead.
    fireEvent.mouseMove(window, { clientX: 300, clientY: 720 });
    expect(popover()).not.toBeInTheDocument();
  });

  it('closes a pointer parked in the gap rather than hanging open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openThenLeave();

    fireEvent.mouseMove(window, { clientX: 88, clientY: 696 });
    expect(popover()).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(popover()).not.toBeInTheDocument();
  });
});
