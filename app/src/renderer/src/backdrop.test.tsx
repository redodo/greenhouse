import React, { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import Backdrop from './backdrop';
import { overlayHoldsKeyboard } from './overlay-escape';

// The contract every overlay inherits from Backdrop (design/overlay-focus.md):
// the one that's up holds the focus, answers Escape at its own root, and hands
// the focus back on the way out. Stacked, the innermost one wins — and nothing
// behind it hears the press.
const scrim = (n = 0) => document.querySelectorAll('.modal-backdrop')[n] as HTMLElement;
const press = (key = 'Escape') =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key });

// A window listener stands in for the layer behind: that's how the request
// window, the review and the app's own shortcuts all listen.
function listeningBehind(): { heard: () => number; stop: () => void } {
  let n = 0;
  const onKey = (e: KeyboardEvent): void => void (e.key === 'Escape' && n++);
  window.addEventListener('keydown', onKey);
  return { heard: () => n, stop: () => window.removeEventListener('keydown', onKey) };
}

describe('Backdrop', () => {
  it('takes the focus when it opens and gives it back when it goes', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();

    const { unmount } = render(
      <Backdrop className="modal-backdrop" onEscape={() => {}}>
        <div className="modal">hi</div>
      </Backdrop>,
    );
    expect(document.activeElement).toBe(scrim());

    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('leaves the focus alone when the overlay put it somewhere better', () => {
    render(
      <Backdrop className="modal-backdrop" onEscape={() => {}}>
        <input autoFocus placeholder="name" />
      </Backdrop>,
    );
    expect(document.activeElement).toBe(screen.getByPlaceholderText('name'));
  });

  it('answers Escape itself, and the layer behind never sees it', () => {
    const behind = listeningBehind();
    const onEscape = vi.fn();
    render(
      <Backdrop className="modal-backdrop" onEscape={onEscape}>
        <div className="modal">hi</div>
      </Backdrop>,
    );

    press();
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(behind.heard()).toBe(0);
    behind.stop();
  });

  it('gives Escape to the innermost of two, one layer per press', () => {
    const outer = vi.fn();
    const inner = vi.fn();
    function Two(): React.ReactElement {
      const [nested, setNested] = useState(true);
      return (
        <Backdrop className="modal-backdrop" onEscape={outer}>
          <div className="modal">outer</div>
          {nested && (
            <Backdrop
              className="confirm-backdrop"
              onEscape={() => {
                inner();
                setNested(false);
              }}
            >
              <div className="confirm">inner</div>
            </Backdrop>
          )}
        </Backdrop>
      );
    }
    render(<Two />);
    // The nested one mounted last, so it holds the focus.
    expect(document.activeElement).toBe(document.querySelector('.confirm-backdrop'));

    press();
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();

    // …and with it gone, the focus is back on the one behind, which answers next.
    expect(document.activeElement).toBe(scrim());
    press();
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it('takes neither the focus nor the key without an onEscape (a held peek)', () => {
    const behind = listeningBehind();
    render(
      <Backdrop className="modal-backdrop">
        <div className="modal">peek</div>
      </Backdrop>,
    );
    expect(document.activeElement).not.toBe(scrim());

    press();
    expect(behind.heard()).toBe(1); // straight past it, to the layer behind
    behind.stop();
  });

  it('dismisses on the press it was told to, and not on the other one', () => {
    const onClick = vi.fn();
    const onDown = vi.fn();
    render(
      <>
        <Backdrop className="modal-backdrop" onDismiss={onClick}>
          <div>click</div>
        </Backdrop>
        <Backdrop className="modal-backdrop" dismissOn="mousedown" onDismiss={onDown}>
          <div>mousedown</div>
        </Backdrop>
      </>,
    );

    fireEvent.mouseDown(scrim(0));
    fireEvent.click(scrim(0));
    expect(onClick).toHaveBeenCalledTimes(1);

    fireEvent.mouseDown(scrim(1));
    expect(onDown).toHaveBeenCalledTimes(1);
    fireEvent.click(scrim(1));
    expect(onDown).toHaveBeenCalledTimes(1); // the release isn't a second dismiss
  });
});

// What the page-level shortcut handlers ask before acting on a bare letter:
// the overlay root only stops the keys it answers itself, so 'r'/'j'/'d' and
// the rest still bubble out to the window, and the handlers there have to
// know the press was aimed at an overlay.
describe('overlayHoldsKeyboard', () => {
  it('is true exactly while a focus-holding overlay is up', () => {
    expect(overlayHoldsKeyboard()).toBe(false);
    const { unmount } = render(
      <Backdrop className="modal-backdrop" onEscape={() => {}}>
        <div className="modal">hi</div>
      </Backdrop>,
    );
    expect(overlayHoldsKeyboard()).toBe(true);
    unmount();
    expect(overlayHoldsKeyboard()).toBe(false);
  });

  it('never counts a peek, which holds no focus to begin with', () => {
    render(
      <Backdrop className="modal-backdrop">
        <div className="modal">peek</div>
      </Backdrop>,
    );
    expect(overlayHoldsKeyboard()).toBe(false);
  });

  it('lets go while the overlay plays its exit, like the focus itself', () => {
    const { rerender } = render(
      <Backdrop className="modal-backdrop" onEscape={() => {}}>
        <div className="modal">hi</div>
      </Backdrop>,
    );
    expect(overlayHoldsKeyboard()).toBe(true);
    rerender(
      <Backdrop className="modal-backdrop" closing onEscape={() => {}}>
        <div className="modal">hi</div>
      </Backdrop>,
    );
    expect(overlayHoldsKeyboard()).toBe(false);
  });
});
