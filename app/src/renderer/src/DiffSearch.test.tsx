import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import type { DiffFile, Review, Task } from './env';

// A synthetic file whose code lines contain a repeated token ("needle") so the
// search has a predictable number of matches to count and step through.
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
          { type: 'context', oldNo: 1, newNo: 1, text: 'const needle = 1;' },
          { type: 'add', oldNo: null, newNo: 2, text: 'const needle = 2;' },
          { type: 'del', oldNo: 3, newNo: null, text: 'const haystack = 3;' },
          { type: 'add', oldNo: null, newNo: 3, text: 'return needle;' },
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
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

// jsdom implements neither the CSS Custom Highlight API nor real layout, so
// stub the pieces DiffSearch touches. `highlights` is a Map-like registry we
// can inspect to prove which ranges got highlighted.
function installDomStubs() {
  const store = new Map<string, unknown>();
  (globalThis as any).Highlight = class {
    ranges: unknown[];
    priority = 0;
    constructor(...ranges: unknown[]) {
      this.ranges = ranges;
    }
  };
  Object.defineProperty(globalThis.CSS, 'highlights', {
    configurable: true,
    value: store,
  });
  Range.prototype.getBoundingClientRect = () =>
    ({ top: 100, bottom: 118, height: 18, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON() {} }) as DOMRect;
  Element.prototype.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  // jsdom ships neither observer; the diff eagerly mounts its files (so the
  // IO never fires) and the search bar just measures its own height.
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
  return store;
}

describe('in-diff search (Ctrl-F)', () => {
  let highlights: Map<string, any>;
  beforeEach(() => {
    installApi();
    highlights = installDomStubs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function renderFilesTab() {
    render(<ReviewView taskId="t1" tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />);
    // wait for the diff to load & render (the file header shows the path)
    await screen.findByText('src/foo.ts');
  }

  it('opens on Ctrl-F, counts matches, highlights, and steps with the counter', async () => {
    const user = userEvent.setup();
    await renderFilesTab();

    // no search bar until Ctrl-F
    expect(screen.queryByPlaceholderText('Search in diff…')).toBeNull();

    await user.keyboard('{Control>}f{/Control}');
    const input = await screen.findByPlaceholderText('Search in diff…');

    await user.type(input, 'needle');
    // three "needle" occurrences across the rendered code cells
    await waitFor(() => expect(screen.getByText('1/3')).toBeTruthy());
    expect((highlights.get('diff-search') as any).ranges.length).toBe(3);
    expect((highlights.get('diff-search-current') as any).ranges.length).toBe(1);

    // Enter → next, wraps around; Shift-Enter → previous
    await user.keyboard('{Enter}');
    expect(screen.getByText('2/3')).toBeTruthy();
    await user.keyboard('{Enter}{Enter}');
    expect(screen.getByText('1/3')).toBeTruthy(); // wrapped 3 → 1
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    expect(screen.getByText('3/3')).toBeTruthy(); // wrapped back 1 → 3
  });

  it('reports no results and closes on Escape', async () => {
    const user = userEvent.setup();
    await renderFilesTab();
    await user.keyboard('{Control>}f{/Control}');
    const input = await screen.findByPlaceholderText('Search in diff…');

    await user.type(input, 'zzzznope');
    await waitFor(() => expect(screen.getByText('No results')).toBeTruthy());

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByPlaceholderText('Search in diff…')).toBeNull());
  });
});
