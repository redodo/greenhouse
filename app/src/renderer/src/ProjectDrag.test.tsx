// Drag-and-drop reordering of the nav rail (project-drag.ts): where a drop
// lands, the two limits on where it can be dragged at all, and the handoff from
// the drag's own offsets to the real order arriving from the orchestrator.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import type { Config, Project } from './env';
import { makeConfig as fixtureConfig, makeProject as fixtureProject } from './test-fixtures';

// jsdom has no layout engine, so the rail's geometry has to be stubbed for a
// drag to have anything to measure: a plain vertical stack of ROW_H-pitched
// items, ROW_ITEM tall each, i.e. the 4px gap `.rail-projects` really has.
const ROW_H = 40;
const ROW_ITEM = 36;
// How far past either end of the list the friction ever lets an item get:
// OVERSHOOT_SLACK_RATIO of its own height (project-drag.ts).
const SLACK = ROW_ITEM * 0.6;
// Is this element the one a drag is currently carrying, i.e. out of the rail's
// flow and clipped by nothing?
const isLifted = (el: Element): boolean => (el as HTMLElement).style.position === 'fixed';
function installLayoutStubs(): void {
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      const parent = this.parentElement;
      if (!parent) return 0;
      // Only what is in the flow takes a row. A drag lifts the item it carries
      // out of the scroller (`position: fixed`, project-drag.ts) and leaves a
      // stand-in of its own height in its slot, so the column is exactly as tall
      // either way — and the lifted item's own offsetTop is a viewport position
      // nothing reads until it is back in the flow.
      const flow = Array.from(parent.children).filter((el) => !isLifted(el));
      return Math.max(0, flow.indexOf(this)) * ROW_H;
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

// Which elements were animated, in order. The setup file's stub already answers
// with a usable Animation; this only adds the tally, since what the drag has to
// get right is *which* items it animates and when.
function watchAnimations(): HTMLElement[] {
  const animated: HTMLElement[] = [];
  const real = Element.prototype.animate;
  Element.prototype.animate = vi.fn(function (this: HTMLElement, ...args: unknown[]) {
    animated.push(this);
    return (real as (...a: unknown[]) => Animation).apply(this, args);
  }) as unknown as typeof Element.prototype.animate;
  return animated;
}

// Animations that stay in flight until this says otherwise. The setup file's stub
// is over the instant it starts, which is the truth in an engine that paints no
// frames — but a drop's landing is exactly the window in which the carried item
// has been let go of and is still in the air, so a case about what happens *then*
// needs to be able to hold it there.
function holdAnimations(): { land: () => Promise<void> } {
  let waiting: Array<() => void> = [];
  Element.prototype.animate = vi.fn(function () {
    let arrive!: () => void;
    const finished = new Promise<void>((r) => (arrive = r));
    waiting.push(arrive);
    // cancel() resolving too is what the real API does (as a rejection, which
    // project-drag.ts handles identically): whoever waited on a slide that was
    // replaced mid-flight hears about it.
    return { cancel: arrive, finish: arrive, playState: 'running', finished } as unknown as Animation;
  }) as unknown as typeof Element.prototype.animate;
  return {
    land: async () => {
      const arrived = waiting;
      waiting = [];
      arrived.forEach((r) => r());
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    },
  };
}

// The rail's scroller as a window onto a list taller than itself: what the drag's
// autoscroll moves once a project is carried out of it. jsdom lays nothing out, so
// the computed overflow project-drag.ts looks for and the three numbers it reads
// off the element are all stubbed.
function installScrollBox(view: number, content: number): { top: () => number } {
  const el = document.querySelector<HTMLElement>('.rail-scroll')!;
  el.style.overflowY = 'auto';
  let top = 0;
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => view });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => content });
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = Math.max(0, Math.min(content - view, v));
    },
  });
  return { top: () => top };
}

// ...and the frame clock in the test's hands: `run(ms)` fires whatever frame is
// pending with a timestamp that far ahead of the last one, which is what makes
// asserting a scroll *speed* a number rather than a race. Restored between cases
// by the describe's afterEach.
let restoreFrames: (() => void) | null = null;
function takeOverFrames(): { run: (ms: number) => void } {
  let pending: FrameRequestCallback | null = null;
  let now = 1000;
  const realNow = performance.now;
  const realCancel = window.cancelAnimationFrame;
  performance.now = () => now;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    pending = cb;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {
    pending = null;
  });
  restoreFrames = () => {
    performance.now = realNow;
    vi.stubGlobal('requestAnimationFrame', undefined);
    vi.stubGlobal('cancelAnimationFrame', realCancel);
    vi.unstubAllGlobals();
  };
  return {
    run: (ms: number) => {
      now += ms;
      const frame = pending;
      pending = null;
      act(() => frame?.(now));
    },
  };
}

