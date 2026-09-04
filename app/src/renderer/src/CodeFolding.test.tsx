import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CodeView from './CodeView';
import ReviewView from './ReviewView';
import type { DiffFile, DiffHunk, DiffLine, Review } from './env';
import { makeComment, makeReviewOf, makeThread } from './test-fixtures';

// The folding gutter (fold-controls.tsx over fold-regions.ts) on the two
// surfaces that render it: the shared <CodeView> the Codebase tab and the file
// sheet show a whole file through, and the review diff's own row renderers.

const TS = [
  'export class A {', // 1
  '  m() {', //          2
  '    if (x) {', //     3
  '      y();', //       4
  '    }', //            5
  '  }', //              6
  '  n() {', //          7
  '    z();', //         8
  '  }', //              9
  '}', //                10
];

const shownLines = (root: ParentNode) => [...root.querySelectorAll('tr.row')].map((r) => r.getAttribute('data-ln'));
const rowOf = (root: ParentNode, ln: number) => root.querySelector(`tr[data-ln="${ln}"]`) as HTMLElement | null;
const foldButton = (row: Element | null) => row?.querySelector('.fold-btn') as HTMLButtonElement | null;
const altClick = (el: Element | null) => fireEvent.click(el!, { altKey: true });

describe('CodeView folding', () => {
  it('offers a chevron on the rows that start an indentation region, in a slot every row has', () => {
    const { container } = render(<CodeView lines={TS} lang="typescript" folding />);
    const withControl = [...container.querySelectorAll('tr.row')]
      .filter((r) => r.querySelector('.fold-btn'))
      .map((r) => r.getAttribute('data-ln'));
    expect(withControl).toEqual(['1', '2', '3', '7']);
    // The slot is on every row, so the numbers share one right edge.
    expect(container.querySelectorAll('td.ln.fold-gutter')).toHaveLength(10);
    expect(container.querySelectorAll('.fold-slot')).toHaveLength(10);
  });

  it('renders no gutter slot at all for a surface that leaves folding off', () => {
    const { container } = render(<CodeView lines={TS} lang="typescript" />);
    expect(container.querySelector('.fold-slot')).toBeNull();
    expect(container.querySelector('td.ln.fold-gutter')).toBeNull();
  });

  it('folds a region behind its first row, which unfolds from its ellipsis', async () => {
    const user = userEvent.setup();
    const { container } = render(<CodeView lines={TS} lang="typescript" folding />);
    await user.click(foldButton(rowOf(container, 2))!);
    // m()'s body folds; the `}` that closes it on line 6 stays in view.
    expect(shownLines(container)).toEqual(['1', '2', '6', '7', '8', '9', '10']);
    const row = rowOf(container, 2)!;
    expect(row).toHaveClass('folded');
    expect(foldButton(row)).toHaveClass('collapsed');
    expect(foldButton(row)).toHaveAttribute('aria-expanded', 'false');
    const mark = row.querySelector('.fold-mark') as HTMLButtonElement;
    expect(mark.title).toBe('3 folded lines. Click to unfold.');
    // A file view has no comments to count.
    expect(row.querySelector('.fold-threads')).toBeNull();
    await user.click(mark);
    expect(shownLines(container)).toHaveLength(10);
    expect(rowOf(container, 2)!.querySelector('.fold-mark')).toBeNull();
    expect(foldButton(rowOf(container, 2))).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps an inner fold when the outer opens, and Alt-click folds or opens the whole nest', async () => {
    const user = userEvent.setup();
    const { container } = render(<CodeView lines={TS} lang="typescript" folding />);
    await user.click(foldButton(rowOf(container, 3))!); // the `if`
    await user.click(foldButton(rowOf(container, 2))!); // then m() around it
    expect(shownLines(container)).toEqual(['1', '2', '6', '7', '8', '9', '10']);
    await user.click(foldButton(rowOf(container, 2))!); // open m(): the `if` is still folded
    expect(shownLines(container)).toEqual(['1', '2', '3', '5', '6', '7', '8', '9', '10']);
    altClick(foldButton(rowOf(container, 1))); // the class, with everything in it
    expect(shownLines(container)).toEqual(['1', '10']);
    altClick(foldButton(rowOf(container, 1)));
    expect(shownLines(container)).toHaveLength(10);
    expect(container.querySelector('.fold-btn.collapsed')).toBeNull();
  });

  it('opens the folds hiding a line the caller jumps to, before that caller scrolls to it', () => {
    const { container, rerender } = render(<CodeView lines={TS} lang="typescript" folding targetLine={null} />);
    fireEvent.click(foldButton(rowOf(container, 7))!);
    fireEvent.click(foldButton(rowOf(container, 3))!);
    fireEvent.click(foldButton(rowOf(container, 2))!);
    expect(rowOf(container, 4)).toBeNull();
    rerender(<CodeView lines={TS} lang="typescript" folding targetLine={4} />);
    // Both folds around line 4 opened in the same render; the one on n() did not.
    expect(rowOf(container, 4)).toHaveClass('target');
    expect(shownLines(container)).toEqual(['1', '2', '3', '4', '5', '6', '7', '9', '10']);
  });

  it('forgets its folds when handed other lines', () => {
    const { container, rerender } = render(<CodeView lines={TS} lang="typescript" folding />);
    fireEvent.click(foldButton(rowOf(container, 2))!);
    expect(shownLines(container)).toHaveLength(7);
    rerender(<CodeView lines={[...TS]} lang="typescript" folding />);
    expect(shownLines(container)).toHaveLength(10);
  });
});

