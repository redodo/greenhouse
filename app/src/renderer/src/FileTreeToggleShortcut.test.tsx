import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import Backdrop from './backdrop';
import type { DiffFile } from './env';
import { makeReviewOf } from './test-fixtures';

function makeFile(): DiffFile {
  return {
    path: 'src/foo.ts',
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 1,
        oldCount: 1,
        newStart: 1,
        newCount: 1,
        header: 'fn demo',
        lines: [{ type: 'add', oldNo: null, newNo: 1, text: 'const x = 1;' }],
      },
    ],
  };
}

function installApi() {
  const api = {
    getReview: vi.fn().mockResolvedValue(makeReviewOf([makeFile()])),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    saveSettings: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function installDomStubs() {
  (globalThis as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// Captures the ResizeObserver callback observing `.review-panel` so a test can
// fire it with a fake width, simulating the narrow-container breakpoint that
// in the real app comes from the `@container (max-width: 820px)` CSS rule.
function installResizeObserverSpy() {
  let cb: ResizeObserverCallback | null = null;
  (globalThis as any).ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      cb = callback;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  return {
    fireWidth(width: number) {
      cb?.([{ contentRect: { width } } as ResizeObserverEntry], null as unknown as ResizeObserver);
    },
  };
}

describe("'f' toggles the file tree sidebar", () => {
  beforeEach(() => {
    installApi();
    installDomStubs();
    localStorage.removeItem('filesRailCollapsed');
  });

  async function renderFilesTab() {
    render(<ReviewView source={{ kind: 'task', taskId: "t1" }} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />);
    await screen.findByText('src/foo.ts');
  }

  it('collapses and expands the rail, and ignores it while typing', async () => {
    const user = userEvent.setup();
    await renderFilesTab();

    expect(screen.getByTitle('Collapse sidebar')).toBeTruthy();
    expect(screen.queryByTitle('Show file tree')).toBeNull();

    await user.keyboard('f');
    expect(screen.getByTitle('Show file tree')).toBeTruthy();
    expect(screen.queryByTitle('Collapse sidebar')).toBeNull();

    await user.keyboard('f');
    expect(screen.getByTitle('Collapse sidebar')).toBeTruthy();
    expect(screen.queryByTitle('Show file tree')).toBeNull();

    // typing "f" into a text field (e.g. the adopt-branch input) must not toggle it
    await user.click(screen.getByTitle('More apply options'));
    const adoptBtn = screen.getByRole('menuitem', { name: /Adopt as branch…/ });
    await user.click(adoptBtn);
    const branchInput = screen.getByDisplayValue(/feature\//);
    await user.clear(branchInput);
    await user.type(branchInput, 'f');
    expect(screen.getByTitle('Collapse sidebar')).toBeTruthy();
  });

  it('opens and closes the mobile overlay sheet instead, on a narrow container', async () => {
    const ro = installResizeObserverSpy();
    const user = userEvent.setup();
    await renderFilesTab();
    act(() => ro.fireWidth(500)); // narrower than the 820px breakpoint

    expect(screen.queryByTitle('Close')).toBeNull();

    await user.keyboard('f');
    expect(screen.getByTitle('Close')).toBeTruthy();

    // The open sheet is itself a focus-holding overlay, and hiding the file
    // sidebar is this very binding: the one overlay 'f' keeps working under.
    await user.keyboard('f');
    expect(screen.queryByTitle('Close')).toBeNull();
  });

  it('the open sheet blocks scrolling from reaching the diff behind it', async () => {
    const ro = installResizeObserverSpy();
    const user = userEvent.setup();
    await renderFilesTab();
    act(() => ro.fireWidth(500));
    await user.keyboard('f');

    const backdrop = document.querySelector('.sheet-backdrop.from-left')!;
    // Wheel over the scrim: without the block it chains to the `.detail`
    // scroller this backdrop is mounted inside, scrolling the diff behind.
    const overScrim = new WheelEvent('wheel', { bubbles: true, cancelable: true });
    backdrop.dispatchEvent(overScrim);
    expect(overScrim.defaultPrevented).toBe(true);

    // Wheel over the rail itself keeps scrolling the rail.
    const overRail = new WheelEvent('wheel', { bubbles: true, cancelable: true });
    document.querySelector('.file-rail.sheet')!.dispatchEvent(overRail);
    expect(overRail.defaultPrevented).toBe(false);

    // A scroll key while the backdrop holds the focus: same leak, same block.
    const pageDown = new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true });
    backdrop.dispatchEvent(pageDown);
    expect(pageDown.defaultPrevented).toBe(true);
  });

  it('stands down while some other overlay holds the keyboard', async () => {
    const user = userEvent.setup();
    await renderFilesTab();
    expect(screen.getByTitle('Collapse sidebar')).toBeTruthy();

    const overlay = render(
      <Backdrop className="modal-backdrop" onEscape={() => {}}>
        <div className="modal">over the diff</div>
      </Backdrop>,
    );
    await user.keyboard('f');
    expect(screen.getByTitle('Collapse sidebar')).toBeTruthy();

    overlay.unmount();
    await user.keyboard('f');
    expect(screen.getByTitle('Show file tree')).toBeTruthy();
  });
});
