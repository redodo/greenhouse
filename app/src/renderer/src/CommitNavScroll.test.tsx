// Stepping from one commit's diff to the next puts the `.detail` scroller back
// at the top (ReviewView.tsx's `navCommit`), because the offset reached in the
// old commit's files means nothing in the new one's. All three ways of stepping
// go through it: CommitHeader's Prev/Next buttons, the 'p'/'n' shortkeys, and
// the Prev./Next pair in the diff's right-click menu.
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ReviewView from './ReviewView';
import Backdrop from './backdrop';
import type { DiffFile, ReviewSource } from './env';
import { makeCommit, makeReviewOf } from './test-fixtures';

const FILE: DiffFile = {
  path: 'src/foo.ts',
  oldPath: null,
  status: 'modified',
  hunks: [
    {
      oldStart: 1,
      oldCount: 2,
      newStart: 1,
      newCount: 2,
      header: 'fn demo',
      lines: [
        { type: 'context', oldNo: 1, newNo: 1, text: 'const a = 1;' },
        { type: 'add', oldNo: null, newNo: 2, text: 'const b = 2;' },
      ],
    },
  ],
};

// Oldest first, so the middle one has a commit in both directions.
const COMMITS = [
  makeCommit({ sha: 'aaaaaa1', shortSha: 'aaaaaa1', subject: 'first' }),
  makeCommit({ sha: 'bbbbbb2', shortSha: 'bbbbbb2', subject: 'second' }),
  makeCommit({ sha: 'cccccc3', shortSha: 'cccccc3', subject: 'third' }),
];

function installApi() {
  const api = {
    getReview: vi.fn().mockResolvedValue(makeReviewOf([FILE], { commits: COMMITS })),
    getDiff: vi.fn().mockResolvedValue({ files: [FILE] }),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    listSideQuestions: vi.fn().mockResolvedValue([]),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function installDomStubs() {
  Element.prototype.scrollIntoView = vi.fn();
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

const TASK: ReviewSource = { kind: 'task', taskId: 't1' };

/** The middle commit's Files changed tab, scrolled 1400px down its diff. */
async function renderScrolled(): Promise<{ scroller: HTMLElement; setView: ReturnType<typeof vi.fn> }> {
  installApi();
  const setView = vi.fn();
  const { container } = render(
    <div className="detail">
      <ReviewView source={TASK} tab="files" view="bbbbbb2" setView={setView} onOpenCommit={() => {}} />
    </div>,
  );
  await screen.findByText('src/foo.ts');
  const scroller = container.querySelector('.detail') as HTMLElement;
  scroller.scrollTop = 1400;
  return { scroller, setView };
}

describe('scroll position on commit navigation', () => {
  beforeEach(() => {
    installDomStubs();
    localStorage.clear();
  });

  it('resets it when the header’s Next button steps to the newer commit', async () => {
    const { scroller, setView } = await renderScrolled();

    act(() => screen.getByTitle('Newer commit').click());

    expect(setView).toHaveBeenCalledWith('cccccc3');
    expect(scroller.scrollTop).toBe(0);
  });

  it('resets it when the ‘p’ shortkey steps to the older commit', async () => {
    const { scroller, setView } = await renderScrolled();

    fireEvent.keyDown(window, { key: 'p' });

    expect(setView).toHaveBeenCalledWith('aaaaaa1');
    expect(scroller.scrollTop).toBe(0);
  });

  it('resets it when the right-click menu steps to another commit', async () => {
    const { scroller, setView } = await renderScrolled();

    fireEvent.contextMenu(document.querySelector('.file-head')!, { clientX: 40, clientY: 60 });
    act(() => (screen.getByRole('menuitem', { name: 'Next commit' }) as HTMLButtonElement).click());

    expect(setView).toHaveBeenCalledWith('cccccc3');
    expect(scroller.scrollTop).toBe(0);
  });

  it('leaves it alone while reading one commit, so nothing else jumps to the top', async () => {
    const { scroller, setView } = await renderScrolled();

    fireEvent.keyDown(window, { key: 'x' });

    expect(setView).not.toHaveBeenCalled();
    expect(scroller.scrollTop).toBe(1400);
  });

  it('stands down while an overlay holds the keyboard, so nothing steps behind it', async () => {
    const { scroller, setView } = await renderScrolled();
    const overlay = render(
      <Backdrop className="modal-backdrop" onEscape={() => {}}>
        <div className="modal">over the diff</div>
      </Backdrop>,
    );

    fireEvent.keyDown(window, { key: 'p' });
    expect(setView).not.toHaveBeenCalled();
    expect(scroller.scrollTop).toBe(1400);

    overlay.unmount();
    fireEvent.keyDown(window, { key: 'p' });
    expect(setView).toHaveBeenCalledWith('aaaaaa1');
  });
});
