// Right-clicking inside a file's diff (ReviewView.tsx's `diffMenuItems` +
// context-menu.tsx). The header offers the file's own controls; a line of a hunk
// offers that hunk's Viewed mark right under the file's, and the *right* hunk's —
// which is the thing a delegated handler over one shared line table can get
// wrong. The same menu serves a request and a GitHub PR, since the diff is one
// component either way. Each item's letter picks it while the menu is up, and a
// comment thread in among the lines keeps Chromium's own menu instead.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ReviewView from './ReviewView';
import type { DiffFile, DiffHunk, Review, ReviewSource } from './env';
import { makeComment, makeCommit, makeReviewOf, makeThread, stubLineMap } from './test-fixtures';

// One hunk of two lines starting at `newStart`, tagged so each hunk's content
// (and therefore its hash) is distinct.
function hunk(tag: string, oldStart: number, newStart: number): DiffHunk {
  return {
    oldStart,
    oldCount: 1,
    newStart,
    newCount: 2,
    header: `fn ${tag}`,
    lines: [
      { type: 'context', oldNo: oldStart, newNo: newStart, text: `// ${tag}` },
      { type: 'add', oldNo: null, newNo: newStart + 1, text: `const ${tag} = true;` },
    ],
  };
}

const THREE: DiffFile = {
  path: 'src/many.ts',
  oldPath: null,
  status: 'modified',
  hunks: [hunk('one', 10, 10), hunk('two', 29, 30), hunk('three', 48, 50)],
};
const SINGLE: DiffFile = {
  path: 'src/one.ts',
  oldPath: null,
  status: 'modified',
  hunks: [hunk('only', 10, 10)],
};
const GONE: DiffFile = { path: 'src/gone.ts', oldPath: null, status: 'deleted', hunks: [hunk('gone', 1, 1)] };

