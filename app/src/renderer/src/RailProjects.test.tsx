// The nav rail's per-project marks, on the compact icon-strip items (a disc of
// initials, no label). The corner badge counts the requests an agent is working
// on in that project right now (`runningCounts`), shown from two upwards on
// every project, selected included. Since the item draws no name, its hover tip
// is where the full name is stated, on every project. Selection's accent stripe
// is a pseudo-element (styles.css .project-item.active::before), so it has no
// DOM to assert on here. The unread dot is an element (.rail-unread), drawn on
// the icon's left edge of every project holding an unread request, the selected
// one included, so an item can wear both marks at once.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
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
  return { emitEvent: (name: string, data: any) => act(() => emit?.({ name, data })) };
}

// A rail item is addressed by its accessible name: the button shows two
// initials and no label, so aria-label is where the project's name is.
const railItem = (name: string) =>
  document.querySelector<HTMLElement>(`.rail-projects .project-item[aria-label="${name}"]`);

// The badge count each project's rail item shows, by project name. A project
// with fewer than two running requests has no badge at all, so it is absent from
// this map.
const badges = () =>
  Object.fromEntries(
    Array.from(document.querySelectorAll<HTMLElement>('.rail-projects .project-item'))
      .map((el) => [el.getAttribute('aria-label'), el.querySelector('.rail-badge')?.textContent] as const)
      .filter(([, n]) => n !== undefined),
  );

// Which projects carry the unread dot, by name.
const dotted = () =>
  Array.from(document.querySelectorAll<HTMLElement>('.rail-projects .project-item'))
    .filter((el) => el.querySelector('.rail-unread'))
    .map((el) => el.getAttribute('aria-label'));

const tipText = (): string | null => document.querySelector('.hover-tip')?.textContent ?? null;

describe('nav rail project markers', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    localStorage.clear();
  });

  it('badges a project running two or more requests, the selected one included', async () => {
    installApi([
      // p1 is the selected project, and two of its requests are being worked on.
      makeTask({ id: 't1', project_id: 'p1', run_state: 'running' }),
      makeTask({ id: 't2', project_id: 'p1', run_state: 'running' }),
      makeTask({ id: 't3', project_id: 'p1', run_state: 'idle' }),
      makeTask({ id: 't4', project_id: 'p2', run_state: 'running' }), // one: loader, no number
      makeTask({ id: 't5', project_id: 'p2', run_state: 'running', paused: 1 }), // frozen, so not running
      makeTask({ id: 't6', project_id: 'p3', unread: 1 }), // unread is not what the badge counts
    ]);
    render(<App />);
    await waitFor(() => expect(railItem('Project Three')).toBeTruthy());
    expect(badges()).toEqual({ 'Project One': '2' });
  });

  it('caps the badge at 99+ so it stays inside the rail item', async () => {
    installApi(
      Array.from({ length: 100 }, (_, i) => makeTask({ id: `t${i}`, project_id: 'p2', run_state: 'running' })),
    );
    render(<App />);
    await waitFor(() => expect(railItem('Project Three')).toBeTruthy());
    expect(badges()).toEqual({ 'Project Two': '99+' });
  });

  it('drops the badge again once a second request stops running', async () => {
    const { emitEvent } = installApi([
      makeTask({ id: 't1', project_id: 'p3', run_state: 'running' }),
      makeTask({ id: 't2', project_id: 'p3', run_state: 'running' }),
    ]);
    render(<App />);
    await waitFor(() => expect(badges()).toEqual({ 'Project Three': '2' }));
    emitEvent('task:updated', makeTask({ id: 't2', project_id: 'p3', run_state: 'idle' }));
    await waitFor(() => expect(badges()).toEqual({}));
  });

  it('dots every project holding an unread request, the selected one included', async () => {
    installApi([
      // p1 is the selected project, and gets the dot like any other: the bold
      // title in the list beside the rail can be scrolled or filtered out of
      // view, its icon cannot.
      makeTask({ id: 't1', project_id: 'p1', unread: 1 }),
      makeTask({ id: 't2', project_id: 'p2', unread: 1 }),
      makeTask({ id: 't3', project_id: 'p2', unread: 0 }),
      makeTask({ id: 't4', project_id: 'p3', unread: 0 }),
    ]);
    render(<App />);
    await waitFor(() => expect(railItem('Project Three')).toBeTruthy());
    expect(dotted()).toEqual(['Project One', 'Project Two']);
  });

  it('takes the dot off a project once its last unread request is read', async () => {
    const { emitEvent } = installApi([
      makeTask({ id: 't1', project_id: 'p3', unread: 1 }),
      makeTask({ id: 't2', project_id: 'p3', unread: 1 }),
    ]);
    render(<App />);
    await waitFor(() => expect(dotted()).toEqual(['Project Three']));
    emitEvent('task:updated', makeTask({ id: 't2', project_id: 'p3', unread: 0 }));
    expect(dotted()).toEqual(['Project Three']); // t1 is still unread
    emitEvent('task:updated', makeTask({ id: 't1', project_id: 'p3', unread: 0 }));
    await waitFor(() => expect(dotted()).toEqual([]));
  });

  it('keeps a project\'s dot as it becomes the selected one', async () => {
    installApi([makeTask({ id: 't1', project_id: 'p2', unread: 1 })]);
    render(<App />);
    await waitFor(() => expect(dotted()).toEqual(['Project Two']));
    fireEvent.click(railItem('Project Two')!);
    await waitFor(() => expect(railItem('Project Two')!.classList.contains('active')).toBe(true));
    expect(dotted()).toEqual(['Project Two']);
  });

  it('derives each project a stable tint hue from its name', async () => {
    installApi([]);
    render(<App />);
    await waitFor(() => expect(railItem('Project Three')).toBeTruthy());
    const hues = PROJECTS.map((p) => railItem(p.name)!.style.getPropertyValue('--tint-hue'));
    for (const h of hues) expect(h).toMatch(/^\d+$/);
    // Three names, three hues: the avalanche mix spreads even shared-prefix
    // names, so identical values here would mean the hash is not being fed
    // the name at all.
    expect(new Set(hues).size).toBe(3);
  });
});

describe('nav rail project name tip', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    localStorage.clear();
  });

  it('states the full name on hover: the icon-only item draws it nowhere else', async () => {
    installApi([]);
    render(<App />);
    await waitFor(() => expect(railItem('Project Three')).toBeTruthy());

    fireEvent.mouseEnter(railItem('Project Two')!);
    expect(tipText()).toBe('Project Two');
    fireEvent.mouseLeave(railItem('Project Two')!);
    expect(tipText()).toBe(null);
  });

  it('is dismissed by any press, so it never sits over a drag or the context menu', async () => {
    installApi([]);
    render(<App />);
    await waitFor(() => expect(railItem('Project Three')).toBeTruthy());

    const item = railItem('Project Two')!;
    fireEvent.mouseEnter(item);
    expect(tipText()).toBe('Project Two');
    fireEvent.mouseDown(item);
    expect(tipText()).toBe(null);
  });
});
