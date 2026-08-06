// The nav rail's unread marker (App.tsx's `unreadProjects`): an unselected
// project holding an unread request gets a bold, full-strength label; the
// selected one never does, however unread its own requests are.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import type { Project, Task } from './env';
import { makeConfig, makeProject, makeSettings, makeTask } from './test-fixtures';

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

const PROJECTS: Project[] = [
  makeProject({ id: 'p1', name: 'Project One', host_gitdir: '/repo/p1', sort_order: 0 }),
  makeProject({ id: 'p2', name: 'Project Two', host_gitdir: '/repo/p2', sort_order: 1 }),
  makeProject({ id: 'p3', name: 'Project Three', host_gitdir: '/repo/p3', sort_order: 2 }),
];

function installApi(tasks: Task[]) {
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue(tasks),
    listProjects: vi.fn().mockResolvedValue(PROJECTS),
    getConfig: vi.fn().mockResolvedValue(makeConfig({ settings: makeSettings({ lastProjectId: 'p1' }) })),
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
  return { emitEvent: (name: string, data: any) => act(() => emit?.({ name, data })) };
}

// The project names whose rail label is marked unread.
const marked = () =>
  Array.from(document.querySelectorAll<HTMLElement>('.rail-projects .project-item'))
    .filter((el) => el.querySelector('.rail-label.unread'))
    .map((el) => el.title);

describe('nav rail unread projects', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('marks unselected projects holding an unread request, never the selected one', async () => {
    installApi([
      makeTask({ id: 't1', project_id: 'p1', unread: 1 }), // p1 is the selected project
      makeTask({ id: 't2', project_id: 'p2', unread: 1 }),
      makeTask({ id: 't3', project_id: 'p3', unread: 0 }),
    ]);
    render(<App />);
    await waitFor(() => expect(screen.getByTitle('Project Three')).toBeTruthy());
    expect(marked()).toEqual(['Project Two']);
  });

  it('marks a project as soon as one of its requests comes back unread', async () => {
    const { emitEvent } = installApi([makeTask({ id: 't3', project_id: 'p3', unread: 0 })]);
    render(<App />);
    await waitFor(() => expect(screen.getByTitle('Project Three')).toBeTruthy());
    expect(marked()).toEqual([]);
    emitEvent('task:updated', makeTask({ id: 't3', project_id: 'p3', unread: 1 }));
    await waitFor(() => expect(marked()).toEqual(['Project Three']));
  });
});
