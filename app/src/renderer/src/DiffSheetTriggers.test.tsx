import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import type { DiffFile, Review, Task } from './env';

// The diff is a code surface like the peek snippets and the file sheets, so it
// offers the same sheet triggers they do (design/side-sheets.md): selecting code
// asks the agent about it without opening a peek first, and the file header's
// path opens the whole file. Both used to be reachable only from *inside* an
// already-open peek, or not at all.

function makeFile(): DiffFile {
  return {
    path: 'src/foo.ts',
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 1,
        oldCount: 3,
        newStart: 1,
        newCount: 3,
        header: 'fn demo',
        lines: [
          { type: 'context', oldNo: 1, newNo: 1, text: 'const a = 1;' },
          { type: 'add', oldNo: null, newNo: 2, text: 'const b = 2;' },
          { type: 'del', oldNo: 3, newNo: null, text: 'const gone = 3;' },
        ],
      },
    ],
  };
}

function makeReview(adopted = false): Review {
  return {
    task: { id: 't1', title: 'demo', head_commit: 'deadbeef', lifecycle: 'AWAITING_REVIEW' } as Task,
    diff: { files: [makeFile()] },
    diffError: null,
    threads: [],
    commits: [],
    mergeability: 'CLEAN',
    headCommit: 'deadbeef',
    adopted,
    adoptedBranch: null,
    viewedFiles: {},
    checks: [],
    checksConfigured: false,
  } as unknown as Review;
}

