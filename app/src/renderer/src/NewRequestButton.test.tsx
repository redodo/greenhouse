import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import React, { useState } from 'react';
import { NewRequestButton, pickFit } from './NewRequestButton';

// jsdom lays nothing out, so every width the button reads is stubbed here: the
// head row's own width, the title's (with whatever its ellipsis hides), and the
// three measuring copies'. The button only ever asks for these four numbers, so
// stubbing them is stubbing the layout it would have had.
const RECT = { height: 24, top: 0, left: 0, right: 0, bottom: 24, x: 0, y: 0, toJSON: () => ({}) };
function widthOf(el: Element | null, width: number): void {
  if (el) Object.defineProperty(el, 'getBoundingClientRect', { configurable: true, value: () => ({ ...RECT, width }) });
}
function intProp(el: Element | null, name: 'clientWidth' | 'scrollWidth', value: number): void {
  if (el) Object.defineProperty(el, name, { configurable: true, value });
}

// One button's worth of measurements. `titleWants` is what the project name
// would take with nothing cut off, and the head gives the title whatever the
// button leaves, so the two are stated independently here just as the DOM
// reports them independently.
function layout({ room, titleWants, widths }: { room: number; titleWants: number; widths: [number, number, number] }): void {
  const row = document.querySelector('.side-head');
  const title = document.querySelector('.side-head-title');
  const brand = document.querySelector('.brand');
  intProp(row, 'clientWidth', room);
  // The title takes the room the button doesn't, and its ellipsis hides the
  // rest, which is how the real one behaves and what the button adds back up.
  const shown = Math.min(titleWants, room);
  widthOf(title, shown);
  intProp(brand, 'clientWidth', shown);
  intProp(brand, 'scrollWidth', titleWants);
  const rows = document.querySelectorAll('.new-btn-probe [data-fit]');
  rows.forEach((el, i) => widthOf(el, widths[i]));
}

let observers: (() => void)[] = [];

// The sidebar head in miniature, wired the way App wires it: the row and the
// title reach the button as elements held in state, not as refs.
function Head({ name = 'Greenhouse', onNew = (): void => {}, onNewWindow = (): void => {} }): React.JSX.Element {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const [title, setTitle] = useState<HTMLSpanElement | null>(null);
  return (
    <div className="side-head" ref={setRow}>
      <span className="side-head-title" ref={setTitle}>
        <span className="brand">{name}</span>
      </span>
      <NewRequestButton row={row} title={title} disabled={false} onNew={onNew} onNewWindow={onNewWindow} />
    </div>
  );
}

// Re-run what a real resize would: the sizes change, then the observer fires.
function resize(sizes: { room: number; titleWants: number; widths: [number, number, number] }): void {
  layout(sizes);
  act(() => observers.forEach((cb) => cb()));
}

const button = (): HTMLElement => screen.getByRole('button', { name: 'New request' });
const tipText = (): string | null => document.querySelector('.hover-tip')?.textContent ?? null;

// "New request" / "Request" / icon-only, at the widths the real button measures
// at in the app, so the room each case gives it is a real sidebar width: the
// head's content box is the sidebar minus 33px of padding and border.
const WIDTHS: [number, number, number] = [109, 85, 36];
// A project named "Acme Clients Portal", as wide as its title reads there.
const LONG_NAME = 182;

