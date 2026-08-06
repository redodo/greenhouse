// Drag-and-drop reordering of the nav rail (project-drag.ts): where a drop
// lands, the two limits on where it can be dragged at all, and the handoff from
// the drag's own transforms to the real order arriving from the orchestrator.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import type { Config, Project } from './env';
import { makeProject as fixtureProject } from './test-fixtures';

// jsdom has no layout engine, so the rail's geometry has to be stubbed for a
// drag to have anything to measure: a plain vertical stack of ROW_H-pitched
// items, ROW_ITEM tall each, i.e. the 4px gap `.rail-projects` really has.
const ROW_H = 40;
const ROW_ITEM = 36;
function installLayoutStubs(): void {
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      const parent = this.parentElement;
      if (!parent) return 0;
      return Array.prototype.indexOf.call(parent.children, this) * ROW_H;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetLeft', { configurable: true, get: () => 0 });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 52 });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => ROW_ITEM });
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
      ...patch,
    },
  } as Config;
}

// Four projects, so a drag has neighbors to cross in both directions, plus the
// "Add project" button the rail renders after them (which must stay out of the
// box a project can be dropped into).
const PROJECTS = [
  makeProject('p1', 'Project One', 0),
  makeProject('p2', 'Project Two', 1),
  makeProject('p3', 'Project Three', 2),
  makeProject('p4', 'Project Four', 3),
];

function installApi(projects: Project[]) {
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue([]),
    listProjects: vi.fn().mockResolvedValue(projects),
    getConfig: vi.fn().mockResolvedValue(makeConfig({ lastProjectId: 'p1' })),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    saveSettings: vi.fn().mockResolvedValue(makeConfig({})),
    listCodebaseFiles: vi.fn().mockResolvedValue([]),
    reorderProject: vi.fn().mockResolvedValue(undefined),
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
    emitEvent: (name: string, data: any) => {
      act(() => emit?.({ name, data }));
    },
  };
}

const railItem = (name: string) => screen.getByTitle(name) as HTMLElement;
const railItems = () =>
  Array.from(document.querySelectorAll<HTMLElement>('.rail-projects [data-flip-key]'));
const transformOf = (name: string) => railItem(name).style.transform;

// One whole gesture: press on a project, move the pointer by `dy` (in one step
// past the drag threshold), release. The click the browser fires after a mouseup
// on the same element is part of it — that's what must not select the project.
function drag(name: string, dy: number): void {
  const el = railItem(name);
  fireEvent.mouseDown(el, { button: 0, clientY: 0 });
  fireEvent.mouseMove(window, { clientY: dy });
  fireEvent.mouseUp(window, { clientY: dy });
  fireEvent.click(el);
}

