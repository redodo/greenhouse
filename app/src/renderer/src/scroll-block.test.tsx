// useBackdropScrollBlock closes the scroll routes through an overlay's
// backdrop (wheel, touch drag, scroll keys), so a backdrop mounted inside a
// scrollable pane (the file-rail sheet, the activity sheet, a confirm in the
// request pane) stops the pane behind it from moving. Scrolling stays live
// inside `allow` (the overlay's own scroller), in text fields, and for Space
// on a button, where the key activates rather than scrolls.
import React, { useRef } from 'react';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { useBackdropScrollBlock } from './scroll-block';

function Harness({ allow }: { allow?: string }): React.ReactElement {
  const ref = useRef<HTMLDivElement | null>(null);
  useBackdropScrollBlock(ref, allow);
  return (
    <div ref={ref} data-testid="backdrop">
      <aside className="own-scroller">
        <button>row</button>
      </aside>
      <div className="panel">
        <input placeholder="name" />
        <button>Cancel</button>
      </div>
    </div>
  );
}

const dispatch = (el: Element, ev: Event): boolean => {
  el.dispatchEvent(ev);
  return ev.defaultPrevented;
};
const wheel = (): WheelEvent => new WheelEvent('wheel', { bubbles: true, cancelable: true });
const key = (k: string): KeyboardEvent =>
  new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });

describe('useBackdropScrollBlock', () => {
  it('blocks wheel over the scrim and the panel, but not over the allowed scroller', () => {
    const { getByTestId, container } = render(<Harness allow=".own-scroller" />);
    expect(dispatch(getByTestId('backdrop'), wheel())).toBe(true);
    expect(dispatch(container.querySelector('.panel')!, wheel())).toBe(true);
    expect(dispatch(container.querySelector('.own-scroller')!, wheel())).toBe(false);
  });

  it('blocks every wheel when nothing inside scrolls (no allow)', () => {
    const { container } = render(<Harness />);
    expect(dispatch(container.querySelector('.own-scroller')!, wheel())).toBe(true);
  });

  it('blocks the scroll keys on the backdrop, which is where the focus sits', () => {
    const { getByTestId } = render(<Harness allow=".own-scroller" />);
    for (const k of [' ', 'PageDown', 'PageUp', 'Home', 'End', 'ArrowDown']) {
      expect(dispatch(getByTestId('backdrop'), key(k))).toBe(true);
    }
    expect(dispatch(getByTestId('backdrop'), key('Enter'))).toBe(false);
  });

  it('only exempts an allowed scroller inside the backdrop itself', () => {
    // An overlay stacked on a modal has that modal's card among its DOM
    // ancestors. `closest(allow)` matching it must not exempt the press: the
    // card behind is exactly the pane the block protects.
    function Nested(): React.ReactElement {
      const ref = useRef<HTMLDivElement | null>(null);
      useBackdropScrollBlock(ref, '.own-scroller');
      return (
        <div className="own-scroller" data-testid="outer">
          <div ref={ref} data-testid="backdrop">
            <div className="panel">inner overlay</div>
          </div>
        </div>
      );
    }
    const { getByTestId } = render(<Nested />);
    expect(dispatch(getByTestId('backdrop'), wheel())).toBe(true);
  });

  it('leaves keys alone where they mean something else', () => {
    const { container } = render(<Harness allow=".own-scroller" />);
    // caret movement in a text field
    expect(dispatch(container.querySelector('input')!, key('ArrowDown'))).toBe(false);
    // Space activating a button
    expect(dispatch(container.querySelector('.panel button')!, key(' '))).toBe(false);
    // …but PageDown on that same button would only scroll, so it is blocked
    expect(dispatch(container.querySelector('.panel button')!, key('PageDown'))).toBe(true);
    // and anything inside the allowed scroller keeps its native scrolling
    expect(dispatch(container.querySelector('.own-scroller button')!, key('ArrowDown'))).toBe(false);
  });
});
