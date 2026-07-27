import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import type { DiffFile, Review, Task } from './env';

function makeFile(path: string): DiffFile {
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
          { type: 'add', oldNo: null, newNo: 11, text: `const b = 2; // ${path}` },
        ],
      },
    ],
  };
}

function makeTask(): Task {
  return {
    id: 't1',
    title: 'demo',
    request_text: 'do a thing',
    base_branch: 'main',
    project_id: 'p1',
    lifecycle: 'AWAITING_REVIEW',
    run_state: 'idle',
    phase: null,
    waiting_for: null,
    mergeability: 'CLEAN',
    tokens_used: 0,
    cost_usd: 0,
    head_commit: 'deadbeef',
    paused: 0,
    unread: 0,
    adopted_branch: null,
    scroll_top: null,
    created_at: 0,
  } as unknown as Task;
}

function installApi() {
  const viewedFiles: Record<string, string> = {};
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  let files = [makeFile('src/foo.ts'), makeFile('src/bar.ts')];
  const api = {
    getReview: vi.fn().mockImplementation(
      async (): Promise<Review> =>
        ({
          task: makeTask(),
          // Freshly parsed objects on every call, like the real newline-JSON
          // IPC — identical content, new identities. That's exactly what used
          // to make the review drop expanded context on each reload.
          diff: { files: JSON.parse(JSON.stringify(files)) },
          diffError: null,
          threads: [],
          commits: [],
          mergeability: 'CLEAN',
          headCommit: 'deadbeef',
          adopted: false,
          adoptedBranch: null,
          viewedFiles: { ...viewedFiles },
          checks: [],
          checksConfigured: false,
        }) as unknown as Review,
    ),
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

const renderReview = () =>
  render(
    <div className="detail">
      <ReviewView taskId="t1" tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
    </div>,
  );

describe('diff view state', () => {
  let api: ReturnType<typeof installApi>;
  beforeEach(() => {
    api = installApi();
    installDomStubs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as any).api;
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
    expect(collapseToggle('src/foo.ts').textContent, 'viewed ⇒ folded').toBe('▸');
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
});