// ---- the review diff -------------------------------------------------------

// A hunk from `rows` (type + text), numbered from `start` on both sides.
function hunkOf(rows: [DiffLine['type'], string][], start: number, header = ''): DiffHunk {
  let oldNo = start;
  let newNo = start;
  const lines: DiffLine[] = rows.map(([type, text]) => ({
    type,
    oldNo: type === 'add' ? null : oldNo++,
    newNo: type === 'del' ? null : newNo++,
    text,
  }));
  return { oldStart: start, oldCount: oldNo - start, newStart: start, newCount: newNo - start, header, lines };
}

// The class above as a diff: the `if` is new, `z()` was renamed.
const NESTED: DiffFile = {
  path: 'src/a.ts',
  oldPath: null,
  status: 'modified',
  hunks: [
    hunkOf(
      [
        ['context', 'export class A {'],
        ['context', '  m() {'],
        ['add', '    if (x) {'],
        ['add', '      y();'],
        ['add', '    }'],
        ['context', '  }'],
        ['context', '  n() {'],
        ['del', '    z();'],
        ['add', '    zz();'],
        ['context', '  }'],
        ['context', '}'],
      ],
      1,
    ),
  ],
};

// Two hunks of one block: the first opens it, the second closes it. Read as one
// sequence, `  y();` followed by the deeper `    deep();` would start a region
// that reaches over the hidden lines between them.
const TWO_HUNKS: DiffFile = {
  path: 'src/b.ts',
  oldPath: null,
  status: 'modified',
  hunks: [
    hunkOf([['context', 'export function a() {'], ['add', '  x();'], ['context', '  y();']], 1, 'a()'),
    hunkOf([['context', '    deep();'], ['add', '  }'], ['context', '}']], 40, 'a()'),
  ],
};