describe('nav rail drag-and-drop reordering', () => {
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

  it('drops a project at the slot it was dragged over, shifting the ones it passed', async () => {
    const { api } = installApi(PROJECTS);
    render(<App />);
    await screen.findByTitle('Project Four');

    const el = railItem('Project One');
    fireEvent.mouseDown(el, { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 95 }); // half onto Three, not yet half onto Four

    // Carried under the pointer, and only on the y axis — nothing here may ever
    // move a project out of the rail.
    expect(transformOf('Project One')).toBe('translateY(95px)');
    expect(el.className).toMatch(/dragging/);
    // The two it crossed have slid up into the space it left; the one it never
    // reached hasn't moved.
    expect(transformOf('Project Two')).toBe('translateY(-40px)');
    expect(transformOf('Project Three')).toBe('translateY(-40px)');
    expect(transformOf('Project Four')).toBe('');

    fireEvent.mouseUp(window, { clientY: 95 });
    expect(api.reorderProject).toHaveBeenCalledWith('p1', 2);
  });

  it('moves a project aside as soon as the dragged one is half on top of it', async () => {
    installApi(PROJECTS);
    render(<App />);
    await screen.findByTitle('Project Four');

    // The rows are ROW_ITEM tall on a ROW_H pitch, so One's bottom edge reaches
    // Two's midpoint after ROW_H - ROW_ITEM / 2 = 22px — the point where the two
    // overlap by half. One pixel short of it Two must still be standing still.
    fireEvent.mouseDown(railItem('Project One'), { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 21 });
    expect(transformOf('Project Two')).toBe('');
    fireEvent.mouseMove(window, { clientY: 22 });
    expect(transformOf('Project Two')).toBe('translateY(-40px)');
  });

  it('moves a project aside at half overlap when dragged upwards too', async () => {
    installApi(PROJECTS);
    render(<App />);
    await screen.findByTitle('Project Four');

    // Same half-overlap the other way, where the leading edge is the dragged
    // item's top rather than its bottom.
    fireEvent.mouseDown(railItem('Project Four'), { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: -21 });
    expect(transformOf('Project Three')).toBe('');
    fireEvent.mouseMove(window, { clientY: -22 });
    expect(transformOf('Project Three')).toBe('translateY(40px)');
  });

  it('tethers a drag at the end of the project list, past the Add button', async () => {
    const { api } = installApi(PROJECTS);
    render(<App />);
    await screen.findByTitle('Project Four');

    // Way past the bottom of the rail: the last project's slot is as far as it
    // goes (the Add button below it is not part of the list), plus the friction
    // allowance — nowhere near the 900px the pointer travelled.
    fireEvent.mouseDown(railItem('Project One'), { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 900 });
    expect(transformOf('Project One')).toBe('translateY(144px)'); // 3 slots + 24px
    fireEvent.mouseUp(window, { clientY: 900 });
    expect(api.reorderProject).toHaveBeenCalledWith('p1', 3);
  });

  it('tethers a drag at the start of the project list', async () => {
    const { api } = installApi(PROJECTS);
    render(<App />);
    await screen.findByTitle('Project Four');

    fireEvent.mouseDown(railItem('Project Four'), { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: -900 });
    expect(transformOf('Project Four')).toBe('translateY(-144px)');
    fireEvent.mouseUp(window, { clientY: -900 });
    expect(api.reorderProject).toHaveBeenCalledWith('p4', 0);
  });

  it('keeps a plain click selecting, and a drag not selecting', async () => {
    const { api } = installApi(PROJECTS);
    render(<App />);
    await screen.findByTitle('Project Four');
    const title = () => document.querySelector('.side-head-title .brand')?.textContent;
    expect(title()).toBe('Project One');

    // A press that never passes the threshold is an ordinary click.
    const two = railItem('Project Two');
    fireEvent.mouseDown(two, { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 2 });
    fireEvent.mouseUp(window, { clientY: 2 });
    fireEvent.click(two);
    await waitFor(() => expect(title()).toBe('Project Two'));
    expect(api.reorderProject).not.toHaveBeenCalled();

    // Reordering a project is not asking to switch to it.
    drag('Project Four', -50);
    expect(api.reorderProject).toHaveBeenCalledWith('p4', 2);
    expect(title()).toBe('Project Two');
  });

  it('hands the rail back to its own layout when the reorder lands, without re-animating it', async () => {
    const animated: HTMLElement[] = [];
    Element.prototype.animate = vi.fn(function (this: HTMLElement) {
      animated.push(this);
      return {} as Animation;
    }) as unknown as typeof Element.prototype.animate;
    const { emitEvent } = installApi(PROJECTS);
    render(<App />);
    await screen.findByTitle('Project Four');
    animated.length = 0;

    drag('Project One', 95);
    expect(transformOf('Project Two')).toBe('translateY(-40px)'); // still standing in for the layout

    // The orchestrator's renumbering arrives, one project:updated per row and so
    // one commit per row — including an intermediate order (p1 and p3 both at 2)
    // the rail must sit through rather than animate.
    emitEvent('project:updated', { ...PROJECTS[1], sort_order: 0 });
    emitEvent('project:updated', { ...PROJECTS[2], sort_order: 1 });
    emitEvent('project:updated', { ...PROJECTS[0], sort_order: 2 });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 120)); // past SETTLE_QUIET_MS
    });

    // Every inline transform is gone, and the rail is in its new order for real.
    for (const el of railItems()) expect(el.style.transform).toBe('');
    expect(railItems().map((el) => el.dataset.flipKey)).toEqual(['p2', 'p3', 'p1', 'p4']);
    expect(railItem('Project One').className).not.toMatch(/dragging/);
    // The items that shifted aside were already sitting where they belong, so
    // only the dropped project animates — a FLIP over the whole rail would drag
    // them backwards through a move the drag itself already played.
    expect(animated.filter((el) => el.classList.contains('project-item'))).toEqual([
      railItem('Project One'),
    ]);
  });
});
