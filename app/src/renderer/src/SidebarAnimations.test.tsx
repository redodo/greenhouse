import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import type { Config, Project, Task } from './env';
import {
  makeConfig as fixtureConfig,
  makeProject as fixtureProject,
  makeTask as fixtureTask,
} from './test-fixtures';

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

const makeProject = (id: string, name: string, sortOrder: number): Project =>
  fixtureProject({ id, name, host_gitdir: `/repo/${id}`, sort_order: sortOrder });

function makeTask(overrides: Partial<Task> & { id: string; project_id: string }): Task {
  return fixtureTask({ title: overrides.id, request_text: '', head_commit: null, ...overrides });
}

function makeConfig(patch: Partial<Config['settings']>): Config {
  return fixtureConfig({
    settings: {
      diffLayout: 'unified',
      loadingIndicator: 'morph',
      theme: 'purple',
      mode: 'dark',
      animateProjectIcon: true,
      monoLigatures: true,
      ...patch,
    },
  });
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
    // Opening a request mounts its conversation and activity feed, which read
    // fields off these answers: the catch-all's undefined would throw there.
    getConversation: vi.fn().mockResolvedValue({ messages: [], suggestions: [] }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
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

  it('does not replay the collapsed-section arrival pop on an unrelated tab switch', async () => {
    const p1 = makeProject('p1', 'Project One', 0);
    localStorage.setItem('collapsedSections:requests:p1', JSON.stringify(['done']));
    const tasks = [
      makeTask({ id: 't-attn', project_id: 'p1', is_waiting_on_user: 1 }),
      makeTask({ id: 't-done', project_id: 'p1', lifecycle: 'MERGED' }),
    ];
    const config = makeConfig({ lastProjectId: 'p1' });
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
      makeTask({ id: 'p1-attn', project_id: 'p1', is_waiting_on_user: 1 }),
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
      makeTask({ id: 'p2-attn', project_id: 'p2', is_waiting_on_user: 1 }),
      makeTask({ id: 'p2-active', project_id: 'p2', lifecycle: 'AWAITING_REVIEW', run_state: 'running' }),
      makeTask({ id: 'p2-done', project_id: 'p2', lifecycle: 'MERGED' }),
    ];
    const config = makeConfig({ lastProjectId: 'p1' });
    installApi({ tasks, projects: [p1, p2], config });

    const animated: HTMLElement[] = [];
    Element.prototype.animate = vi.fn(function (this: HTMLElement) {
      animated.push(this);
      return {} as Animation;
    }) as unknown as typeof Element.prototype.animate;

    render(<App />);
    await screen.findByText('Done');
    animated.length = 0; // ignore whatever the initial mount measured

    fireEvent.click((screen.getByLabelText('Project Two') as HTMLElement));
    await screen.findByText('a draft');

    const headersAnimated = animated.filter((el) => el.classList.contains('task-group-header'));
    expect(headersAnimated).toHaveLength(0);
  });

  it('re-shows a section folded and unfolded again inside the exit animation', async () => {
    const p1 = makeProject('p1', 'Project One', 0);
    const tasks = [makeTask({ id: 't-attn', project_id: 'p1', is_waiting_on_user: 1 })];
    const config = makeConfig({ lastProjectId: 'p1' });
    installApi({ tasks, projects: [p1], config });

    // StrictMode, which is how the app itself renders (main.tsx), because the
    // bug this pins is a state updater run twice for one update.
    render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
    await screen.findByText('Needs you');
    const header = () => screen.getByText('Needs you').closest('li') as HTMLLIElement;

    // Two clicks in quick succession, as a double-click delivers them: the
    // second lands while the row is still playing its exit animation.
    fireEvent.click(header());
    fireEvent.click(header());

    // Past LIST_EXIT_MS, so any exit timer left over from the fold has fired.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    expect(header().className).not.toMatch(/collapsed/);
    expect(screen.getByText('t-attn')).toBeTruthy();
  });
});
