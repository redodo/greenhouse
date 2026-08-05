import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import type { DiffFile, DiffHunk, Review } from './env';
import { makeReviewOf } from './test-fixtures';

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

// Three hunks with a run of hidden lines between each, so every hunk has a gap
// above it to expand and the `@@` rows have somewhere to go.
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

function installApi(files: DiffFile[] = [THREE, SINGLE]) {
  const viewedHunks: Record<string, string[]> = {};
  let emit: ((evt: { name: string; data: unknown }) => void) | null = null;
  const api = {
    getReview: vi.fn().mockImplementation(
      async (): Promise<Review> =>
        makeReviewOf(JSON.parse(JSON.stringify(files)), { viewedHunks: JSON.parse(JSON.stringify(viewedHunks)) }),
    ),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockImplementation((cb: (evt: { name: string; data: unknown }) => void) => {
      emit = cb;
      return () => {
        emit = null;
      };
    }),
    // Mirrors Orchestrator#setHunkViewed: persist, then broadcast the reload.
    setHunkViewed: vi
      .fn()
      .mockImplementation((_t: string, file: string, hash: string, viewed: boolean) => {
        const marks = new Set(viewedHunks[file] ?? []);
        viewed ? marks.add(hash) : marks.delete(hash);
        if (marks.size) viewedHunks[file] = [...marks];
        else delete viewedHunks[file];
        emit?.({ name: 'thread:updated', data: { taskId: 't1' } });
      }),
    setFileViewed: vi.fn(),
    getDiffContext: vi
      .fn()
      .mockResolvedValue({ lines: Array.from({ length: 4 }, (_, i) => `ctx line ${i}`) }),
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

const fileEl = (path: string) => screen.getByText(path).closest('.file') as HTMLElement;
// `tr.hunk` covers a gap's own arrow row too (`.gap-only`); the boundary rows
// are the rest.
const hunkRows = (path: string) =>
  [...fileEl(path).querySelectorAll('tr.hunk:not(.gap-only)')] as HTMLElement[];
const hunkBoxes = (path: string) =>
  [...fileEl(path).querySelectorAll('.hunk-viewed-toggle input')] as HTMLInputElement[];

const renderReview = () =>
  render(
    <div className="detail">
      <ReviewView source={{ kind: 'task', taskId: "t1" }} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
    </div>,
  );

describe('mark a hunk as viewed', () => {
  beforeEach(() => {
    installApi();
    installDomStubs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as any).api;
    localStorage.clear();
  });

  it('offers a checkbox per hunk, but not on a single-hunk file', async () => {
    renderReview();
    await screen.findByText('src/many.ts');
    expect(hunkBoxes('src/many.ts')).toHaveLength(3);
    expect(hunkBoxes('src/one.ts')).toHaveLength(0);
    // …which is the only thing that changes for a single-hunk file: it keeps
    // its `@@` row and its file-level checkbox.
    expect(hunkRows('src/one.ts')).toHaveLength(1);
    expect(fileEl('src/one.ts').querySelectorAll('.viewed-toggle')).toHaveLength(1);
  });

  it('pins the boundary rows that carry a checkbox, and only those', async () => {
    renderReview();
    await screen.findByText('src/many.ts');
    expect(hunkRows('src/many.ts').map((r) => r.classList.contains('pinned'))).toEqual([
      true,
      true,
      true,
    ]);
    // A single-hunk file has no checkbox to keep in reach, so nothing to pin.
    expect(hunkRows('src/one.ts')[0].classList.contains('pinned')).toBe(false);
  });

  it('folds away only that hunk, leaving the file and its other hunks alone', async () => {
    const user = userEvent.setup();
    renderReview();
    await screen.findByText('src/many.ts');
    const file = fileEl('src/many.ts');
    expect(file.textContent).toContain('const two = true;');

    await user.click(hunkBoxes('src/many.ts')[1]);
    await vi.waitFor(() => expect(hunkBoxes('src/many.ts')[1].checked).toBe(true));

    expect(file.textContent, 'the viewed hunk folded away').not.toContain('const two = true;');
    expect(file.textContent, 'its neighbours did not').toContain('const one = true;');
    expect(file.textContent).toContain('const three = true;');
    // Its boundary row is still there — that's what unfolds it again.
    expect(hunkRows('src/many.ts')[1].classList.contains('viewed')).toBe(true);
    expect(hunkRows('src/many.ts')[1].textContent).toContain('fn two');

    // The file's own mark and fold are a separate state, untouched.
    expect(file.classList.contains('viewed')).toBe(false);
    expect((file.querySelector('.viewed-toggle input') as HTMLInputElement).checked).toBe(false);
    expect(file.querySelector('.collapse-toggle')?.textContent).toBe('▾');

    await user.click(hunkBoxes('src/many.ts')[1]);
    await vi.waitFor(() => expect(fileEl('src/many.ts').textContent).toContain('const two = true;'));
  });

  it('marking every hunk still neither marks nor collapses the file', async () => {
    const user = userEvent.setup();
    renderReview();
    await screen.findByText('src/many.ts');
    for (let i = 0; i < 3; i++) {
      await user.click(hunkBoxes('src/many.ts')[i]);
      await vi.waitFor(() => expect(hunkBoxes('src/many.ts')[i].checked).toBe(true));
    }
    const file = fileEl('src/many.ts');
    expect(file.classList.contains('viewed')).toBe(false);
    expect(file.querySelector('.collapse-toggle')?.textContent).toBe('▾');
    expect(hunkRows('src/many.ts')).toHaveLength(3); // three boundary rows, no lines
  });

  it('keeps the checkbox on a boundary row that expanding stripped the `@@` from', async () => {
    const user = userEvent.setup();
    renderReview();
    await screen.findByText('src/many.ts');
    expect(hunkRows('src/many.ts')[1].textContent).toContain('@@ -29 +30 @@');

    // The arrows in DOM order: [0] top gap, [1,2] the gap before hunk two,
    // [3,4] the gap before hunk three, [5] the trailing gap. Expanding down
    // from the second one used to delete hunk two's `@@` row outright.
    await user.click(fileEl('src/many.ts').querySelectorAll('.expand-btn')[1] as HTMLElement);
    await vi.waitFor(() => expect(fileEl('src/many.ts').textContent).toContain('ctx line 0'));

    const row = hunkRows('src/many.ts').find((r) => r.classList.contains('merged'))!;
    expect(row, 'hunk two still has a boundary row').toBeTruthy();
    expect(row.textContent, 'without the now-continuous line numbers').not.toContain('@@');
    expect(row.textContent).toContain('fn two');

    // …and it is still the working checkbox.
    const box = row.querySelector('.hunk-viewed-toggle input') as HTMLInputElement;
    await user.click(box);
    await vi.waitFor(() =>
      expect(fileEl('src/many.ts').textContent).not.toContain('const two = true;'),
    );
    expect(fileEl('src/many.ts').textContent, 'the revealed context stays put').toContain('ctx line 0');
  });

  it('a hunk keeps its mark when a different hunk in the file changes', async () => {
    const user = userEvent.setup();
    const reworked: DiffFile = {
      ...THREE,
      hunks: [
        { ...hunk('one', 10, 10), lines: [...hunk('one', 10, 10).lines, { type: 'add', oldNo: null, newNo: 12, text: 'const extra = 1;' }] },
        hunk('two', 30, 31),
        hunk('three', 49, 51),
      ],
    };
    installApi([THREE]);
    const first = renderReview();
    await screen.findByText('src/many.ts');
    await user.click(hunkBoxes('src/many.ts')[1]);
    await vi.waitFor(() => expect(hunkBoxes('src/many.ts')[1].checked).toBe(true));

    // The agent commits on top: hunk one grows, which shifts hunk two's line
    // numbers but not its content. Marks key on content, so it stays ticked.
    first.unmount();
    (window as any).api.getReview.mockImplementation(async () =>
      makeReviewOf([JSON.parse(JSON.stringify(reworked))], {
        viewedHunks: { 'src/many.ts': [...((window as any).api.setHunkViewed.mock.calls.at(-1) as any[]).slice(2, 3)] },
      }),
    );
    renderReview();
    await screen.findByText('src/many.ts');
    expect(hunkBoxes('src/many.ts')[1].checked, 'moved but unchanged ⇒ still viewed').toBe(true);
    expect(hunkBoxes('src/many.ts')[0].checked, 'rewritten ⇒ needs another look').toBe(false);
  });
});