const railItem = (name: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('.rail-projects .project-item')).find(
    (el) => el.getAttribute('aria-label') === name,
  ) as HTMLElement;
const railItems = () =>
  Array.from(document.querySelectorAll<HTMLElement>('.rail-projects [data-flip-key]'));
// The drag positions items with the individual `translate` property, never
// `transform` (project-drag.ts's header says why), so that is what to read.
const offsetOf = (name: string) => railItem(name).style.translate;
// The same, as the number of pixels it translates by: past either end of the
// list the friction curve makes that fractional, so it can't be string-matched.
const dyOf = (name: string) => parseFloat(offsetOf(name).split(/\s+/)[1] ?? '0');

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
  // Both helpers above replace Element.prototype.animate for the rest of the
  // file, so put the setup file's own back between cases: a case that holds its
  // animations open would otherwise leave every later drop hanging in the air.
  const baseAnimate = Element.prototype.animate;
  beforeEach(() => {
    installLayoutStubs();
    installDomStubs();
    localStorage.clear();
  });
  afterEach(() => {
    Element.prototype.animate = baseAnimate;
    restoreFrames?.();
    restoreFrames = null;
  });

  it('drops a project at the slot it was dragged over, shifting the ones it passed', async () => {
    const { api } = installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');

    const el = railItem('Project One');
    fireEvent.mouseDown(el, { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 95 }); // half onto Three, not yet half onto Four

    // Carried under the pointer, and only on the y axis — nothing here may ever
    // move a project out of the rail.
    expect(offsetOf('Project One')).toBe('0 95px');
    expect(el.className).toMatch(/dragging/);
    // The two it crossed have slid up into the space it left; the one it never
    // reached hasn't moved.
    expect(offsetOf('Project Two')).toBe('0 -40px');
    expect(offsetOf('Project Three')).toBe('0 -40px');
    expect(offsetOf('Project Four')).toBe('');

    fireEvent.mouseUp(window, { clientY: 95 });
    expect(api.reorderProject).toHaveBeenCalledWith('p1', 2);
  });

  it('moves a project aside as soon as the dragged one is half on top of it', async () => {
    installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');

    // The rows are ROW_ITEM tall on a ROW_H pitch, so One's bottom edge reaches
    // Two's midpoint after ROW_H - ROW_ITEM / 2 = 22px — the point where the two
    // overlap by half. One pixel short of it Two must still be standing still.
    fireEvent.mouseDown(railItem('Project One'), { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 21 });
    expect(offsetOf('Project Two')).toBe('');
    fireEvent.mouseMove(window, { clientY: 22 });
    expect(offsetOf('Project Two')).toBe('0 -40px');
  });

  it('moves a project aside at half overlap when dragged upwards too', async () => {
    installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');

    // Same half-overlap the other way, where the leading edge is the dragged
    // item's top rather than its bottom.
    fireEvent.mouseDown(railItem('Project Four'), { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: -21 });
    expect(offsetOf('Project Three')).toBe('');
    fireEvent.mouseMove(window, { clientY: -22 });
    expect(offsetOf('Project Three')).toBe('0 40px');
  });

  it('tethers a drag at the end of the project list, past the Add button', async () => {
    const { api } = installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');

    // Way past the bottom of the rail: the last project's slot is as far as it
    // goes (the Add button below it is not part of the list), and even 900px of
    // pointer travel can't get the item a slack (0.6 of its own height) past it.
    fireEvent.mouseDown(railItem('Project One'), { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 900 });
    expect(dyOf('Project One')).toBeGreaterThan(3 * ROW_H);
    expect(dyOf('Project One')).toBeLessThan(3 * ROW_H + SLACK);
    fireEvent.mouseUp(window, { clientY: 900 });
    expect(api.reorderProject).toHaveBeenCalledWith('p1', 3);
  });

  it('tethers a drag at the start of the project list', async () => {
    const { api } = installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');

    fireEvent.mouseDown(railItem('Project Four'), { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: -900 });
    expect(dyOf('Project Four')).toBeLessThan(-3 * ROW_H);
    expect(dyOf('Project Four')).toBeGreaterThan(-(3 * ROW_H + SLACK));
    fireEvent.mouseUp(window, { clientY: -900 });
    expect(api.reorderProject).toHaveBeenCalledWith('p4', 0);
  });

  it('keeps the item moving past the end of the list, with rising friction', async () => {
    installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');

    // Past the last slot (3 * ROW_H of travel) the pointer keeps moving the item:
    // every further step still shows up on screen, each smaller than the last,
    // and the total overshoot stays under half an item.
    const limit = 3 * ROW_H;
    const dyAt = (clientY: number): number => {
      fireEvent.mouseMove(window, { clientY });
      return dyOf('Project One');
    };
    fireEvent.mouseDown(railItem('Project One'), { button: 0, clientY: 0 });
    const seen = [limit, limit + 10, limit + 20, limit + 30, limit + 40].map(dyAt);
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]).toBeGreaterThan(seen[i - 1]); // still moving
      if (i > 1) expect(seen[i] - seen[i - 1]).toBeLessThan(seen[i - 1] - seen[i - 2]); // slower
    }
    expect(seen[0]).toBe(limit);
    expect(seen[seen.length - 1]).toBeLessThan(limit + SLACK);

    // And it is still moving a long way out, not visually frozen a few dozen
    // pixels past the end: another 100px of pointer, 250px past the boundary,
    // is still worth a fraction of a pixel here (an item this stubbed-small has
    // 18px of slack; the real rail's is half again as much).
    const far = dyAt(limit + 250);
    expect(dyAt(limit + 350) - far).toBeGreaterThan(0.3);
  });

  it('keeps a plain click selecting, and a drag not selecting', async () => {
    const { api } = installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');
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

  it('takes the pointer off the page for the length of a drag', async () => {
    installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');
    const dragging = () => document.documentElement.classList.contains('project-dragging');

    // A press below the threshold is still a click, so the page stays live.
    const one = railItem('Project One');
    fireEvent.mouseDown(one, { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 2 });
    expect(dragging()).toBe(false);
    // Past it the pointer belongs to the gesture: nothing the carried project
    // travels over may take a :hover from it.
    fireEvent.mouseMove(window, { clientY: 60 });
    expect(dragging()).toBe(true);
    fireEvent.mouseUp(window, { clientY: 60 });
    expect(dragging()).toBe(false);
  });

  it('hands the rail back to its own layout when the reorder lands, without re-animating it', async () => {
    const animated = watchAnimations();
    const { emitEvent } = installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');

    const one = railItem('Project One');
    fireEvent.mouseDown(one, { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 95 }); // the two it crosses start sliding aside
    animated.length = 0;
    fireEvent.mouseUp(window, { clientY: 95 });
    fireEvent.click(one);

    // Dropping it is what moves it: it is put at the slot it was let go over
    // (two down) straight away, rather than held under the pointer until the
    // orchestrator has answered. The items it displaced were already on their way
    // to where they belong and are left alone.
    expect(offsetOf('Project One')).toBe('0 80px');
    expect(offsetOf('Project Two')).toBe('0 -40px');
    // ...and only the dropped project is animated there, from where the pointer
    // left it. A fresh animation on a neighbour would restart a slide of its own
    // that is very likely still running.
    expect(animated.filter((el) => el.classList.contains('project-item'))).toEqual([
      railItem('Project One'),
    ]);
    expect(railItem('Project One').className).not.toMatch(/dragging/); // let go of

    // The orchestrator's renumbering arrives, one project:updated per row and so
    // one commit per row — including an intermediate order (p1 and p3 both at 2)
    // the rail must sit through rather than animate.
    animated.length = 0;
    emitEvent('project:updated', { ...PROJECTS[1], sort_order: 0 });
    emitEvent('project:updated', { ...PROJECTS[2], sort_order: 1 });
    emitEvent('project:updated', { ...PROJECTS[0], sort_order: 2 });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 120)); // past SETTLE_QUIET_MS
    });

    // Every inline offset is gone, and the rail is in its new order for real.
    for (const el of railItems()) expect(el.style.translate).toBe('');
    expect(railItems().map((el) => el.dataset.flipKey)).toEqual(['p2', 'p3', 'p1', 'p4']);
    // Nothing was animated a second time on the way: every item was already
    // sitting (or on its way to) where the new order puts it, so the handoff has
    // nothing left to play — a FLIP over the whole rail, or a fresh slide from
    // the frozen layout, would drag them back through a move already made.
    expect(animated.filter((el) => el.classList.contains('project-item'))).toEqual([]);

    // ...but only for that one handoff: the next reorder to arrive (a keyboard
    // swap, another window) is an ordinary move again, and FLIP has to be
    // animating it. The drop holds FLIP off for exactly as long as its own
    // offsets stand in for the layout.
    emitEvent('project:updated', { ...PROJECTS[3], sort_order: 1 });
    emitEvent('project:updated', { ...PROJECTS[2], sort_order: 3 });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(railItems().map((el) => el.dataset.flipKey)).toEqual(['p2', 'p4', 'p1', 'p3']);
    const swapped = animated.filter((el) => el.classList.contains('project-item'));
    expect(swapped.length).toBeGreaterThan(0);
  });

  it('eases the rail home when the reorder never lands', async () => {
    const animated = watchAnimations();
    installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');

    drag('Project One', 95);
    animated.length = 0;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 900)); // past COMMIT_TIMEOUT_MS
    });

    // Nothing came back, so the layout the drop predicted is not the one the rail
    // has: every offset comes off and the items it had taken over are eased back
    // to their real slots rather than snapping there.
    for (const el of railItems()) expect(el.style.translate).toBe('');
    expect(railItems().map((el) => el.dataset.flipKey)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(animated.filter((el) => el.classList.contains('project-item'))).toEqual([
      railItem('Project One'),
      railItem('Project Two'),
      railItem('Project Three'),
    ]);
  });

  it('lifts the carried project clear of the scroller, and hands it back once it has landed', async () => {
    const flights = holdAnimations();
    installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');

    const standIn = () => document.querySelector<HTMLElement>('.rail-projects > [aria-hidden="true"]');
    const one = railItem('Project One');
    expect(standIn()).toBeNull();

    fireEvent.mouseDown(one, { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 95 });

    // Out of the flow of the scroller it lives in, so nothing about that box can
    // clip the item as it travels past its edges, and above the two edge fades
    // (z-index 3 — styles.css, .rail-scroll-wrap::before/::after) so neither of
    // them paints over it.
    expect(one.style.position).toBe('fixed');
    expect(Number(one.style.zIndex)).toBeGreaterThan(3);
    // A stand-in of exactly its height holds the slot it left, so the column is
    // laid out as though it had never gone — and it answers for the item in
    // everything that asks the rail where a project is, its flip key included.
    expect(standIn()!.style.height).toBe(`${ROW_ITEM}px`);
    expect(standIn()!.dataset.flipKey).toBe('p1');
    expect(one.dataset.flipKey).toBeUndefined();
    expect(offsetOf('Project Two')).toBe('0 -40px');

    // Let go over the third slot: the item is still lifted for the whole flight
    // into it. Handing it back at the release instead is what would cut it off at
    // the box's edge and drop the fade over it, in one frame, mid-animation.
    fireEvent.mouseUp(window, { clientY: 95 });
    fireEvent.click(one);
    expect(one.className).not.toMatch(/dragging/); // the lift's own styling is off
    expect(one.style.position).toBe('fixed');
    expect(Number(one.style.zIndex)).toBeGreaterThan(3);

    // ...and once it has landed the rail has it back, holding the same place on
    // screen with nothing inline left over but the offset that says so.
    await flights.land();
    expect(one.style.position).toBe('');
    expect(one.style.zIndex).toBe('');
    expect(one.dataset.flipKey).toBe('p1');
    expect(standIn()).toBeNull();
    expect(offsetOf('Project One')).toBe('0 80px');
  });

  it('keeps a project lifted through the ease-home when the reorder never lands', async () => {
    const flights = holdAnimations();
    installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');

    const one = railItem('Project One');
    drag('Project One', 95);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 900)); // past COMMIT_TIMEOUT_MS
    });

    // Nothing came back, so the drop has given up and the rail is easing home —
    // with the carried project still in the air, so it is still lifted: it is the
    // one item whose flight has not finished, and the whole point is that it is
    // never dropped back into the box mid-motion.
    expect(one.style.position).toBe('fixed');
    expect(dyOf('Project One')).toBe(80);
    await flights.land();
    expect(one.style.position).toBe('');
    for (const el of railItems()) expect(el.style.translate).toBe('');
  });

  it('scrolls the list under a project carried out of it, quicker the further out', async () => {
    // Eight projects, so there are slots the window has scrolled past for a drag
    // to reach for, and room to carry one well outside it before the tether's own
    // friction takes over.
    const many = Array.from({ length: 8 }, (_, i) => makeProject(`q${i}`, `Project ${i}`, i));
    installApi(many);
    render(<App />);
    await screen.findByLabelText('Project 7');
    // A window 80px tall: the first two slots are in view, the rest are not.
    const box = installScrollBox(80, 320);
    const frames = takeOverFrames();

    // How far the list scrolls in a frame of a known length, which is what makes
    // these speeds rather than races. It takes two frames: the first tick of a run
    // only starts the clock (see autoScroll in project-drag.ts).
    const inAFrame = (ms: number): number => {
      frames.run(ms);
      const from = box.top();
      frames.run(ms);
      return box.top() - from;
    };

    // Carried down 40px, which leaves its bottom edge at 76 of the window's 80:
    // still inside, so the list has no reason to move however long it is held.
    fireEvent.mouseDown(railItem('Project 0'), { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 40 });
    expect(inAFrame(50)).toBe(0);
    expect(box.top()).toBe(0);

    // 16px out of it, and the list comes to meet the pointer: 800px/s through the
    // same curve the friction is shaped by, i.e. 800 * (1 - 1/sqrt(1 + 2*16/36))
    // ≈ 218px/s here, so a twentieth of a second of it is around 11px.
    fireEvent.mouseMove(window, { clientY: 60 });
    const near = inAFrame(50);
    expect(near).toBeGreaterThan(8);
    expect(near).toBeLessThan(15);

    // Held nearly four times as far out, and the same frame is worth nearly twice
    // as much scrolling — the point of the curve: it keeps rising with the distance
    // rather than switching on at some threshold.
    fireEvent.mouseMove(window, { clientY: 104 });
    const far = inAFrame(50);
    expect(far).toBeGreaterThan(near * 1.5);

    // The pointer standing still is not what moves it: what the item is carried
    // *through* is the list, so the offset it holds grows by exactly what the list
    // scrolled underneath it, and the distance it is outside the box — hence the
    // speed — stays where the pointer put it.
    const before = box.top();
    frames.run(50);
    expect(box.top() - before).toBeCloseTo(far, 0);

    // And the other way: taken back above the top of the window, the list scrolls
    // back the way it came.
    fireEvent.mouseMove(window, { clientY: -200 });
    const highest = box.top();
    expect(inAFrame(50)).toBeLessThan(0);
    expect(box.top()).toBeLessThan(highest);
  });

  it('keeps the carried project within the part of the list in view', async () => {
    const many = Array.from({ length: 8 }, (_, i) => makeProject(`q${i}`, `Project ${i}`, i));
    const { api } = installApi(many);
    render(<App />);
    await screen.findByLabelText('Project 7');
    // Eight slots on a 40px pitch in a window 80px tall: two of them are in view,
    // and the other six are places the pointer cannot reach on its own.
    const box = installScrollBox(80, 320);
    takeOverFrames(); // no frame is ever run here, so nothing scrolls under the item

    fireEvent.mouseDown(railItem('Project 0'), { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 400 });

    // The last slot is 280px down, and that is where 400px of pointer would once
    // have taken the item. The furthest the *window* has a place for it is 44px
    // down (80 tall, less the item's own 36), and the friction lets it no further
    // than a slack past that.
    const room = 80 - ROW_ITEM;
    expect(dyOf('Project 0')).toBeGreaterThan(room);
    expect(dyOf('Project 0')).toBeLessThan(room + SLACK);

    // Pushing twice as far does not get it appreciably further: that is the whole
    // of the friction, and the reason the list has to come to the item instead.
    fireEvent.mouseMove(window, { clientY: 800 });
    expect(dyOf('Project 0')).toBeLessThan(room + SLACK);
    expect(box.top()).toBe(0);

    // ...and so the slot it drops into is one that was on screen while it was
    // being carried, rather than one somewhere below the fold.
    fireEvent.mouseUp(window, { clientY: 800 });
    fireEvent.click(railItem('Project 0'));
    const [, index] = vi.mocked(api.reorderProject).mock.calls[0];
    expect(index * ROW_H).toBeLessThanOrEqual(80);
  });

  it('abandons a drag when the rail changes underneath it', async () => {
    const { emitEvent } = installApi(PROJECTS);
    render(<App />);
    await screen.findByLabelText('Project Four');

    // Half-way through a drag, a project is created in another window: every slot
    // this gesture measured is stale, so it is dropped — and the rail has to be
    // handed back rather than left wedged at the layout the drag was standing in
    // for.
    fireEvent.mouseDown(railItem('Project One'), { button: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientY: 50 });
    expect(offsetOf('Project Two')).toBe('0 -40px');
    emitEvent('project:created', makeProject('p5', 'Project Five', 4));

    await screen.findByLabelText('Project Five');
    for (const el of railItems()) expect(el.style.translate).toBe('');
    expect(railItem('Project One').className).not.toMatch(/dragging/);
    // ...and the rail is draggable again, not stuck behind a gesture that never
    // ended.
    fireEvent.mouseMove(window, { clientY: 90 }); // the abandoned gesture's listener is gone
    expect(offsetOf('Project One')).toBe('');
  });
});