function installApi(files: DiffFile[], threads: Review['threads'] = []) {
  let emit: ((evt: { name: string; data: unknown }) => void) | null = null;
  const api = {
    getReview: vi.fn().mockImplementation(
      async (): Promise<Review> =>
        // Fresh objects per call, like the real newline-JSON IPC: same content,
        // new identities.
        makeReviewOf(JSON.parse(JSON.stringify(files)), { threads: JSON.parse(JSON.stringify(threads)) }),
    ),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    saveSettings: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockImplementation((cb: (evt: { name: string; data: unknown }) => void) => {
      emit = cb;
      return () => {
        emit = null;
      };
    }),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    reload: () => emit?.({ name: 'thread:updated', data: { taskId: 't1' } }),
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

const renderReview = () =>
  render(
    <div className="detail">
      <ReviewView source={{ kind: 'task', taskId: 't1' }} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
    </div>,
  );

const fileEl = (path: string) => screen.getByText(path).closest('.file') as HTMLElement;
// The code of each shown row; in the split layout a context row's text is on
// both halves, so a row reads as its halves joined.
const shownCode = (path: string) =>
  [...fileEl(path).querySelectorAll('tr.row')].map((r) =>
    [...r.querySelectorAll('.linetext')].map((t) => t.textContent).join(' | '),
  );
const rowWith = (path: string, text: string) =>
  [...fileEl(path).querySelectorAll('tr.row')].find((r) =>
    [...r.querySelectorAll('.linetext')].some((t) => t.textContent === text),
  ) as HTMLElement | undefined;

describe('review diff folding', () => {
  beforeEach(() => {
    installDomStubs();
  });

  it('puts the chevron beside the new-side number of a row that starts a region', async () => {
    installApi([NESTED]);
    renderReview();
    await screen.findByText('src/a.ts');
    const starts = [...fileEl('src/a.ts').querySelectorAll('tr.row')]
      .filter((r) => r.querySelector('.fold-btn'))
      .map((r) => r.querySelector('.linetext')!.textContent);
    expect(starts).toEqual(['export class A {', '  m() {', '    if (x) {', '  n() {']);
    // Unified: the control sits in the second number cell, the one against the code.
    const cells = rowWith('src/a.ts', '  m() {')!.querySelectorAll('td.ln');
    expect(cells[0].querySelector('.fold-slot')).toBeNull();
    expect(cells[1]).toHaveClass('fold-gutter');
    expect(cells[1].querySelector('.fold-btn')).not.toBeNull();
  });

  it('folds the rows and the comment threads on them, and says how many threads it hid', async () => {
    const user = userEvent.setup();
    installApi(
      [NESTED],
      [
        makeThread({
          id: 'th-y',
          anchor_file: 'src/a.ts',
          anchor_side: 'RIGHT',
          anchor_line: 4,
          display_line: 4,
          comments: [makeComment({ id: 'c-y', body: 'why y here?' })],
        }),
        makeThread({
          id: 'th-close',
          anchor_file: 'src/a.ts',
          anchor_side: 'RIGHT',
          anchor_line: 5,
          display_line: 5,
          comments: [makeComment({ id: 'c-close', body: 'brace' })],
        }),
      ],
    );
    renderReview();
    await screen.findByText('src/a.ts');
    expect(screen.getByText('why y here?')).toBeInTheDocument();
    expect(screen.getByText('brace')).toBeInTheDocument();

    await user.click(foldButton(rowWith('src/a.ts', '  m() {')!)!);
    expect(shownCode('src/a.ts')).toEqual([
      'export class A {',
      '  m() {',
      '  }',
      '  n() {',
      '    z();',
      '    zz();',
      '  }',
      '}',
    ]);
    const row = rowWith('src/a.ts', '  m() {')!;
    expect(row).toHaveClass('folded');
    expect(row.querySelector('.fold-mark')!).toHaveAttribute('title', '3 folded lines. Click to unfold.');
    // Both threads sat on folded rows: one on the added `y();`, one on the `if`'s `}`.
    expect(row.querySelector('.fold-threads')!.textContent).toBe('2');
    expect(row.querySelector('.fold-threads')!.getAttribute('title')).toBe('2 comment threads on the folded lines');
    expect(screen.queryByText('why y here?')).toBeNull();
    expect(screen.queryByText('brace')).toBeNull();

    await user.click(row.querySelector('.fold-mark')!);
    expect(shownCode('src/a.ts')).toHaveLength(11);
    expect(screen.getByText('why y here?')).toBeInTheDocument();
  });

  it('computes regions per hunk, so a block never folds across the lines a gap hides', async () => {
    installApi([TWO_HUNKS]);
    renderReview();
    await screen.findByText('src/b.ts');
    const starts = [...fileEl('src/b.ts').querySelectorAll('tr.row')]
      .filter((r) => r.querySelector('.fold-btn'))
      .map((r) => r.querySelector('.linetext')!.textContent);
    // The opening line folds what the first hunk shows of its body; `  y();` starts
    // nothing, and the second hunk's rows only ever get shallower.
    expect(starts).toEqual(['export function a() {']);
    fireEvent.click(foldButton(rowWith('src/b.ts', 'export function a() {')!)!);
    expect(shownCode('src/b.ts')).toEqual(['export function a() {', '    deep();', '  }', '}']);
    expect(rowWith('src/b.ts', 'export function a() {')!.querySelector('.fold-mark')).toHaveAttribute(
      'title',
      '2 folded lines. Click to unfold.',
    );
  });

  it('keeps its folds across a review reload of the same diff', async () => {
    const api = installApi([NESTED]);
    renderReview();
    await screen.findByText('src/a.ts');
    fireEvent.click(foldButton(rowWith('src/a.ts', '  n() {')!)!);
    expect(shownCode('src/a.ts')).toHaveLength(9);
    await act(async () => {
      api.reload();
    });
    await waitFor(() => expect(api.getReview).toHaveBeenCalledTimes(2));
    expect(shownCode('src/a.ts')).toHaveLength(9);
    expect(rowWith('src/a.ts', '  n() {')).toHaveClass('folded');
  });

  it('folds whole pairs in the split layout, from either gutter, and starts that layout unfolded', async () => {
    const user = userEvent.setup();
    installApi([NESTED]);
    renderReview();
    await screen.findByText('src/a.ts');
    fireEvent.click(foldButton(rowWith('src/a.ts', '  m() {')!)!);
    expect(shownCode('src/a.ts')).toHaveLength(8);

    await user.click(screen.getByRole('tab', { name: 'Split diff' }));
    await waitFor(() => expect(fileEl('src/a.ts').querySelector('table.lines.split')).not.toBeNull());
    // The two layouts number their rows differently, so the split view begins
    // with nothing folded: ten rows, `z()` paired against `zz()` among them.
    expect(shownCode('src/a.ts')).toHaveLength(10);
    expect(shownCode('src/a.ts')).toContain('    z(); |     zz();');
    // A region-starting row has a control in both halves' gutters.
    const m = rowWith('src/a.ts', '  m() {')!;
    expect(m.querySelectorAll('.fold-btn')).toHaveLength(2);
    expect(m.querySelectorAll('td.ln.fold-gutter')).toHaveLength(2);
    await user.click(m.querySelectorAll('.fold-btn')[1]);
    expect(shownCode('src/a.ts')).toEqual([
      'export class A { | export class A {',
      '  m() { |   m() {',
      '  } |   }',
      '  n() { |   n() {',
      '    z(); |     zz();',
      '  } |   }',
      '} | }',
    ]);
    // Folded, both halves show the ellipsis and the row wears the wash.
    expect(rowWith('src/a.ts', '  m() {')!.querySelectorAll('.fold-mark')).toHaveLength(2);
    expect(rowWith('src/a.ts', '  m() {')).toHaveClass('folded');
    // …and the left gutter's control folds the same rows: n()'s body is the one
    // pair row, judged by its new-side text.
    await user.click(rowWith('src/a.ts', '  n() {')!.querySelectorAll('.fold-btn')[0]);
    expect(shownCode('src/a.ts')).toEqual([
      'export class A { | export class A {',
      '  m() { |   m() {',
      '  } |   }',
      '  n() { |   n() {',
      '  } |   }',
      '} | }',
    ]);
  });
});
