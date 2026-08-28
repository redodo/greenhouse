// A confirm dialog blocks the scroll routes to the pane behind it. Most
// confirms are asked from inside the `.detail` scroller and render there
// (not portaled), so before the block a wheel over the scrim or the card, or
// a scroll key pressed with the focus on the autoFocus'd Cancel button,
// scrolled the request pane behind the question.
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import ConfirmDialog from './confirm-dialog';

function renderConfirm(): { backdrop: Element; cancel: HTMLElement } {
  const { container, getByText } = render(
    <div className="detail">
      <ConfirmDialog title="Delete this request?" confirmLabel="Delete" onConfirm={vi.fn()} onCancel={vi.fn()}>
        <p>The container and its branch go with it.</p>
      </ConfirmDialog>
    </div>,
  );
  return {
    backdrop: container.querySelector('.confirm-backdrop')!,
    cancel: getByText('Cancel'),
  };
}

const wheel = (): WheelEvent => new WheelEvent('wheel', { bubbles: true, cancelable: true });
const key = (k: string): KeyboardEvent =>
  new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
const dispatch = (el: Element, ev: Event): boolean => {
  el.dispatchEvent(ev);
  return ev.defaultPrevented;
};

describe('ConfirmDialog scroll blocking', () => {
  it('blocks wheel over the scrim and the card alike: nothing in a confirm scrolls', () => {
    const { backdrop } = renderConfirm();
    expect(dispatch(backdrop, wheel())).toBe(true);
    expect(dispatch(backdrop.querySelector('.confirm')!, wheel())).toBe(true);
  });

  it('blocks the scroll keys on the focused Cancel button, but not its Space activation', () => {
    const { cancel } = renderConfirm();
    expect(document.activeElement).toBe(cancel); // the safe answer holds the focus
    expect(dispatch(cancel, key('PageDown'))).toBe(true);
    expect(dispatch(cancel, key('ArrowDown'))).toBe(true);
    expect(dispatch(cancel, key(' '))).toBe(false);
  });
});
