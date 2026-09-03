import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import React from 'react';
import { useHoverTip } from './hover-tip';

// The nav rail's Add project button in miniature: an icon-only control whose
// tip is what names it.
function Trigger({ delay }: { delay?: number }): React.JSX.Element {
  const tip = useHoverTip('Add project', delay === undefined ? undefined : { delay });
  return (
    <button data-testid="add" {...tip.triggerProps} onClick={tip.hide}>
      +{tip.tip}
    </button>
  );
}

const tipText = (): string | null => document.querySelector('.hover-tip')?.textContent ?? null;
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe('hover tip', () => {
  // The "did the human just tab here" window is module state, so each test runs
  // on a clock well past the previous one's presses.
  let clock = Date.now();
  beforeEach(() => {
    vi.useFakeTimers();
    clock += 60_000;
    vi.setSystemTime(clock);
  });
  afterEach(() => vi.useRealTimers());

  it('appears the moment the pointer arrives', () => {
    const { getByTestId } = render(<Trigger />);
    fireEvent.mouseEnter(getByTestId('add'));

    // No timer to run out: the default delay is instant.
    expect(tipText()).toBe('Add project');
  });

  it('takes the delay it is given', () => {
    const { getByTestId } = render(<Trigger delay={900} />);
    fireEvent.mouseEnter(getByTestId('add'));

    advance(100);
    expect(tipText()).toBe(null);

    advance(900);
    expect(tipText()).toBe('Add project');
  });

  it('leaves on the way out, pending or shown', () => {
    const { getByTestId } = render(<Trigger delay={900} />);
    const btn = getByTestId('add');

    fireEvent.mouseEnter(btn);
    advance(100);
    fireEvent.mouseLeave(btn);
    advance(900 * 2);
    expect(tipText()).toBe(null);

    fireEvent.mouseEnter(btn);
    advance(900);
    expect(tipText()).toBe('Add project');
    fireEvent.mouseLeave(btn);
    expect(tipText()).toBe(null);
  });

  it('is dismissed by the click it explains, so it cannot hang over what opens', () => {
    const { getByTestId } = render(<Trigger />);
    fireEvent.mouseEnter(getByTestId('add'));
    expect(tipText()).toBe('Add project');

    fireEvent.click(getByTestId('add'));
    expect(tipText()).toBe(null);
  });

  it('drops a pending tip when the control unmounts', () => {
    const { getByTestId, unmount } = render(<Trigger delay={900} />);
    fireEvent.mouseEnter(getByTestId('add'));
    advance(100);
    unmount();
    advance(900 * 2);
    expect(tipText()).toBe(null);
  });

  // The Config button's bug: it opens the Configuration modal, and closing that
  // hands the focus back to the button (Backdrop, overlay-escape.ts). The
  // pointer is long gone by then, so that focus is no reason to show the tip.
  it('stays away for a focus handed back by a closing modal', () => {
    const { getByTestId } = render(<Trigger />);
    fireEvent.focus(getByTestId('add'));
    expect(tipText()).toBe(null);
  });

  it('still appears for a focus the human tabbed onto', () => {
    const { getByTestId } = render(<Trigger />);
    fireEvent.keyDown(document.body, { key: 'Tab' });
    fireEvent.focus(getByTestId('add'));
    expect(tipText()).toBe('Add project');
  });

  // The Escape that closes a modal is a keypress too, so it has to be the wrong
  // kind of press: only the ones that move the focus around count.
  it('stays away for a focus that follows an Escape', () => {
    const { getByTestId } = render(<Trigger />);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.focus(getByTestId('add'));
    expect(tipText()).toBe(null);
  });
});

// ---------------------------------------------------------------------------
// The window's edges. jsdom lays nothing out, so both the control and the card
// are given their geometry here: the control's rect as the test states it, and
// the card's as the browser would paint it, which is the `left`/`top` the hook
// wrote with the placement's own CSS transform applied (a centered `below` chip
// is pulled half its width back over the point it is given, styles.css's
// .hover-tip-center).
type Box = { left: number; top: number; width: number; height: number };

const rect = ({ left, top, width, height }: Box): DOMRect =>
  ({
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  }) as DOMRect;

function stubLayout(trigger: Box, card: { width: number; height: number }): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (!this.classList.contains('hover-tip')) return rect(trigger);
    return rect({
      left: parseFloat(this.style.left) - card.width / 2,
      top: parseFloat(this.style.top),
      ...card,
    });
  });
}

const cardBox = (): DOMRect => document.querySelector<HTMLElement>('.hover-tip')!.getBoundingClientRect();

// The title bar's Back button and the status bar's Config button, both of which
// used to have their tip cut off by a window edge.
function Centered(): React.JSX.Element {
  const tip = useHoverTip('Back (Alt+←)', { placement: 'below', align: 'center' });
  return (
    <button data-testid="btn" {...tip.triggerProps}>
      ←{tip.tip}
    </button>
  );
}

describe('hover tip placement', () => {
  const size = (width: number, height: number): void => {
    for (const [k, v] of Object.entries({ innerWidth: width, innerHeight: height }))
      Object.defineProperty(window, k, { value: v, configurable: true });
  };

  beforeEach(() => size(1000, 800));
  afterEach(() => vi.restoreAllMocks());

  it('moves a chip centered on a control near the left edge back inside the window', () => {
    stubLayout({ left: 12, top: 4, width: 24, height: 24 }, { width: 132, height: 24 });
    const { getByTestId } = render(<Centered />);
    fireEvent.mouseEnter(getByTestId('btn'));

    // Centered on a control 12px from the edge, 66px of the chip would have been
    // off the left of the window. It comes to rest on HOVER_TIP_MARGIN.
    expect(cardBox().left).toBe(4);
    expect(cardBox().right).toBeLessThanOrEqual(1000 - 4);
  });

  it('moves it back from the right edge too', () => {
    stubLayout({ left: 964, top: 4, width: 24, height: 24 }, { width: 132, height: 24 });
    const { getByTestId } = render(<Centered />);
    fireEvent.mouseEnter(getByTestId('btn'));

    expect(cardBox().right).toBe(1000 - 4);
    expect(cardBox().left).toBeGreaterThanOrEqual(4);
  });

  // The Config button's tip: two lines tall, on a control at the foot of the
  // window. Shifting it up would park it over the button it names, so it goes
  // above instead.
  it('puts a card with no room under its control above the control', () => {
    stubLayout({ left: 300, top: 760, width: 24, height: 24 }, { width: 200, height: 44 });
    const { getByTestId } = render(<Centered />);
    fireEvent.mouseEnter(getByTestId('btn'));

    expect(cardBox().bottom).toBeLessThanOrEqual(760);
    expect(cardBox().top).toBeGreaterThanOrEqual(4);
  });

  it('leaves a tip that already fits where the placement put it', () => {
    stubLayout({ left: 500, top: 400, width: 24, height: 24 }, { width: 132, height: 24 });
    const { getByTestId } = render(<Centered />);
    fireEvent.mouseEnter(getByTestId('btn'));

    // Centered under the control: `left` is the control's middle, `top` its
    // bottom plus the 6px gap a `below` tip takes.
    const card = document.querySelector<HTMLElement>('.hover-tip')!;
    expect(card.style.left).toBe('512px');
    expect(card.style.top).toBe('430px');
  });
});
