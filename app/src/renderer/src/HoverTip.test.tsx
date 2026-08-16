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
