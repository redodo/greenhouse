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
    lspQuery: vi.fn().mockResolvedValue({ supported: true, kind: 'definition', locations: [] }),
    readTaskFile: vi.fn().mockImplementation((_t: string, path: string, from?: number) =>
      from == null
        ? Promise.resolve({ path, content: 'const a = 1;\nconst b = 2;\nconst c = 3;\n', totalLines: 3 })
        : Promise.resolve({ path, fromLine: from, lines: ['const a = 1;', 'const b = 2;'], totalLines: 3 }),
    ),
    ...overrides,
  };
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

    // The chat opens as the *first* sheet on the stack — nothing under it to go
    // back to, so no back control.
    await waitFor(() => expect(screen.getByText('Agent deep dive')).toBeTruthy());
    expect(document.querySelectorAll('.sheet-panel').length).toBe(1);
    expect(document.querySelector('.sheet-back')).toBeNull();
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
});
