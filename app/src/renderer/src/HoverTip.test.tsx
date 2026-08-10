import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import React from 'react';
import { HOVER_TIP_DELAY, useHoverTip } from './hover-tip';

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
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('appears only after the pointer has rested for the delay', () => {
    const { getByTestId } = render(<Trigger />);
    fireEvent.mouseEnter(getByTestId('add'));

    advance(HOVER_TIP_DELAY - 50);
    expect(tipText()).toBe(null);

    advance(50);
    expect(tipText()).toBe('Add project');
  });

  it('takes the delay it is given', () => {
    const { getByTestId } = render(<Trigger delay={900} />);
    fireEvent.mouseEnter(getByTestId('add'));

    advance(HOVER_TIP_DELAY + 10);
    expect(tipText()).toBe(null);

    advance(900);
    expect(tipText()).toBe('Add project');
  });

  it('never appears for a pointer that passes through, and leaves on the way out', () => {
    const { getByTestId } = render(<Trigger />);
    const btn = getByTestId('add');

    fireEvent.mouseEnter(btn);
    advance(100);
    fireEvent.mouseLeave(btn);
    advance(HOVER_TIP_DELAY * 2);
    expect(tipText()).toBe(null);

    fireEvent.mouseEnter(btn);
    advance(HOVER_TIP_DELAY);
    expect(tipText()).toBe('Add project');
    fireEvent.mouseLeave(btn);
    expect(tipText()).toBe(null);
  });

  it('is dismissed by the click it explains, so it cannot hang over what opens', () => {
    const { getByTestId } = render(<Trigger />);
    fireEvent.mouseEnter(getByTestId('add'));
    advance(HOVER_TIP_DELAY);
    expect(tipText()).toBe('Add project');

    fireEvent.click(getByTestId('add'));
    expect(tipText()).toBe(null);
  });

  it('drops a pending tip when the control unmounts', () => {
    const { getByTestId, unmount } = render(<Trigger />);
    fireEvent.mouseEnter(getByTestId('add'));
    advance(100);
    unmount();
    advance(HOVER_TIP_DELAY * 2);
    expect(tipText()).toBe(null);
  });
});
