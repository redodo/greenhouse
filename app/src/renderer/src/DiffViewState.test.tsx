import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import type { DiffFile, Review } from './env';
import { makeCommit, makeReviewOf, stubLineMap } from './test-fixtures';

function makeFile(path: string, mark = path): DiffFile {
  return {
    path,
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 10,
        oldCount: 2,
        newStart: 10,
        newCount: 2,
        header: 'fn demo',
        lines: [
          { type: 'context', oldNo: 10, newNo: 10, text: 'const a = 1;' },
          { type: 'add', oldNo: null, newNo: 11, text: `const b = 2; // ${mark}` },
        ],
      },
    ],
  };
}

function installApi() {
  const viewedFiles: Record<string, string> = {};
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  let files = [makeFile('src/foo.ts'), makeFile('src/bar.ts')];
  const api = {
    getReview: vi.fn().mockImplementation(async (): Promise<Review> =>
      makeReviewOf(
        // Freshly parsed objects on every call, like the real newline-JSON IPC —
        // identical content, new identities. That's exactly what used to make the
        // review drop expanded context on each reload.
        JSON.parse(JSON.stringify(files)),
        {
          viewedFiles: { ...viewedFiles },
          commits: [makeCommit({ sha: 'c1', shortSha: 'c1' }), makeCommit({ sha: 'c2', shortSha: 'c2' })],
        },
      ),
    ),
    // Commit-by-commit review: each commit shows its own version of foo.ts,
    // different content from the other's and from the whole-branch diff above.
    getDiff: vi.fn().mockImplementation(async (_s: unknown, ref: string) => ({
      ref,
      files: ref === 'ALL' ? JSON.parse(JSON.stringify(files)) : [makeFile('src/foo.ts', ref)],
    })),
    headLineMap: vi.fn(stubLineMap),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockImplementation((cb: (evt: { name: string; data: any }) => void) => {
      emit = cb;
      return () => {
        emit = null;
      };
    }),
    // Mirrors the orchestrator: persist, then broadcast the reload event.
    setFileViewed: vi.fn().mockImplementation((_t: string, file: string, hash: string | null) => {
      if (hash) viewedFiles[file] = hash;
      else delete viewedFiles[file];
      emit?.({ name: 'thread:updated', data: { taskId: 't1' } });
    }),
    getDiffContext: vi
      .fn()
      .mockResolvedValue({ lines: Array.from({ length: 5 }, (_, i) => `ctx line ${i}`) }),
    addComment: vi.fn().mockResolvedValue(undefined),
  };
  (window as unknown as { api: typeof api }).api = api;
  return {
    ...api,
    // Stand in for the agent committing on top: same paths, new content, so
    // every "viewed" mark for them goes stale.
    rewriteDiff: () => {
      files = files.map((f) => {
        const next = makeFile(f.path);
        next.hunks[0].lines[1] = { ...next.hunks[0].lines[1], text: 'const b = 3; // reworked' };
        return next;
      });
    },
  };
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
const collapseToggle = (path: string) => fileEl(path).querySelector('.collapse-toggle') as HTMLElement;

const reviewAt = (view: string) => (
  <div className="detail">
    <ReviewView source={{ kind: 'task', taskId: 't1' }} tab="files" view={view} setView={() => {}} onOpenCommit={() => {}} />
  </div>
);
const renderReview = () => render(reviewAt('ALL'));

describe('diff view state', () => {
  let api: ReturnType<typeof installApi>;
  beforeEach(() => {
    api = installApi();
    installDomStubs();
  });
  afterEach(() => {
    localStorage.clear();
  });

  it('survives placing a comment', async () => {
    const user = userEvent.setup();
    renderReview();
    await screen.findByText('src/foo.ts');

    // 1. expand a gap in the first file
    await user.click(fileEl('src/foo.ts').querySelectorAll('.expand-btn')[0] as HTMLElement);
    await vi.waitFor(() => expect(fileEl('src/foo.ts').textContent).toContain('ctx line 0'));

    // 2. collapse the second file
    await user.click(collapseToggle('src/bar.ts'));
    expect(collapseToggle('src/bar.ts').textContent).toBe('▸');
    // The fold is on the file element too, which is what lets the stylesheet
    // drop the header's bottom border so it doesn't double the card's.
    expect(fileEl('src/bar.ts').classList.contains('collapsed')).toBe(true);

    // 3. mark the first file viewed
    await user.click(fileEl('src/foo.ts').querySelector('.viewed-toggle input') as HTMLElement);
    // The mark round-trips through the orchestrator and comes back on the
    // reload its event triggers, so it lands a tick later.
    await vi.waitFor(() => expect(fileEl('src/foo.ts').classList.contains('viewed')).toBe(true));

    // 4. place a comment on a line of the first file (re-expand it first)
    await user.click(collapseToggle('src/foo.ts'));
    const addBtn = fileEl('src/foo.ts').querySelector('.add-comment') as HTMLElement;
    // The composer opens on mousedown-then-window-mouseup (GitHub-style drag
    // range selection), which userEvent.click can't reproduce in one go.
    fireEvent.mouseDown(addBtn);
    await act(async () => {
      fireEvent.mouseUp(window);
    });
    const composer = await vi.waitFor(() => {
      const el = document.querySelector('.composer');
      if (!el) throw new Error('no composer');
      return el as HTMLElement;
    });
    await user.type(composer.querySelector('[contenteditable], textarea') as HTMLElement, 'nit');
    await user.click(screen.getByText('Add comment'));

    // everything should still be where the human left it
    expect(fileEl('src/foo.ts').textContent, 'expanded context survives').toContain('ctx line 0');
    expect(collapseToggle('src/bar.ts').textContent, 'bar.ts still collapsed').toBe('▸');
    expect(fileEl('src/foo.ts').classList.contains('viewed'), 'foo.ts still viewed').toBe(true);
  });

  it('remembers viewed and collapsed files past a reload — but not expanded context', async () => {
    const user = userEvent.setup();
    const first = renderReview();
    await screen.findByText('src/foo.ts');

    await user.click(fileEl('src/foo.ts').querySelectorAll('.expand-btn')[0] as HTMLElement);
    await vi.waitFor(() => expect(fileEl('src/foo.ts').textContent).toContain('ctx line 0'));
    await user.click(collapseToggle('src/bar.ts'));
    await user.click(fileEl('src/foo.ts').querySelector('.viewed-toggle input') as HTMLElement);
    await vi.waitFor(() => expect(fileEl('src/foo.ts').classList.contains('viewed')).toBe(true));

    // reload the window: a fresh mount against the same persisted state
    first.unmount();
    renderReview();
    await screen.findByText('src/foo.ts');

    expect(fileEl('src/foo.ts').classList.contains('viewed'), 'foo.ts still viewed').toBe(true);
    // Folds are seeded by an effect once the review lands (ReviewView's
    // collapse seeding), so they arrive a tick after the file headers this waited
    // on — assert them once that has run, not in the same commit.
    await vi.waitFor(() =>
      expect(collapseToggle('src/foo.ts').textContent, 'viewed ⇒ folded').toBe('▸'),
    );
    expect(collapseToggle('src/bar.ts').textContent, 'bar.ts still collapsed').toBe('▸');
    // Expansions are explicitly session-scoped, so they're gone.
    expect(fileEl('src/foo.ts').textContent).not.toContain('ctx line 0');
  });

  it('unfolds a file again once its viewed mark goes stale', async () => {
    const user = userEvent.setup();
    const first = renderReview();
    await screen.findByText('src/foo.ts');
    await user.click(fileEl('src/foo.ts').querySelector('.viewed-toggle input') as HTMLElement);
    await vi.waitFor(() => expect(collapseToggle('src/foo.ts').textContent).toBe('▸'));

    // the agent commits on top: foo.ts's content — and so its viewed mark — moves on
    api.rewriteDiff();
    first.unmount();
    renderReview();
    await screen.findByText('src/foo.ts');

    expect(fileEl('src/foo.ts').classList.contains('viewed')).toBe(false);
    expect(collapseToggle('src/foo.ts').textContent, 'changed file needs another look').toBe('▾');
  });

  // Reviewing commit-by-commit: a file ticked off in one commit is only viewed
  // *there*. The next commit shows a different change to it, so it arrives
  // unticked and unfolded — and stepping back finds the first commit still
  // ticked off.
  it('keeps a viewed file folded only in the commit it was ticked in', async () => {
    const user = userEvent.setup();
    const { rerender } = render(reviewAt('c1'));
    await screen.findByText('src/foo.ts');

    await user.click(fileEl('src/foo.ts').querySelector('.viewed-toggle input') as HTMLElement);
    await vi.waitFor(() => expect(collapseToggle('src/foo.ts').textContent).toBe('▸'));

    rerender(reviewAt('c2'));
    await vi.waitFor(() =>
      expect(collapseToggle('src/foo.ts').textContent, "c2's change to it is unread").toBe('▾'),
    );
    expect(fileEl('src/foo.ts').classList.contains('viewed')).toBe(false);

    // …and neither is the whole-branch diff, which is a third content again.
    rerender(reviewAt('ALL'));
    await vi.waitFor(() => expect(screen.getByText('src/bar.ts')).toBeTruthy());
    expect(collapseToggle('src/foo.ts').textContent, 'ALL is unread too').toBe('▾');

    rerender(reviewAt('c1'));
    await vi.waitFor(() =>
      expect(collapseToggle('src/foo.ts').textContent, 'c1 is still ticked off').toBe('▸'),
    );
  });
});
