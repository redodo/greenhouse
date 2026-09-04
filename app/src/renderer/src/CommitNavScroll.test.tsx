// Stepping from one commit's diff to the next scrolls to the top of the new
// commit's message (ReviewView.tsx's `navCommit`), because the offset reached in
// the old commit's files means nothing in the new one's. All three ways of
// stepping go through it: CommitHeader's Prev/Next buttons, the 'p'/'n'
// shortkeys, and the Prev./Next pair in the diff's right-click menu.
//
// What that message row is scrolled to is decided by its scroll-margin-top,
// which is a calc() over the sticky header's and review bar's measured heights,
// so where it actually lands is a question about real layout, which jsdom has
// none of. That half is asserted in a browser by
// scripts/screenshot-commit-nav-scroll.sh, which reads the rendered boxes back
// and checks the ← All changes row really ends up behind them. What is asserted
// here is the part that holds without layout: which element each way of stepping
// aims at, and that nothing else moves the scroller at all.
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ReviewView from './ReviewView';
import Backdrop from './backdrop';
import type { DiffFile, ReviewSource } from './env';
import { makeCommit, makeReviewOf, stubLineMap } from './test-fixtures';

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
    headLineMap: vi.fn(stubLineMap),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    listSideQuestions: vi.fn().mockResolvedValue([]),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

// jsdom has no scrollIntoView; the stub records what it was called on, which is
// what these assert on in place of a scroll offset it also has no layout for.
const scrolledTo: Element[] = [];

function installDomStubs() {
  scrolledTo.length = 0;
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    scrolledTo.push(this);
  });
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
async function renderScrolled(): Promise<{
  scroller: HTMLElement;
  message: Element;
  setView: ReturnType<typeof vi.fn>;
}> {
  installApi();
  const setView = vi.fn();
  const { container } = render(
    <div className="detail">
      <ReviewView source={TASK} tab="files" view="bbbbbb2" setView={setView} onOpenCommit={() => {}} />
    </div>,
  );
  await screen.findByText('src/foo.ts');
  const scroller = container.querySelector('.tab-body') as HTMLElement;
  scroller.scrollTop = 1400;
  scrolledTo.length = 0; // ignore whatever the first render scrolled to
  // The commit header card's message row, the one below its ← All changes button.
  const message = container.querySelector('.chc-top') as Element;
  return { scroller, message, setView };
}

describe('scroll position on commit navigation', () => {
  beforeEach(() => {
    installDomStubs();
    localStorage.clear();
  });

  it('moves it to the message when the header’s Next button steps to the newer commit', async () => {
    const { message, setView } = await renderScrolled();

    act(() => screen.getByTitle('Newer commit').click());

    expect(setView).toHaveBeenCalledWith('cccccc3');
    expect(scrolledTo).toEqual([message]);
  });

  it('moves it to the message when the ‘p’ shortkey steps to the older commit', async () => {
    const { message, setView } = await renderScrolled();

    fireEvent.keyDown(window, { key: 'p' });

    expect(setView).toHaveBeenCalledWith('aaaaaa1');
    expect(scrolledTo).toEqual([message]);
  });

  it('moves it to the message when the right-click menu steps to another commit', async () => {
    const { message, setView } = await renderScrolled();

    fireEvent.contextMenu(document.querySelector('.file-head')!, { clientX: 40, clientY: 60 });
    act(() => (screen.getByRole('menuitem', { name: 'Next commit' }) as HTMLButtonElement).click());

    expect(setView).toHaveBeenCalledWith('cccccc3');
    expect(scrolledTo).toEqual([message]);
  });

  it('leaves it alone while reading one commit, so nothing else jumps anywhere', async () => {
    const { scroller, setView } = await renderScrolled();

    fireEvent.keyDown(window, { key: 'x' });

    expect(setView).not.toHaveBeenCalled();
    expect(scrolledTo).toEqual([]);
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
    expect(scrolledTo).toEqual([]);
    expect(scroller.scrollTop).toBe(1400);

    overlay.unmount();
    fireEvent.keyDown(window, { key: 'p' });
    expect(setView).toHaveBeenCalledWith('aaaaaa1');
  });
});
