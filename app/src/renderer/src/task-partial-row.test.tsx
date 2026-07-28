// A `task:updated` is a **partial** task row: the orchestrator withholds the fat
// fields that haven't changed (`request_text` with the human's pasted screenshots
// as inline `data:` URIs, and `pending_payload`), because otherwise every agent
// commit / lifecycle move / mergeability recompute re-ships megabytes to say that
// one small column changed. So the renderer *merges* the payload into the row it
// already holds — and the failure mode if it doesn't is a row whose request is
// suddenly empty (or undefined, which throws in isTouchedDraft).
//
// `request_text` is withheld in a second, stronger sense too: an app-facing row
// only ever carries it for a DRAFT, the one lifecycle that renders it (appTaskRow
// in orchestrator.js). So its absence is only news for a draft.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import { mergeTaskUpdate } from './task-merge';
import type { Config, Project, Task, TaskUpdate } from './env';

function makeProject(id: string): Project {
  return {
    id,
    name: 'Project One',
    host_gitdir: `/repo/${id}`,
    last_used_branch: null,
    context_dirs: null,
    list_scroll: null,
    last_selected_task_id: null,
    codebase_expanded_dirs: null,
    codebase_active_file: null,
    codebase_scroll_top: null,
    codebase_revision: null,
    sort_order: 0,
    memories_enabled: 0,
    created_at: 0,
    updated_at: 0,
  };
}

function makeTask(overrides: Partial<Task> & { id: string }): Task {
  return {
    title: overrides.id,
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
    pending_payload: null,
    draft_saved: 0,
    paused: 0,
    unread: 0,
    adopted_branch: null,
    scroll_top: null,
    created_at: 0,
    updated_at: 0,
    ...overrides,
  } as Task;
}

const CONFIG = {
  accounts: [],
  settings: { lastProjectId: 'p1', lastProjectPage: 'requests', loadingIndicator: 'morph' },
} as unknown as Config;

// What the orchestrator actually puts on the wire for a task whose only change is
// `head_commit`: everything except the withheld columns, stamped with their write
// counts (emitTask/taskUpdatePayload).
function partialUpdate(t: Task, patch: Partial<Task>): TaskUpdate {
  const { request_text: _r, pending_payload: _p, ...rest } = t as Task & { activity_log?: string };
  return { ...rest, ...patch, bulk_rev: { request_text: 0, pending_payload: 0 } };
}

function installApi(tasks: Task[]) {
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue(tasks),
    listProjects: vi.fn().mockResolvedValue([makeProject('p1')]),
    getConfig: vi.fn().mockResolvedValue(CONFIG),
    getTask: vi.fn().mockImplementation(async (id: string) => tasks.find((t) => t.id === id)),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    listCodebaseFiles: vi.fn().mockResolvedValue([]),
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
    api,
    emitEvent: (name: string, data: any) => act(() => emit?.({ name, data })),
  };
}

