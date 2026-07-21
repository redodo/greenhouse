import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import ReviewView from './ReviewView';
import type { DiffFile, Review, Task } from './env';

function makeFile(path: string): DiffFile {
  return {
    path,
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 1,
        oldCount: 1,
        newStart: 1,
        newCount: 1,
        header: '',
        lines: [{ type: 'context', oldNo: 1, newNo: 1, text: 'x' }],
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

// Deliberately NOT in tree order (dirs-first, alphabetical): this mimics raw
// git diff output, which orders paths lexicographically without grouping
// directories ahead of same-level files.
const RAW_ORDER = ['zeta.ts', 'src/b/two.ts', 'apple.ts', 'src/a/one.ts', 'src/a/zero.ts'];
const TREE_ORDER = ['src/a/one.ts', 'src/a/zero.ts', 'src/b/two.ts', 'apple.ts', 'zeta.ts'];

function makeReview(): Review {
  return {
    task: makeTask(),
    diff: { files: RAW_ORDER.map(makeFile) },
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

describe('diff section order matches the file-tree order', () => {
  beforeEach(() => {
    installApi();
    installDomStubs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders FileDiff sections in the same directories-first, alphabetical order as the sidebar tree', async () => {
    const { container } = render(
      <div className="detail">
        <ReviewView taskId="t1" tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
      </div>,
    );
    await screen.findByText('one.ts');

    const renderedOrder = Array.from(container.querySelectorAll('.diff .file')).map(
      (el) => el.id.replace(/^file:/, ''),
    );
    expect(renderedOrder).toEqual(TREE_ORDER);

    const sidebarOrder = Array.from(container.querySelectorAll('.file-rail .tree-file')).map(
      (el) => el.getAttribute('title') ?? '',
    );
    expect(sidebarOrder).toEqual(TREE_ORDER);
  });
});