function installApi(files: DiffFile[] = [THREE, SINGLE], overrides: Partial<Review> = {}) {
  const viewedHunks: Record<string, string[]> = {};
  const viewedFiles: Record<string, string> = {};
  let emit: ((evt: { name: string; data: unknown }) => void) | null = null;
  const reload = () => emit?.({ name: 'thread:updated', data: { taskId: 't1' } });
  const api = {
    getReview: vi.fn().mockImplementation(
      async (): Promise<Review> =>
        makeReviewOf(JSON.parse(JSON.stringify(files)), {
          viewedFiles: { ...viewedFiles },
          viewedHunks: JSON.parse(JSON.stringify(viewedHunks)),
          ...overrides,
        }),
    ),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockImplementation((cb: (evt: { name: string; data: unknown }) => void) => {
      emit = cb;
      return () => {
        emit = null;
      };
    }),
    // Both mirror their Orchestrator counterparts: persist, then broadcast the
    // reload, so what the checkboxes read back is what the menu actually wrote.
    setHunkViewed: vi.fn().mockImplementation((_s: unknown, file: string, hash: string, viewed: boolean) => {
      const marks = new Set(viewedHunks[file] ?? []);
      viewed ? marks.add(hash) : marks.delete(hash);
      if (marks.size) viewedHunks[file] = [...marks];
      else delete viewedHunks[file];
      reload();
    }),
    setFileViewed: vi.fn().mockImplementation((_s: unknown, file: string, hash: string | null) => {
      if (hash) viewedFiles[file] = hash;
      else delete viewedFiles[file];
      reload();
    }),
    openInEditor: vi.fn().mockResolvedValue(true),
    // What a single commit's Files changed tab renders instead of review.diff.
    getDiff: vi.fn().mockImplementation(async () => ({ files: JSON.parse(JSON.stringify(files)) })),
    headLineMap: vi.fn(stubLineMap),
    getDiffContext: vi.fn().mockResolvedValue({ lines: Array.from({ length: 4 }, (_, i) => `ctx line ${i}`) }),
    listSideQuestions: vi.fn().mockResolvedValue([]),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function installDomStubs(): void {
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

// Three commits, oldest first, so a middle one has both a previous and a next.
const COMMITS = [
  makeCommit({ sha: 'aaaaaa1', shortSha: 'aaaaaa1', subject: 'first' }),
  makeCommit({ sha: 'bbbbbb2', shortSha: 'bbbbbb2', subject: 'second' }),
  makeCommit({ sha: 'cccccc3', shortSha: 'cccccc3', subject: 'third' }),
];

const renderReview = (source: ReviewSource = TASK, view = 'ALL', setView: (v: string) => void = () => {}) =>
  render(
    <div className="detail">
      <ReviewView source={source} tab="files" view={view} setView={setView} onOpenCommit={() => {}} />
    </div>,
  );

/** The commit-level Files changed tab, showing `COMMITS[idx]`'s own diff. */
function renderCommit(idx: number, files: DiffFile[] = [SINGLE]) {
  const setView = vi.fn();
  const api = installApi(files, { commits: COMMITS });
  return { ...renderReview(TASK, COMMITS[idx].sha, setView), api, setView };
}

const menuitem = (name: string) => screen.getByRole('menuitem', { name }) as HTMLButtonElement;

const fileEl = (path: string) => screen.getByText(path).closest('.file') as HTMLElement;
const hunkBoxes = (path: string) =>
  [...fileEl(path).querySelectorAll('.hunk-viewed-toggle input')] as HTMLInputElement[];
const titles = () => screen.getAllByRole('menuitem').map((i) => i.getAttribute('aria-label'));

/** Right-click the header of `path`'s diff card. */
function rightClickHead(path: string): void {
  fireEvent.contextMenu(fileEl(path).querySelector('.file-head')!, { clientX: 40, clientY: 60 });
}
/** Right-click a code line belonging to hunk `index` of `path`'s diff. */
function rightClickLine(path: string, index: number): void {
  const row = fileEl(path).querySelector(`tr.row[data-hunk="${index}"]`);
  fireEvent.contextMenu(row!.querySelector('.code')!, { clientX: 40, clientY: 120 });
}
/** Right-click hunk `index`'s own `@@` row, which is all a hunk already marked
    viewed has left on screen — its lines fold away behind it. */
function rightClickHunkRow(path: string, index: number): void {
  const row = fileEl(path).querySelector(`tr.hunk[data-hunk="${index}"]`);
  fireEvent.contextMenu(row!.querySelector('.code')!, { clientX: 40, clientY: 120 });
}
const press = (key: string) => act(() => void fireEvent.keyDown(window, { key }));

describe('the diff’s right-click menu', () => {
  beforeEach(() => installDomStubs());
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('offers the file’s own controls on its header, and nothing about a hunk', async () => {
    installApi();
    renderReview();
    await screen.findByText('src/many.ts');

    rightClickHead('src/many.ts');
    expect(titles()).toEqual(['Mark file as viewed', 'Collapse file', 'Open file in editor']);
  });

  it('puts the hunk’s own mark right under the file’s for a line inside it', async () => {
    installApi();
    renderReview();
    await screen.findByText('src/many.ts');

    rightClickLine('src/many.ts', 1);
    expect(titles()).toEqual([
      'Mark file as viewed',
      'Mark hunk as viewed',
      'Collapse file',
      'Open file in editor',
    ]);
  });

  it('marks the hunk the pointer was in, not the file’s first', async () => {
    installApi();
    renderReview();
    await screen.findByText('src/many.ts');

    rightClickLine('src/many.ts', 2);
    act(() => screen.getByRole('menuitem', { name: 'Mark hunk as viewed' }).click());
    await waitFor(() => expect(hunkBoxes('src/many.ts')[2].checked).toBe(true));
    expect(hunkBoxes('src/many.ts').map((b) => b.checked)).toEqual([false, false, true]);

    // …and the item reverses itself once the mark is on, the way the request
    // row's menu offers Mark as read or unread but never both. The hunk's lines
    // are folded away by then, so the `@@` row is what is left to right-click.
    rightClickHunkRow('src/many.ts', 2);
    expect(titles()[1]).toBe('Unmark hunk as viewed');
    act(() => screen.getByRole('menuitem', { name: 'Unmark hunk as viewed' }).click());
    await waitFor(() => expect(hunkBoxes('src/many.ts')[2].checked).toBe(false));
  });

  it('has no hunk item on a single-hunk file, whose file mark covers the same lines', async () => {
    installApi();
    renderReview();
    await screen.findByText('src/one.ts');

    rightClickLine('src/one.ts', 0);
    expect(titles()).toEqual(['Mark file as viewed', 'Collapse file', 'Open file in editor']);
  });

  it('offers Expand rather than Collapse once the file is folded, either way round', async () => {
    installApi();
    renderReview();
    await screen.findByText('src/many.ts');

    rightClickHead('src/many.ts');
    press('c');
    await waitFor(() => expect(fileEl('src/many.ts').classList.contains('collapsed')).toBe(true));

    rightClickHead('src/many.ts');
    expect(titles()).toEqual(['Mark file as viewed', 'Expand file', 'Open file in editor']);
    press('e');
    await waitFor(() => expect(fileEl('src/many.ts').classList.contains('collapsed')).toBe(false));
  });

  it('picks each item by its letter: h the hunk, v the file, o the editor', async () => {
    const api = installApi();
    renderReview();
    await screen.findByText('src/many.ts');

    rightClickLine('src/many.ts', 0);
    press('h');
    await waitFor(() => expect(hunkBoxes('src/many.ts')[0].checked).toBe(true));

    rightClickHead('src/many.ts');
    press('v');
    await waitFor(() => expect(api.setFileViewed).toHaveBeenCalledWith(TASK, 'src/many.ts', expect.any(String)));

    rightClickLine('src/one.ts', 0);
    press('o');
    expect(api.openInEditor).toHaveBeenCalledWith(TASK, 'src/one.ts', null);
  });

  it('opens the file out of the review it is being read in, PR or request', async () => {
    const source: ReviewSource = { kind: 'pr', projectId: 'p1', number: 7 };
    const api = installApi();
    renderReview(source);
    await screen.findByText('src/many.ts');

    rightClickHead('src/many.ts');
    act(() => screen.getByRole('menuitem', { name: 'Open file in editor' }).click());
    expect(api.openInEditor).toHaveBeenCalledWith(source, 'src/many.ts', null);
  });

  it('leaves the editor out for a deleted file, which has nothing on disk', async () => {
    installApi([GONE]);
    renderReview();
    await screen.findByText('src/gone.ts');

    rightClickHead('src/gone.ts');
    expect(titles()).toEqual(['Mark file as viewed', 'Collapse file']);
  });

  it('keeps Chromium’s own menu over a comment thread among the lines', async () => {
    installApi([SINGLE], {
      threads: [
        makeThread({
          anchor_file: 'src/one.ts',
          anchor_line: 11,
          display_line: 11,
          comments: [makeComment({ body: 'please rename this' })],
        }),
      ],
    });
    renderReview();
    const comment = await screen.findByText('please rename this');

    fireEvent.contextMenu(comment, { clientX: 40, clientY: 120 });
    expect(screen.queryAllByRole('menuitem')).toEqual([]);
  });

  it('names the same hunk in the split layout, whose rows are built separately', async () => {
    const api = installApi();
    api.getConfig.mockResolvedValue({ settings: { diffLayout: 'split' } });
    renderReview();
    await screen.findByText('src/many.ts');
    await waitFor(() => expect(fileEl('src/many.ts').querySelector('tr.split-row')).not.toBeNull());

    rightClickLine('src/many.ts', 1);
    expect(titles()[1]).toBe('Mark hunk as viewed');
    act(() => screen.getByRole('menuitem', { name: 'Mark hunk as viewed' }).click());
    await waitFor(() => expect(hunkBoxes('src/many.ts').map((b) => b.checked)).toEqual([false, true, false]));
  });

  it('steps to the next or previous commit on a single commit’s diff, and offers neither on the full one', async () => {
    const { setView } = renderCommit(1);
    await screen.findByText('src/one.ts');

    rightClickHead('src/one.ts');
    expect(titles()).toEqual([
      'Mark file as viewed',
      'Collapse file',
      'Open file in editor',
      'Prev. commit',
      'Next commit',
    ]);
    act(() => menuitem('Next commit').click());
    expect(setView).toHaveBeenCalledWith('cccccc3');

    cleanup();
    installApi([SINGLE], { commits: COMMITS });
    renderReview();
    await screen.findByText('src/one.ts');
    rightClickHead('src/one.ts');
    expect(titles()).toEqual(['Mark file as viewed', 'Collapse file', 'Open file in editor']);
  });

  it('picks either direction by its letter, the same p and n the tab already listens for', async () => {
    const { setView } = renderCommit(1);
    await screen.findByText('src/one.ts');

    rightClickHead('src/one.ts');
    press('p');
    expect(setView).toHaveBeenCalledWith('aaaaaa1');
    // The menu closes on a pick, so the second letter needs it opened again.
    // The count also checks the review's own p/n handler did not step as well.
    expect(setView).toHaveBeenCalledTimes(1);

    rightClickLine('src/one.ts', 0);
    press('n');
    expect(setView).toHaveBeenNthCalledWith(2, 'cccccc3');
  });

  it('disables the half the commit list has run out of, keeping the pair in place', async () => {
    const { setView } = renderCommit(0);
    await screen.findByText('src/one.ts');

    rightClickHead('src/one.ts');
    expect(menuitem('Prev. commit').disabled).toBe(true);
    expect(menuitem('Next commit').disabled).toBe(false);
    // Its letter is inert too, and is not passed on to the tab's own handler.
    press('p');
    expect(setView).not.toHaveBeenCalled();

    cleanup();
    const last = renderCommit(2);
    await screen.findByText('src/one.ts');
    rightClickHead('src/one.ts');
    expect(menuitem('Prev. commit').disabled).toBe(false);
    expect(menuitem('Next commit').disabled).toBe(true);
    press('n');
    expect(last.setView).not.toHaveBeenCalled();
  });

  it('offers the file’s menu on context revealed by an expand arrow, which is in no hunk', async () => {
    installApi();
    renderReview();
    await screen.findByText('src/many.ts');

    await act(async () => {
      fileEl('src/many.ts').querySelectorAll<HTMLButtonElement>('.expand-btn')[0].click();
    });
    const revealed = fileEl('src/many.ts').querySelector('tr.row[data-hunk="context"]');
    fireEvent.contextMenu(revealed!.querySelector('.code')!, { clientX: 40, clientY: 120 });
    expect(titles()).toEqual(['Mark file as viewed', 'Collapse file', 'Open file in editor']);
  });
});