function installApi(overrides: Record<string, unknown> = {}, adopted = false) {
  const api = {
    getReview: vi.fn().mockResolvedValue(makeReview(adopted)),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    listSideQuestions: vi.fn().mockResolvedValue([]),
    lspQuery: vi.fn().mockResolvedValue({ status: 'ok', kind: 'definition', locations: [] }),
    readTaskFile: vi.fn().mockImplementation((_t: string, path: string, from?: number) =>
      from == null
        ? Promise.resolve({ path, content: 'const a = 1;\nconst b = 2;\nconst c = 3;\n', totalLines: 3 })
        : Promise.resolve({ path, fromLine: from, lines: ['const a = 1;', 'const b = 2;'], totalLines: 3 }),
    ),
    ...overrides,
    // Typed as a bag of mocks rather than as the literal above, so a test that
    // overrides (or adds) one still gets a Mock back from it.
  } as Record<string, ReturnType<typeof vi.fn>>;
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function installDomStubs(): void {
  Range.prototype.getBoundingClientRect = () =>
    ({ top: 100, bottom: 118, height: 18, left: 40, right: 200, width: 160, x: 40, y: 100, toJSON() {} }) as DOMRect;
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

// Select across the given diff code spans, the way a drag would. Only RIGHT-side
// lines carry `data-code-line`, which is what the selection reader keys on.
function selectSpans(from: HTMLElement, to: HTMLElement): void {
  const range = document.createRange();
  range.setStart(from.firstChild ?? from, 0);
  const last = to.lastChild ?? to;
  range.setEnd(last, last.textContent?.length ?? 0);
  const sel = document.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

// mouseup schedules the selection read a tick later.
async function endSelectionGesture(root: HTMLElement): Promise<void> {
  fireEvent.mouseUp(root);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

function lineSpan(line: number): HTMLElement {
  return document.querySelector(`.linetext[data-code-line="${line}"]`) as HTMLElement;
}

async function renderFilesTab(): Promise<void> {
  render(<ReviewView taskId="t1" tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />);
  await screen.findByText('src/foo.ts');
}

describe('sheet triggers on the diff itself', () => {
  beforeEach(() => installDomStubs());
  afterEach(() => {
    vi.restoreAllMocks();
    document.getSelection()?.removeAllRanges();
  });

  it('asks the agent about code selected straight in the diff, no peek first', async () => {
    const api = installApi();
    await renderFilesTab();
    expect(document.querySelector('.dd-ask-btn')).toBeNull();

    const file = document.querySelector('.file') as HTMLElement;
    selectSpans(lineSpan(1), lineSpan(2));
    await endSelectionGesture(file);

    const btn = await screen.findByRole('button', { name: 'Deep dive: Ask agent about this' });
    await userEvent.click(btn);

    // The chat opens as the *first* sheet on the stack. It still carries a back
    // control — with nothing under it, back is out of the stack entirely.
    await waitFor(() => expect(screen.getByText('Agent deep dive')).toBeTruthy());
    expect(document.querySelectorAll('.sheet-panel').length).toBe(1);
    expect(document.querySelector('.sheet-back')).toBeTruthy();
    // Anchored to the head-clone lines the selection covered.
    expect(document.querySelector('.sheet-loc')?.textContent).toBe('src/foo.ts:1-2');
    expect(api.listSideQuestions).toHaveBeenCalledWith('t1');
  });

  it('leaves deleted lines out of the anchor — they are not in the tree the agent has', async () => {
    installApi();
    await renderFilesTab();
    // The del line is the third rendered row and carries no data-code-line at
    // all, so a sweep over it selects nothing askable.
    expect(document.querySelectorAll('.linetext').length).toBe(3);
    expect(document.querySelectorAll('.linetext[data-code-line]').length).toBe(2);
  });

  it('withholds the ask on an integrated request, whose agent is gone', async () => {
    installApi({}, true);
    await renderFilesTab();
    const file = document.querySelector('.file') as HTMLElement;
    selectSpans(lineSpan(1), lineSpan(2));
    await endSelectionGesture(file);
    expect(document.querySelector('.dd-ask-btn')).toBeNull();
  });

  it('searches the request’s own tree for a string selected in the diff', async () => {
    const api = installApi({ searchTask: vi.fn().mockResolvedValue({ results: [], truncated: false }) });
    await renderFilesTab();

    const file = document.querySelector('.file') as HTMLElement;
    // One line: a literal grep can't match across a newline, so that's the
    // selection shape the search is offered for.
    selectSpans(lineSpan(2), lineSpan(2));
    await endSelectionGesture(file);

    await userEvent.click(await screen.findByRole('button', { name: 'Search the codebase for this' }));
    await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-search')).toBeTruthy());
    await waitFor(() => expect(api.searchTask).toHaveBeenCalledWith('t1', 'const b = 2;'));
  });

  // An integrated request has no agent left to ask, but its diff can still be
  // grepped — the search reads the same materialized tree the peek does.
  it('still offers the search on an integrated request', async () => {
    installApi({ searchTask: vi.fn().mockResolvedValue({ results: [], truncated: false }) }, true);
    await renderFilesTab();
    const file = document.querySelector('.file') as HTMLElement;
    selectSpans(lineSpan(2), lineSpan(2));
    await endSelectionGesture(file);
    expect(await screen.findByRole('button', { name: 'Search the codebase for this' })).toBeTruthy();
  });

  it('refuses to render a binary file as text — readTaskFile has no verdict of its own', async () => {
    installApi({
      readTaskFile: vi.fn().mockResolvedValue({ path: 'src/foo.ts', content: 'PNG\u0000\u0000rest', totalLines: 1 }),
    });
    await renderFilesTab();
    await userEvent.click(screen.getByTitle('Open src/foo.ts in a sheet'));
    expect(await screen.findByText('Binary file — not shown.')).toBeTruthy();
  });

  it("opens the whole file from the diff header's path, read from the task's clone", async () => {
    const api = installApi();
    await renderFilesTab();

    await userEvent.click(screen.getByTitle('Open src/foo.ts in a sheet'));

    await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-file')).toBeTruthy());
    expect(api.readTaskFile).toHaveBeenCalledWith('t1', 'src/foo.ts');
    expect(document.querySelector('.sheet-title')?.textContent).toBe('src/foo.ts');
    // The file's own code is a code surface in turn: it carries the line numbers
    // the peek/ask gestures need, including for lines the diff never showed.
    await waitFor(() =>
      expect(document.querySelectorAll('.sheet-panel.sheet-file .linetext[data-code-line]').length).toBe(3),
    );
  });

  // A task file sheet opens on the agent's clone, but carries the same revision
  // selector every other file sheet has — its other entries being the project's,
  // so "what does this file look like on main?" is answerable without leaving
  // the review for the Codebase tab.
  it("offers the project's revisions on a task file, and reads from there once one is picked", async () => {
    const api = installApi({
      getTask: vi.fn().mockResolvedValue({ id: 't1', project_id: 'proj1' }),
      listCodebaseRevisions: vi.fn().mockResolvedValue({ branches: ['main'], currentBranch: 'main' }),
      readCodebaseFile: vi
        .fn()
        .mockResolvedValue({ path: 'src/foo.ts', size: 12, truncated: false, binary: false, content: 'on main;\n' }),
    });
    await renderFilesTab();
    await userEvent.click(screen.getByTitle('Open src/foo.ts in a sheet'));

    const picker = await waitFor(() => {
      const el = document.querySelector('.doc-sheet-rev .codebase-rev-btn') as HTMLElement;
      expect(el).toBeTruthy();
      return el;
    });
    // `null` is the clone here, not the project's working tree.
    expect(picker.textContent).toContain('Task tree');

    await userEvent.click(picker);
    await userEvent.click(await screen.findByText('main'));

    await waitFor(() => expect(api.readCodebaseFile).toHaveBeenCalledWith('proj1', 'src/foo.ts', 'main'));
    await waitFor(() => expect(document.querySelector('.sheet-body-file')?.textContent).toContain('on main;'));
    // Off the clone, the agent can no longer be asked about these lines.
    selectSpans(
      document.querySelector('.sheet-panel.sheet-file .linetext') as HTMLElement,
      document.querySelector('.sheet-panel.sheet-file .linetext') as HTMLElement,
    );
    await endSelectionGesture(document.querySelector('.sheet-body-file') as HTMLElement);
    expect(document.querySelector('.dd-ask-btn')).toBeNull();
  });

  // The root sheet's back button: with nothing under it, "‹" leaves the stack —
  // the same thing the ✕ beside it does, kept as a second way out.
  it('closes the stack from the first sheet’s back button', async () => {
    installApi();
    await renderFilesTab();
    await userEvent.click(screen.getByTitle('Open src/foo.ts in a sheet'));
    await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-file')).toBeTruthy());

    await userEvent.click(document.querySelector('.sheet-back') as HTMLElement);
    await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-file')).toBeNull());
  });
});