describe('new request button', () => {
  beforeEach(() => {
    observers = [];
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      constructor(cb: () => void) {
        observers.push(cb);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  });

  describe('picking a label for the room there is', () => {
    const widths = { full: WIDTHS[0], short: WIDTHS[1], icon: WIDTHS[2] };
    const room = (sidebar: number): number => sidebar - 33;

    it('spells it out when the row has the space', () => {
      expect(pickFit({ room: room(440), titleWants: LONG_NAME, gap: 8, widths })).toBe('full');
    });

    it('shortens it when the title has taken most of the row', () => {
      expect(pickFit({ room: room(320), titleWants: LONG_NAME, gap: 8, widths })).toBe('short');
    });

    it('keeps only the icon when even the short label is too wide', () => {
      expect(pickFit({ room: room(260), titleWants: LONG_NAME, gap: 8, widths })).toBe('icon');
    });

    it('never lets one long project name claim more than two thirds of the row', () => {
      // A name that wants the whole sidebar and then some: it is ellipsizing
      // either way, so past two thirds it stops counting against the button.
      // Otherwise it would hold the button at its icon however wide the sidebar
      // was dragged.
      expect(pickFit({ room: room(440), titleWants: 900, gap: 8, widths })).toBe('full');
      expect(pickFit({ room: room(360), titleWants: 900, gap: 8, widths })).toBe('short');
      expect(pickFit({ room: room(260), titleWants: 900, gap: 8, widths })).toBe('icon');
    });

    it('counts the gap between the two as space it cannot have', () => {
      expect(pickFit({ room: 291, titleWants: LONG_NAME, gap: 0, widths })).toBe('full');
      expect(pickFit({ room: 291, titleWants: LONG_NAME, gap: 8, widths })).toBe('short');
    });

    it('holds the label it has when the row lands exactly on its width', () => {
      // Exactly enough room for "New request" and not a pixel more: a button
      // already wearing it keeps it, one that isn't needs the room to be
      // genuinely there before it grows into it (GROW_MARGIN).
      const edge = { room: 299, titleWants: LONG_NAME, gap: 8, widths };
      expect(pickFit({ ...edge, current: 'full' })).toBe('full');
      expect(pickFit({ ...edge, current: 'short' })).toBe('short');
    });
  });

  it('steps its label down as the sidebar narrows, and back up as it widens', () => {
    render(<Head />);

    resize({ room: 407, titleWants: LONG_NAME, widths: WIDTHS });
    expect(button()).toHaveTextContent('New request');

    resize({ room: 287, titleWants: LONG_NAME, widths: WIDTHS });
    expect(button()).toHaveTextContent('Request');
    expect(button()).not.toHaveTextContent('New request');

    resize({ room: 227, titleWants: LONG_NAME, widths: WIDTHS });
    expect(button().textContent).toBe('');

    // And all the way back: the title's own width is read past its ellipsis, so
    // widening the row finds the same numbers it narrowed through.
    resize({ room: 407, titleWants: LONG_NAME, widths: WIDTHS });
    expect(button()).toHaveTextContent('New request');
  });

  it('is still named when it is down to its icon, by a tooltip rather than a title', () => {
    render(<Head />);
    resize({ room: 227, titleWants: LONG_NAME, widths: WIDTHS });

    const btn = button(); // i.e. the accessible name survives losing the label
    expect(btn).not.toHaveAttribute('title');
    expect(btn.querySelector('svg')).not.toBeNull();

    fireEvent.mouseEnter(btn);
    expect(tipText()).toBe('New request');
    fireEvent.mouseLeave(btn);
    expect(tipText()).toBe(null);
  });

  it('carries no tooltip while the label is doing the naming', () => {
    render(<Head />);
    resize({ room: 407, titleWants: LONG_NAME, widths: WIDTHS });

    fireEvent.mouseEnter(button());
    expect(tipText()).toBe(null);
  });

  it('opens a draft in the pane, or in its own window on ctrl/middle click', () => {
    const onNew = vi.fn();
    const onNewWindow = vi.fn();
    render(<Head onNew={onNew} onNewWindow={onNewWindow} />);
    resize({ room: 227, titleWants: LONG_NAME, widths: WIDTHS });

    fireEvent.click(button());
    expect(onNew).toHaveBeenCalledTimes(1);

    fireEvent.click(button(), { ctrlKey: true });
    expect(onNewWindow).toHaveBeenCalledTimes(1);

    // No fireEvent.auxClick in this Testing Library, so build it by hand.
    fireEvent(button(), new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    expect(onNewWindow).toHaveBeenCalledTimes(2);
    expect(onNew).toHaveBeenCalledTimes(1);
  });
});
