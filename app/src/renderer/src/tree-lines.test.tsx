import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ReviewView from './ReviewView';
import { treeLinesOf } from './tree-lines';
import { hideTokenHighlight } from './lsp-peek';
import type { Commit, DiffFile, LineMap, LspResult, Review } from './env';
import { makeReviewOf } from './test-fixtures';

// Reviewing commit by commit, the diff's line numbers are lines of *that*
// commit, while a peek resolves against the tree at the review's head. Nothing
// used to translate between the two, so clicking an identifier in an older
// commit's diff asked the language server about whichever line happened to
// share that number at head, and the sheet came back about a symbol nobody had
// clicked. tree-lines.ts is that translation; these are its two halves, the
// arithmetic and the wiring.

const HEAD = 'head0000';
const OLDER = 'older111';

// `renderCount` sits on line 4 of this commit and on line 12 at head: two later
// commits added eight lines above it.
const SHIFTED: LineMap = { path: 'src/counter.ts', segments: [{ from: 1, to: null, delta: 8 }] };

describe('treeLinesOf', () => {
  it('carries a line forward by its run’s delta', () => {
    const lines = treeLinesOf(SHIFTED)!;
    expect(lines.path).toBe('src/counter.ts');
    expect(lines.at(4)).toBe(12);
    expect(lines.at(1)).toBe(9);
  });

  it('answers null for a line no run covers, one a later commit rewrote', () => {
    const lines = treeLinesOf({
      path: 'src/counter.ts',
      segments: [
        { from: 1, to: 9, delta: 0 },
        { from: 12, to: null, delta: 1 },
      ],
    })!;
    expect(lines.at(9)).toBe(9);
    expect(lines.at(10)).toBeNull(); // inside the rewrite
    expect(lines.at(11)).toBeNull();
    expect(lines.at(12)).toBe(13);
  });

  it('answers under the name the file has at head, which a rename moves', () => {
    expect(treeLinesOf({ path: 'src/tally.ts', segments: SHIFTED.segments })!.path).toBe('src/tally.ts');
  });

  it('has nothing to offer for a file head no longer has', () => {
    expect(treeLinesOf({ path: null, segments: [] })).toBeNull();
  });

  it('treats a missing line number (a deleted line) as no line', () => {
    expect(treeLinesOf(SHIFTED)!.at(null)).toBeNull();
    expect(treeLinesOf(SHIFTED)!.at(undefined)).toBeNull();
  });
});

// ---- the same thing through the diff itself -------------------------------

const COMMITS: Commit[] = [
  { sha: OLDER, shortSha: OLDER.slice(0, 7), subject: 'count the renders', author: 'Ada Lovelace', date: '' },
  { sha: HEAD, shortSha: HEAD.slice(0, 7), subject: 'label them too', author: 'Ada Lovelace', date: '' },
];

// The older commit's own diff, numbered as that commit numbered it.
function olderFile(): DiffFile {
  return {
    path: 'src/counter.ts',
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 3,
        oldCount: 1,
        newStart: 3,
        newCount: 2,
        header: 'class Counter',
        lines: [
          { type: 'context', oldNo: 3, newNo: 3, text: 'export class Counter {' },
          { type: 'add', oldNo: null, newNo: 4, text: '  renderCount = 0;' },
        ],
      },
    ],
  };
}

function makeReview(): Review {
  return makeReviewOf([olderFile()], { commits: COMMITS, headCommit: HEAD });
}

