// The nav rail's project list scrolls (styles.css's .rail-scroll) and "Add
// project" does not go with it: the button lives outside the scroller, after it,
// so it holds its place at the bottom of the list however far the list is
// scrolled. The rest of the behaviour is CSS (the fades' gradients) or the shared
// measuring hook (ScrollShadow.test.tsx) — what's asserted here is the DOM
// shape both of those rest on, and that a project selected off-screen is
// scrolled back into view.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import type { Project } from './env';
import { makeConfig, makeProject, makeSettings } from './test-fixtures';

const PROJECTS: Project[] = ['One', 'Two', 'Three'].map((n, i) =>
  makeProject({ id: `p${i + 1}`, name: `Project ${n}`, host_gitdir: `/repo/p${i + 1}`, sort_order: i }),
);

function installApi(): void {
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue([]),
    listProjects: vi.fn().mockResolvedValue(PROJECTS),
    getConfig: vi.fn().mockResolvedValue(makeConfig({ settings: makeSettings({ lastProjectId: 'p1' }) })),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    listCodebaseFiles: vi.fn().mockResolvedValue([]),
    onEvent: vi.fn().mockReturnValue(() => {}),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get: (target, prop: string) => (prop in target ? target[prop] : vi.fn().mockResolvedValue(undefined)),
  });
}

describe('nav rail scrolling', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    (globalThis as any).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
    installApi();
  });
  afterEach(() => localStorage.clear());

  it('scrolls the projects and leaves Add project outside that scroller', async () => {
    render(<App />);
    await waitFor(() => expect((screen.getByText('Project Three').closest('button') as HTMLElement)).toBeTruthy());

    const scroller = document.querySelector('.rail-scroll')!;
    const add = document.querySelector('.rail-add')!;
    expect(scroller.querySelector('.rail-projects .project-item')).toBeTruthy();
    expect(scroller.contains(add)).toBe(false);
    // After the scroller, not before it: the button sits under the list.
    expect(add.compareDocumentPosition(scroller) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    // The fades are the wrapper's, sized off the ramps useScrollFade writes
    // there (ScrollShadow.test.tsx covers the ramp itself) — jsdom lays nothing
    // out, so a list that cannot scroll has none of either.
    const wrap = scroller.parentElement!;
    expect(wrap.style.getPropertyValue('--fade-top')).toBe('0.000');
    expect(wrap.style.getPropertyValue('--fade-bottom')).toBe('0.000');
  });

  it('brings a newly selected project back into view', async () => {
    render(<App />);
    await waitFor(() => expect((screen.getByText('Project Three').closest('button') as HTMLElement)).toBeTruthy());
    const into = vi.mocked(Element.prototype.scrollIntoView);
    into.mockClear();

    await act(async () => (screen.getByText('Project Three').closest('button') as HTMLElement).click());
    expect(into.mock.instances.some((el) => (el as unknown as HTMLElement).dataset.flipKey === 'p3')).toBe(true);
  });
});