describe('mergeTaskUpdate', () => {
  const row = makeTask({ id: 't1', request_text: '![shot](data:image/png;base64,AAAA)' });

  it('keeps the withheld fields from the row it merges into', () => {
    const next = mergeTaskUpdate(row, partialUpdate(row, { head_commit: 'cafebabe' }))!;
    expect(next.head_commit).toBe('cafebabe');
    expect(next.request_text).toBe(row.request_text);
    expect(next.pending_payload).toBe(null);
  });

  it('takes a withheld field that is on the wire again', () => {
    const patch = { ...partialUpdate(row, {}), request_text: 'edited', bulk_rev: { request_text: 1 } };
    expect(mergeTaskUpdate(row, patch)!.request_text).toBe('edited');
  });

  it('asks for a refetch when there is no row to merge into', () => {
    // A draft, i.e. a task whose request text we'd be missing.
    const draft = makeTask({ id: 't-d', lifecycle: 'DRAFT', request_text: 'half-composed' });
    expect(mergeTaskUpdate(null, partialUpdate(draft, { lifecycle: 'DRAFT' }))).toBe(null);
    // ...unless the payload withheld nothing, which is what a task's first event
    // (and any consumer's first sight of it) looks like.
    const complete = { ...draft, bulk_rev: { request_text: 0, pending_payload: 0 } };
    expect(mergeTaskUpdate(null, complete as TaskUpdate)).toEqual(
      expect.objectContaining({ id: 't-d', request_text: 'half-composed' }),
    );
  });

  it('builds the row from the event alone once nothing is missing from it', () => {
    // Past DRAFT/CLARIFYING neither withheld field is ever sent (appTaskRow), so a
    // partial for a task we've never seen is already everything we can hold — no
    // round trip needed to complete it.
    const built = mergeTaskUpdate(null, partialUpdate(row, { head_commit: 'cafebabe' }))!;
    expect(built.id).toBe('t1');
    expect(built.head_commit).toBe('cafebabe');
  });

  it('asks for a refetch when our copy predates the withheld value', () => {
    // We hold rev 0 of the clarifying task's payload; this event withheld rev 2 of
    // it, so we missed the event that carried rev 1/2 and our copy is stale.
    const asking = { ...row, lifecycle: 'CLARIFYING', bulk_rev: { request_text: 0, pending_payload: 0 } };
    const patch = {
      ...partialUpdate(asking, { lifecycle: 'CLARIFYING' }),
      bulk_rev: { request_text: 0, pending_payload: 2 },
    };
    expect(mergeTaskUpdate(asking, patch)).toBe(null);
    // Same for a draft's request text, the other field a row can go stale on...
    const draft = { ...row, lifecycle: 'DRAFT', bulk_rev: { request_text: 0, pending_payload: 0 } };
    const draftPatch = {
      ...partialUpdate(draft, { lifecycle: 'DRAFT' }),
      bulk_rev: { request_text: 2, pending_payload: 0 },
    };
    expect(mergeTaskUpdate(draft, draftPatch)).toBe(null);
  });

  it('does not refetch over a field it will never be sent', () => {
    // A draft that just started: its request_text was written on the way (rev 1),
    // but the row is no longer a draft, so no event and no getTask will ever carry
    // that column again. Refetching for it would be a round trip per such event
    // that can't change the answer.
    const held = { ...row, bulk_rev: { request_text: 0, pending_payload: 0 } };
    const patch = {
      ...partialUpdate(row, { head_commit: 'cafebabe' }),
      bulk_rev: { request_text: 1, pending_payload: 0 },
    };
    expect(mergeTaskUpdate(held, patch)!.head_commit).toBe('cafebabe');
  });

  it('treats a payload with no revision stamp as a whole row', () => {
    const whole = makeTask({ id: 't1', request_text: 'replaced wholesale', head_commit: 'cafebabe' });
    expect(mergeTaskUpdate(row, whole)!.request_text).toBe('replaced wholesale');
  });
});

describe('the request list merges partial rows', () => {
  beforeEach(() => {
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
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as any).api;
  });

  it('keeps a draft that only its request text makes non-empty', async () => {
    // An untouched draft is hidden from the sidebar and discarded on navigation,
    // and "touched" is decided from title/request_text — so a partial event that
    // replaced the row instead of merging would make this one disappear.
    const draft = makeTask({
      id: 't-draft',
      title: '',
      lifecycle: 'DRAFT',
      request_text: 'a request with a screenshot in it',
    });
    const { emitEvent } = installApi([draft]);
    render(<App />);
    await screen.findByText('untitled draft');

    emitEvent('task:updated', partialUpdate(draft, { updated_at: 5 }));
    await waitFor(() => expect(screen.getByText('untitled draft')).toBeTruthy());
  });

  it('refetches the row when a partial arrives for a draft it does not have', async () => {
    const known = makeTask({ id: 't1', title: 'Known request' });
    const fresh = makeTask({ id: 't2', title: 'Late draft', lifecycle: 'DRAFT', request_text: 'composing' });
    const { api, emitEvent } = installApi([known, fresh]);
    // listTasks answered before t2 existed.
    api.listTasks = vi.fn().mockResolvedValue([known]);
    render(<App />);
    await screen.findByText('Known request');

    emitEvent('task:updated', partialUpdate(fresh, { lifecycle: 'DRAFT' }));
    // A draft's event withholds the request text, and whether the sidebar shows a
    // draft at all is decided from it — so the row is read back in full rather
    // than shown (or hidden) half-empty.
    await waitFor(() => expect(screen.getByText('Late draft')).toBeTruthy());
    expect(api.getTask).toHaveBeenCalledWith('t2');
  });

  it('shows a request it has never seen straight from the event', async () => {
    const known = makeTask({ id: 't1', title: 'Known request' });
    const fresh = makeTask({ id: 't2', title: 'Late request' });
    const { api, emitEvent } = installApi([known, fresh]);
    api.listTasks = vi.fn().mockResolvedValue([known]);
    render(<App />);
    await screen.findByText('Known request');

    emitEvent('task:updated', partialUpdate(fresh, {}));
    // Nothing is missing from a non-draft partial, so no refetch is needed to
    // complete it.
    await waitFor(() => expect(screen.getByText('Late request')).toBeTruthy());
    expect(api.getTask).not.toHaveBeenCalled();
  });
});