function installApi(overrides: Record<string, unknown> = {}) {
  const api = {
    getReview: vi.fn().mockResolvedValue(makeReview()),
    getDiff: vi.fn().mockResolvedValue({ ref: OLDER, files: [olderFile()] }),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    listSideQuestions: vi.fn().mockResolvedValue([]),
    headLineMap: vi.fn().mockResolvedValue(SHIFTED),
    lspQuery: vi.fn().mockResolvedValue({ status: 'ok', kind: 'definition', locations: [] } as LspResult),
    readSourceFile: vi.fn().mockResolvedValue({ path: 'src/counter.ts', totalLines: 0, lines: [] }),
    ...overrides,
  } as Record<string, ReturnType<typeof vi.fn>>;
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function installDomStubs(): void {
  Element.prototype.scrollTo = vi.fn();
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

// jsdom implements no caret hit test, so the click's column comes from a stub
// that answers with a position inside `renderCount`, the same trick the
// hover-sampling tests use.
function stubCaretIn(span: HTMLElement, column: number): void {
  const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
  doc.caretRangeFromPoint = () => {
    const range = document.createRange();
    range.setStart(span.firstChild!, column);
    range.setEnd(span.firstChild!, column);
    return range;
  };
}

async function renderCommit(view: string): Promise<void> {
  render(
    <ReviewView source={{ kind: 'task', taskId: 't1' }} tab="files" view={view} setView={() => {}} onOpenCommit={() => {}} />,
  );
  await screen.findByText('src/counter.ts');
}

function lineSpan(line: number): HTMLElement {
  return document.querySelector(`.linetext[data-code-line="${line}"]`) as HTMLElement;
}

// What a click asked the language server, as against what the hover-highlight
// prefetch did: only the peek's own pair of queries carries a queryId (the
// engine's phase events are addressed by it).
type Query = { file: string; line: number; character: number; kind: string; queryId?: string };
function peekQueries(api: Record<string, ReturnType<typeof vi.fn>>): Query[] {
  return api.lspQuery.mock.calls.map(([, params]) => params as Query).filter((p) => p.queryId);
}

describe('peeking an identifier in a commit-by-commit diff', () => {
  beforeEach(() => {
    installDomStubs();
    hideTokenHighlight();
  });

  it('looks the clicked identifier up where head has it, not where the commit had it', async () => {
    const api = installApi();
    await renderCommit(OLDER);
    await waitFor(() => expect(api.headLineMap).toHaveBeenCalledWith({ kind: 'task', taskId: 't1' }, 'src/counter.ts', OLDER));

    const span = lineSpan(4);
    stubCaretIn(span, '  renderCount'.length - 2); // inside the word
    fireEvent.click(span, { clientX: 40, clientY: 8 });

    // Line 4 of the commit is line 12 of the tree, and the query is 0-based.
    // The peek's own two queries are the ones carrying a queryId; the rest are
    // the hover-resolvability prefetch, which is translated the same way.
    await waitFor(() => expect(peekQueries(api).length).toBe(2));
    expect(peekQueries(api)).toEqual([
      { file: 'src/counter.ts', line: 11, character: 2, kind: 'definition', queryId: 'lsp-1' },
      { file: 'src/counter.ts', line: 11, character: 2, kind: 'references', queryId: 'lsp-1' },
    ]);
    // …and the sheet says where it looked, so the reviewer can see it did.
    expect((await screen.findByText('renderCount')).closest('.sheet-panel')).toBeTruthy();
    expect(document.querySelector('.sheet-loc')?.textContent).toBe('src/counter.ts:12');
  });

  it('leaves a line head no longer has inert rather than resolving the wrong one', async () => {
    const api = installApi({
      // A later commit rewrote the very line the reviewer is looking at.
      headLineMap: vi.fn().mockResolvedValue({ path: 'src/counter.ts', segments: [{ from: 1, to: 3, delta: 0 }] }),
    });
    await renderCommit(OLDER);
    await waitFor(() => expect(api.headLineMap).toHaveBeenCalled());

    const span = lineSpan(4);
    stubCaretIn(span, '  renderCount'.length - 2);
    fireEvent.click(span, { clientX: 40, clientY: 8 });

    await new Promise((r) => setTimeout(r, 20));
    expect(document.querySelector('.sheet-panel')).toBeNull();
  });

  it('asks for no map in the ALL view, whose lines are already the tree’s', async () => {
    const api = installApi();
    await renderCommit('ALL');
    await new Promise((r) => setTimeout(r, 20));
    expect(api.headLineMap).not.toHaveBeenCalled();

    const span = lineSpan(4);
    stubCaretIn(span, '  renderCount'.length - 2);
    fireEvent.click(span, { clientX: 40, clientY: 8 });
    await waitFor(() => expect(peekQueries(api).length).toBe(2));
    expect(peekQueries(api)[0].line).toBe(3); // line 4, 0-based, as rendered
  });

  it('asks for no map when the commit on screen is the head commit itself', async () => {
    const api = installApi({ getDiff: vi.fn().mockResolvedValue({ ref: HEAD, files: [olderFile()] }) });
    await renderCommit(HEAD);
    await new Promise((r) => setTimeout(r, 20));
    expect(api.headLineMap).not.toHaveBeenCalled();
  });
});
