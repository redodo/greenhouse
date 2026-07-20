import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import type { DiffFile, Review, Task } from './env';

function makeFile(): DiffFile {
  return {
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
    cache_read_tokens: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_tokens: 0,
    cost_usd: 0,
    current_turn_tokens_used: null,
    current_turn_cache_read_tokens: null,
    current_turn_input_tokens: null,
    current_turn_output_tokens: null,
    current_turn_cache_creation_tokens: null,
    current_turn_cost_usd: null,
    head_commit: 'deadbeef',
    pending_payload: null,
    error: null,
    context_dirs: null,
    model: null,
    effort: null,
    account_id: null,
    draft_saved: 0,
    paused: 0,
    unread: 0,
    adopted_branch: null,
    scroll_top: null,
    created_at: 0,
  } as Task;
}

function makeReview(): Review {
  return {
    task: makeTask(),
    diff: { files: [makeFile()] },
    diffError: null,
    threads: [],
    commits: [],
    mergeability: 'CLEAN',
    headCommit: 'deadbeef',
    adopted: false,
    adoptedBranch: null,
    viewedFiles: {},
    checks: [],
    checksConfigured: false,
  };
}

function installApi() {
  const api = {
    getReview: vi.fn().mockResolvedValue(makeReview()),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    setFileViewed: vi.fn(),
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

const rect = (top: number, bottom: number): DOMRect =>
  ({ top, bottom, height: bottom - top, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} }) as DOMRect;

describe('mark-as-viewed scroll behavior', () => {
  beforeEach(() => {
    installApi();
    installDomStubs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // ReviewView itself doesn't render the `.detail` scroller (that's its
  // parent, RequestDetail) — wrap it here the same way, since toggleViewed's
  // in-view check walks up to `.detail` to read the scroller's own bounds.
  async function renderInScroller() {
    const { container } = render(
      <div className="detail">
        <ReviewView taskId="t1" tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
      </div>,
    );
    await screen.findByText('src/foo.ts');
    return container;
  }

  it('does not force-scroll when the file header is already visible in the scroller', async () => {
    const user = userEvent.setup();
    const container = await renderInScroller();
    const scroller = container.querySelector('.detail') as HTMLElement;
    const fileEl = screen.getByText('src/foo.ts').closest('.file') as HTMLElement;
    scroller.getBoundingClientRect = () => rect(0, 600);
    fileEl.getBoundingClientRect = () => rect(50, 100); // comfortably inside the scroller's viewport

    const checkbox = screen.getByTitle('Mark file as viewed').querySelector('input') as HTMLInputElement;
    await user.click(checkbox);

    expect(fileEl.scrollIntoView).not.toHaveBeenCalled();
  });

  it('re-anchors the scroll when the file header is scrolled out of view', async () => {
    const user = userEvent.setup();
    const container = await renderInScroller();
    const scroller = container.querySelector('.detail') as HTMLElement;
    const fileEl = screen.getByText('src/foo.ts').closest('.file') as HTMLElement;
    scroller.getBoundingClientRect = () => rect(0, 600);
    fileEl.getBoundingClientRect = () => rect(-400, -350); // scrolled deep past this file already

    const checkbox = screen.getByTitle('Mark file as viewed').querySelector('input') as HTMLInputElement;
    await user.click(checkbox);

    expect(fileEl.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
  });
});
