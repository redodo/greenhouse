import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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

describe("'d' toggles diff layout", () => {
  let api: ReturnType<typeof installApi>;
  beforeEach(() => {
    api = installApi();
    installDomStubs();
  });

  async function renderFilesTab() {
    render(<ReviewView source={{ kind: 'task', taskId: "t1" }} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />);
    await screen.findByText('src/foo.ts');
  }

  it('flips between unified and split, and ignores it while typing', async () => {
    const user = userEvent.setup();
    await renderFilesTab();

    const unifiedTab = screen.getByRole('tab', { name: 'Unified diff' });
    const splitTab = screen.getByRole('tab', { name: 'Split diff' });
    expect(unifiedTab.getAttribute('aria-selected')).toBe('true');
    expect(splitTab.getAttribute('aria-selected')).toBe('false');

    await user.keyboard('d');
    expect(splitTab.getAttribute('aria-selected')).toBe('true');
    expect(unifiedTab.getAttribute('aria-selected')).toBe('false');
    expect(api.saveSettings).toHaveBeenLastCalledWith({ diffLayout: 'split' });

    await user.keyboard('d');
    expect(unifiedTab.getAttribute('aria-selected')).toBe('true');
    expect(api.saveSettings).toHaveBeenLastCalledWith({ diffLayout: 'unified' });

    // typing "d" into a text field (e.g. the adopt-branch input) must not toggle it
    await user.click(screen.getByTitle('More apply options'));
    const adoptBtn = screen.getByRole('menuitem', { name: /Adopt as branch…/ });
    await user.click(adoptBtn);
    const branchInput = screen.getByDisplayValue(/feature\//);
    await user.clear(branchInput);
    await user.type(branchInput, 'd');
    expect(unifiedTab.getAttribute('aria-selected')).toBe('true');
    expect(api.saveSettings).toHaveBeenCalledTimes(2);
  });

  it('stands down while an overlay holds the keyboard, instead of flipping the diff behind it', async () => {
    const user = userEvent.setup();
    await renderFilesTab();
    const unifiedTab = screen.getByRole('tab', { name: 'Unified diff' });

    const overlay = render(
      <Backdrop className="modal-backdrop" onEscape={() => {}}>
        <div className="modal">over the diff</div>
      </Backdrop>,
    );
    await user.keyboard('d');
    expect(unifiedTab.getAttribute('aria-selected')).toBe('true');

    overlay.unmount();
    await user.keyboard('d');
    expect(unifiedTab.getAttribute('aria-selected')).toBe('false');
  });
});
