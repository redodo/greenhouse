import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SHEET_W_MIN, SheetPanel, clampSheetWidth, type SheetFrameProps } from './sheets';

// Every side sheet is one width — the reviewer's, dragged off the frontmost
// sheet's left edge and kept in --sheet-w. What's worth pinning down is the
// clamp (a sheet that covers the whole window has no strip left to dismiss it
// by, and one narrower than SHEET_W_MIN shows nothing useful) and that the
// handle is only on the sheet in front.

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
    document.documentElement.style.removeProperty('--sheet-w');
    panel();
    const handle = document.querySelector('.sheet-resizer') as HTMLElement;
    // Dragging left widens: the sheet is docked right, so its left edge moving
    // out is the sheet growing.
    fireEvent.mouseDown(handle, { clientX: 500 });
    fireEvent(window, new MouseEvent('mousemove', { clientX: 460 }));
    fireEvent(window, new MouseEvent('mouseup', { clientX: 460 }));
    const w = clampSheetWidth(840); // 800 default + 40 dragged, clamped to this window
    expect(document.documentElement.style.getPropertyValue('--sheet-w')).toBe(`${w}px`);
    expect(localStorage.getItem('sheetW')).toBe(String(w));
  });

  it('puts no handle on a covered sheet — its edge steps the stack back instead', () => {
    panel({ active: false, depth: 1 });
    expect(document.querySelector('.sheet-resizer')).toBeNull();
    expect(screen.getByText('body')).toBeTruthy();
  });
});
