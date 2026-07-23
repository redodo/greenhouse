import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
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
        oldCount: 1,
        newStart: 1,
        newCount: 1,
        header: 'fn demo',
        lines: [{ type: 'add', oldNo: null, newNo: 1, text: 'const x = 1;' }],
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
    saveSettings: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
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

// Captures the ResizeObserver callback observing `.review-panel` so a test can
// fire it with a fake width, simulating the narrow-container breakpoint that
// in the real app comes from the `@container (max-width: 820px)` CSS rule.
function installResizeObserverSpy() {
  let cb: ResizeObserverCallback | null = null;
  (globalThis as any).ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      cb = callback;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  return {
    fireWidth(width: number) {
      cb?.([{ contentRect: { width } } as ResizeObserverEntry], null as unknown as ResizeObserver);
    },
  };
}

describe("'f' toggles the file tree sidebar", () => {
  beforeEach(() => {
    installApi();
    installDomStubs();
    localStorage.removeItem('filesRailCollapsed');
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function renderFilesTab() {
    render(<ReviewView taskId="t1" tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />);
    await screen.findByText('src/foo.ts');
  }

  it('collapses and expands the rail, and ignores it while typing', async () => {
    const user = userEvent.setup();
    await renderFilesTab();

    expect(screen.getByTitle('Collapse sidebar')).toBeTruthy();
    expect(screen.queryByTitle('Show file tree')).toBeNull();

    await user.keyboard('f');
    expect(screen.getByTitle('Show file tree')).toBeTruthy();
    expect(screen.queryByTitle('Collapse sidebar')).toBeNull();

    await user.keyboard('f');
    expect(screen.getByTitle('Collapse sidebar')).toBeTruthy();
    expect(screen.queryByTitle('Show file tree')).toBeNull();

    // typing "f" into a text field (e.g. the adopt-branch input) must not toggle it
    await user.click(screen.getByTitle('More apply options'));
    const adoptBtn = screen.getByRole('menuitem', { name: /Adopt as branch…/ });
    await user.click(adoptBtn);
    const branchInput = screen.getByDisplayValue(/feature\//);
    await user.clear(branchInput);
    await user.type(branchInput, 'f');
    expect(screen.getByTitle('Collapse sidebar')).toBeTruthy();
  });

  it('opens and closes the mobile overlay sheet instead, on a narrow container', async () => {
    const ro = installResizeObserverSpy();
    const user = userEvent.setup();
    await renderFilesTab();
    act(() => ro.fireWidth(500)); // narrower than the 820px breakpoint

    expect(screen.queryByTitle('Close')).toBeNull();

    await user.keyboard('f');
    expect(screen.getByTitle('Close')).toBeTruthy();

    await user.keyboard('f');
    expect(screen.queryByTitle('Close')).toBeNull();
  });
});
