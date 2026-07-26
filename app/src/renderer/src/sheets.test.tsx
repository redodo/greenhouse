import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SHEET_W_MIN, SheetPanel, clampSheetWidth, type SheetFrameProps } from './sheets';

// Every side sheet is one width — the reviewer's, dragged off the frontmost
// sheet's left edge and written onto the panels themselves. What's worth pinning
// down is the clamp (a sheet that covers the whole window has no strip left to
// dismiss it by, and one narrower than SHEET_W_MIN shows nothing useful), that
// the handle is only on the sheet in front, and that a drag touches nothing
// outside the panels — writing the width on the document root is what made
// resizing crawl (see sheets.tsx's useSheetWidth), so that's a regression worth
// a test.

const frame = (over: Partial<SheetFrameProps> = {}): SheetFrameProps => ({
  depth: 0,
  active: true,
  leaving: false,
  canBack: false,
  onBack: () => {},
  onCloseAll: () => {},
  onActivate: () => {},
  ...over,
});

function panel(over: Partial<SheetFrameProps> = {}) {
  return render(
    <SheetPanel kind="peek" title="a sheet" {...frame(over)}>
      body
    </SheetPanel>,
  );
}

describe('sheet width', () => {
  it('leaves a strip of the window uncovered, however wide the drag goes', () => {
    expect(clampSheetWidth(99999)).toBe(window.innerWidth - 120);
  });

  it('never goes narrower than the minimum', () => {
    expect(clampSheetWidth(10)).toBe(SHEET_W_MIN);
  });

  it('keeps a width in range as-is', () => {
    expect(clampSheetWidth(600.4)).toBe(600);
  });

  it('is dragged off the frontmost sheet and remembered', () => {
    localStorage.clear();
    panel();
    const handle = document.querySelector('.sheet-resizer') as HTMLElement;
    // The width the sheet mounted at — the stored one, or whatever an earlier
    // drag in this session left in memory (localStorage is where it survives a
    // restart, not where it lives).
    const before = parseInt((document.querySelector('.sheet-panel') as HTMLElement).style.width, 10);
    // Dragging left widens: the sheet is docked right, so its left edge moving
    // out is the sheet growing.
    fireEvent.mouseDown(handle, { clientX: 500 });
    fireEvent(window, new MouseEvent('mousemove', { clientX: 460 }));
    fireEvent(window, new MouseEvent('mouseup', { clientX: 460 }));
    const w = clampSheetWidth(before + 40);
    expect((document.querySelector('.sheet-panel') as HTMLElement).style.width).toBe(`${w}px`);
    expect(localStorage.getItem('sheetW')).toBe(String(w));
    // The drag stays off the document root — an inherited custom property there
    // dirties the style of every node in the app, review diff and all.
    expect(document.documentElement.getAttribute('style')).toBeNull();
  });

  it('resizes every sheet in the stack, not just the one being dragged', () => {
    localStorage.clear();
    render(
      <>
        <SheetPanel kind="file" title="covered" {...frame({ active: false, depth: 1 })}>
          under
        </SheetPanel>
        <SheetPanel kind="peek" title="front" {...frame()}>
          over
        </SheetPanel>
      </>,
    );
    const before = parseInt((document.querySelector('.sheet-panel') as HTMLElement).style.width, 10);
    fireEvent.mouseDown(document.querySelector('.sheet-resizer') as HTMLElement, { clientX: 500 });
    fireEvent(window, new MouseEvent('mousemove', { clientX: 460 }));
    fireEvent(window, new MouseEvent('mouseup', { clientX: 460 }));
    const w = `${clampSheetWidth(before + 40)}px`;
    const widths = [...document.querySelectorAll<HTMLElement>('.sheet-panel')].map((el) => el.style.width);
    expect(widths).toEqual([w, w]);
  });

  it('puts no handle on a covered sheet — its edge steps the stack back instead', () => {
    panel({ active: false, depth: 1 });
    expect(document.querySelector('.sheet-resizer')).toBeNull();
    expect(screen.getByText('body')).toBeTruthy();
  });
});
