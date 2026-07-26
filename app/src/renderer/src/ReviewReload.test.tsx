import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import ReviewView from './ReviewView';
import type { DiffFile, Review, Task } from './env';

// The orchestrator broadcasts `task:updated` on every assistant message of a
// running turn (it carries the live token/cost counters). A review left open
// while the agent works used to reload — full getReview, i.e. a git diff
// recompute, then a re-render of every highlighted line — on each one, which is
// what made the "rendering…" spinner flicker in the review bar during turns
// that touch no files at all.

function makeFile(path: string): DiffFile {
  return {
    path,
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

function makeTask(patch: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'demo',
    request_text: 'do a thing',
    base_branch: 'main',
    project_id: 'p1',
    lifecycle: 'WORKING',
    run_state: 'running',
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
    ...patch,
  } as Task;
}

function installApi(task: Task) {
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  let current = task;
  const review = (): Review =>
    ({
      task: current,
      diff: { files: [makeFile('src/foo.ts')] },
      diffError: null,
      threads: [],
      commits: [],
      mergeability: 'CLEAN',
      headCommit: current.head_commit,
      adopted: false,
      adoptedBranch: null,
      viewedFiles: {},
      checks: [],
      checksConfigured: false,
      baseRemote: null,
    }) as Review;
  const api: Record<string, (...a: any[]) => any> = {
    getReview: vi.fn().mockImplementation(() => Promise.resolve(review())),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockImplementation((cb: (evt: { name: string; data: any }) => void) => {
      emit = cb;
      return () => {
        emit = null;
      };
    }),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return vi.fn().mockResolvedValue(undefined);
    },
  });
  return {
    getReview: api.getReview as ReturnType<typeof vi.fn>,
    // Push a task:updated the way the orchestrator does, and keep the next
    // getReview consistent with it.
    emitTask: async (patch: Partial<Task>) => {
      current = { ...current, ...patch };
      await act(async () => {
        emit?.({ name: 'task:updated', data: current });
      });
    },
    // The same event as the orchestrator actually sends it: a partial row, with
    // the fat unchanged fields withheld (emitTask/taskUpdatePayload).
    emitPartial: async (patch: Partial<Task>) => {
      current = { ...current, ...patch };
      const { request_text: _r, pending_payload: _p, ...rest } = current;
      await act(async () => {
        emit?.({
          name: 'task:updated',
          data: { ...rest, bulk_rev: { request_text: 0, pending_payload: 0, activity_log: 0 } },
        });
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

describe('review reloads while the agent works', () => {
  beforeEach(() => {
    installDomStubs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as any).api;
  });

  it('ignores task:updated events that only move the usage counters', async () => {
    const { getReview, emitTask } = installApi(makeTask());
    render(<ReviewView taskId="t1" tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />);
    await screen.findByText('src/foo.ts');
    expect(getReview).toHaveBeenCalledTimes(1);

    // 20 assistant messages worth of token/cost updates — exactly what a
    // working turn streams even when it never touches a file.
    for (let i = 1; i <= 20; i++) {
      await emitTask({ tokens_used: i * 1000, cost_usd: i * 0.01, updated_at: i } as Partial<Task>);
    }
    expect(getReview).toHaveBeenCalledTimes(1);
    expect(screen.queryByTitle('Rendering the diff…')).toBeNull();
  });

  it('still reloads when the agent commits (head_commit moves)', async () => {
    const { getReview, emitTask } = installApi(makeTask());
    render(<ReviewView taskId="t1" tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />);
    await screen.findByText('src/foo.ts');

    await emitTask({ head_commit: 'cafebabe' });
    expect(getReview).toHaveBeenCalledTimes(2);
  });

  it('reads a partial row directly — a withheld fat field is not a change', async () => {
    // `task:updated` withholds request_text/pending_payload/activity_log while
    // they haven't changed, and the review derives nothing from any of them: the
    // signature it compares must be unaffected by their absence (no reload), and
    // still catch a commit in the same partial shape.
    const { getReview, emitPartial } = installApi(makeTask());
    render(<ReviewView taskId="t1" tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />);
    await screen.findByText('src/foo.ts');
    expect(getReview).toHaveBeenCalledTimes(1);

    await emitPartial({ tokens_used: 5000, updated_at: 3 } as Partial<Task>);
    expect(getReview).toHaveBeenCalledTimes(1);

    await emitPartial({ head_commit: 'cafebabe' });
    expect(getReview).toHaveBeenCalledTimes(2);
  });

  it('still reloads when the turn ends (run_state/lifecycle move)', async () => {
    const { getReview, emitTask } = installApi(makeTask());
    render(<ReviewView taskId="t1" tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />);
    await screen.findByText('src/foo.ts');

    await emitTask({ run_state: 'idle', lifecycle: 'AWAITING_REVIEW' });
    expect(getReview).toHaveBeenCalledTimes(2);
  });
});
