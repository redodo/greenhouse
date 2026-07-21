import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import type { Config, Project, Task } from './env';

// jsdom has no layout engine, so offsetTop/offsetLeft are normally always 0 —
// useFlipMove (App.tsx) would then never see a position delta and the FLIP
// suppression bugs under test could never actually reproduce. Stub layout as
// a plain vertical stack: each `[data-flip-key]` row/header sits at its index
// among its parent's children times a fixed row height, same as a real list.
const ROW_H = 40;
function installLayoutStubs(): void {
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      const parent = this.parentElement;
      if (!parent) return 0;
      return Array.prototype.indexOf.call(parent.children, this) * ROW_H;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
    configurable: true,
    get: () => 0,
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 100,
  });
}

function installDomStubs(): void {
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
}

function makeProject(id: string, name: string, sortOrder: number): Project {
  return {
    id,
    name,
    host_gitdir: `/repo/${id}`,
    last_used_branch: null,
    context_dirs: null,
    list_scroll: null,
    last_selected_task_id: null,
    codebase_expanded_dirs: null,
    codebase_active_file: null,
    codebase_scroll_top: null,
    codebase_revision: null,
    sort_order: sortOrder,
    created_at: 0,
    updated_at: 0,
  };
}

function makeTask(overrides: Partial<Task> & { id: string; project_id: string }): Task {
  return {
    title: overrides.id,
    request_text: '',
    base_branch: 'main',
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
    head_commit: null,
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
    updated_at: 0,
    ...overrides,
  } as Task;
}

function makeConfig(patch: Partial<Config['settings']>): Config {
  return {
    defaultModel: null,
    models: [],
    efforts: [],
    defaultMaxConcurrent: 1,
    defaultPreviewIdleTimeoutSec: 300,
    accounts: [],
    settings: {
      baseDir: '',
      model: '',
      effort: '',
      maxConcurrent: '1',
      previewIdleTimeoutSec: '60',
      inboxDensity: 'grouped',
      diffLayout: 'unified',
      loadingIndicator: 'morph',
      theme: 'purple',
      mode: 'dark',
      animateProjectIcon: true,
      mainFont: '',
      monoFont: '',
      monoLigatures: true,
      devMode: false,
      lastProjectId: '',
      lastProjectPage: 'requests',
      ...patch,
    },
  } as Config;
}

// Installs window.api with the given tasks/projects/config; anything not
// explicitly listed resolves to undefined so an incidental call doesn't
// crash the render. Returns the captured onEvent callback so tests can push
// task:updated events the same way the orchestrator broadcasts them.
function installApi(opts: { tasks: Task[]; projects: Project[]; config: Config }) {
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue(opts.tasks),
    listProjects: vi.fn().mockResolvedValue(opts.projects),
    getConfig: vi.fn().mockResolvedValue(opts.config),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    saveSettings: vi.fn().mockResolvedValue(opts.config),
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
    emitEvent: (name: string, data: any) => {
      act(() => emit?.({ name, data }));
    },
  };
}

describe('grouped-density sidebar animations', () => {
  beforeEach(() => {
    installLayoutStubs();
    installDomStubs();
    localStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as any).api;
  });

  it('does not replay the collapsed-section arrival pop on an unrelated tab switch', async () => {
    const p1 = makeProject('p1', 'Project One', 0);
    localStorage.setItem('collapsedSections', JSON.stringify(['done']));
    const tasks = [
      makeTask({ id: 't-attn', project_id: 'p1', waiting_for: 'human' }),
      makeTask({ id: 't-done', project_id: 'p1', lifecycle: 'MERGED' }),
    ];
    const config = makeConfig({ lastProjectId: 'p1', lastProjectPage: 'requests' });
    const { emitEvent } = installApi({ tasks, projects: [p1], config });

    render(<App />);
    await screen.findByText('Done');

    const doneHeader = () => screen.getByText('Done').closest('li') as HTMLLIElement;
    expect(doneHeader().querySelector('.tgh-inner')?.className).not.toMatch(/tgh-pop/);

    // A genuine arrival into the collapsed Done section: a second task
    // resolves while the section is folded — the header should pop once.
    emitEvent('task:updated', { ...tasks[1], id: 't-done' });
    emitEvent('task:updated', makeTask({ id: 't-done-2', project_id: 'p1', lifecycle: 'MERGED' }));
    await waitFor(() => {
      expect(doneHeader().querySelector('.tgh-inner')?.className).toMatch(/tgh-pop/);
    });

    // Long after the pop keyframe has finished (well past TGH_POP_RESET_MS),
    // switching to the Codebase tab and back fully unmounts and remounts the
    // request list (see App.tsx's per-project scroll-memory comment) — a
    // plain navigation with no new arrival. The header must not pop again.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    fireEvent.click(screen.getByTitle('Codebase'));
    fireEvent.click(screen.getByTitle('Requests'));
    await screen.findByText('Done');
    expect(doneHeader().querySelector('.tgh-inner')?.className).not.toMatch(/tgh-pop/);
  });

  it('does not FLIP-animate section headers across a project switch', async () => {
    const p1 = makeProject('p1', 'Project One', 0);
    const p2 = makeProject('p2', 'Project Two', 1);
    const tasks = [
      // p1: only "Needs you" + "Done" precede nothing — few rows above Done.
      makeTask({ id: 'p1-attn', project_id: 'p1', waiting_for: 'human' }),
      makeTask({ id: 'p1-done', project_id: 'p1', lifecycle: 'MERGED' }),
      // p2: Draft + Needs you + In progress all precede Done, so the shared
      // "section:done" header key sits at a very different offset than in p1.
      makeTask({
        id: 'p2-draft',
        project_id: 'p2',
        lifecycle: 'DRAFT',
        draft_saved: 1,
        title: 'a draft',
        request_text: 'stuff',
      }),
      makeTask({ id: 'p2-attn', project_id: 'p2', waiting_for: 'human' }),
      makeTask({ id: 'p2-active', project_id: 'p2', lifecycle: 'AWAITING_REVIEW', run_state: 'running' }),
      makeTask({ id: 'p2-done', project_id: 'p2', lifecycle: 'MERGED' }),
    ];
    const config = makeConfig({ lastProjectId: 'p1', lastProjectPage: 'requests' });
    installApi({ tasks, projects: [p1, p2], config });

    const animated: HTMLElement[] = [];
    Element.prototype.animate = vi.fn(function (this: HTMLElement) {
      animated.push(this);
      return {} as Animation;
    }) as unknown as typeof Element.prototype.animate;

    render(<App />);
    await screen.findByText('Done');
    animated.length = 0; // ignore whatever the initial mount measured

    fireEvent.click(screen.getByTitle('Project Two'));
    await screen.findByText('a draft');

    const headersAnimated = animated.filter((el) => el.classList.contains('task-group-header'));
    expect(headersAnimated).toHaveLength(0);
  });
});
