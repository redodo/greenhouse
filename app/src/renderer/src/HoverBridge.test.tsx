import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import UsageBars from './UsageBars';

// The rail popovers sit in a gap beside their trigger, so the pointer has to be
// allowed to travel across that gap without the popover closing under it — see
// hover-bridge.ts. jsdom lays nothing out, so both rects are stubbed to the
// geometry the real rail has: a 40px-wide rail item with the 280px popover 8px
// to its right.
const RAIL = { left: 0, top: 100, right: 40, bottom: 140, width: 40, height: 40, x: 0, y: 100 };
const POPOVER = { left: 48, top: 80, right: 328, bottom: 300, width: 280, height: 220, x: 48, y: 80 };

function stub(el: Element, r: typeof RAIL) {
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
  stub(widget(), RAIL);
  await userEvent.hover(widget());
  expect(popover()).toBeInTheDocument();
  stub(popover()!, POPOVER);
  // Left the rail item at its right edge, heading for the popover.
  fireEvent.mouseLeave(widget(), { clientX: 40, clientY: 120 });
}

describe('rail popover hover bridge', () => {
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

    fireEvent.mouseMove(window, { clientX: 44, clientY: 122 });
    expect(popover()).toBeInTheDocument();

    // ...and the popover's own mouseenter takes over from there.
    fireEvent.mouseEnter(popover()!);
    fireEvent.mouseMove(window, { clientX: 200, clientY: 250 });
    expect(popover()).toBeInTheDocument();
  });

  it('closes at once when the pointer moves somewhere the popover is not', async () => {
    await openThenLeave();

    // Straight down the rail: past the popover's edge, but nowhere near it.
    fireEvent.mouseMove(window, { clientX: 44, clientY: 420 });
    expect(popover()).not.toBeInTheDocument();
  });

  it('closes a pointer parked in the gap rather than hanging open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openThenLeave();

    fireEvent.mouseMove(window, { clientX: 44, clientY: 122 });
    expect(popover()).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(popover()).not.toBeInTheDocument();
  });
});
