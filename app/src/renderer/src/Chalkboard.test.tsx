import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Chalkboard from './Chalkboard';
import { CHALK_W, ERASER_R, parseBoard, serializeBoard, type Board } from './chalkboard-model';

// The project chalkboard as a component: which button does what, when the wipe
// button and the pane's guidance are on screen, and what reaches the project's
// stored board. The canvas itself paints nothing here (jsdom has no 2D context,
// see src/renderer/test/setup.ts) — what's ON the board is chalkboard.ts's job
// and is covered in chalkboard.test.ts.

function installApi(stored: string | null = null) {
  const api = {
    getChalkboard: vi.fn().mockResolvedValue(stored),
    saveChalkboard: vi.fn().mockResolvedValue(undefined),
  };
  (window as unknown as { api: typeof api }).api = api;
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  return api;
}

const board = (): HTMLElement => document.querySelector('.chalkboard') as HTMLElement;
const wipeButton = (): HTMLElement | null => screen.queryByTitle('Wipe the chalkboard');

// press → move → release with one mouse button, as the board's pointer handlers
// see it. jsdom reports a zero-origin rect for everything, so client coordinates
// are board coordinates.
function stroke(button: number, points: [number, number][]): void {
  const el = board();
  const [[x0, y0], ...rest] = points;
  fireEvent.pointerDown(el, { button, pointerId: 1, clientX: x0, clientY: y0 });
  for (const [x, y] of rest) fireEvent.pointerMove(el, { button, pointerId: 1, clientX: x, clientY: y });
  const [lx, ly] = points[points.length - 1];
  fireEvent.pointerUp(el, { button, pointerId: 1, clientX: lx, clientY: ly });
}

// The board from the next save after the `since`th, parsed back — `since` being
// how many saves had happened before whatever gesture is being waited on, so a
// test that acts twice doesn't read the first save back for the second act. The
// save is debounced (SAVE_MS), so the wait has to comfortably clear it —
// Testing Library's 1s default is only 2.5x it, which is not much margin on a
// loaded machine.
async function saved(api: { saveChalkboard: ReturnType<typeof vi.fn> }, since = 0): Promise<Board> {
  await waitFor(() => expect(api.saveChalkboard.mock.calls.length).toBeGreaterThan(since), {
    timeout: 4000,
  });
  const calls = api.saveChalkboard.mock.calls;
  return parseBoard(calls[calls.length - 1][1]);
}

// A board with one horizontal line across y=100, as the stored text would be.
const LINE = serializeBoard({
  strokes: [{ w: CHALK_W, p: [0, 100, 50, 100, 100, 100, 150, 100, 200, 100] }],
  view: { x: 0, y: 0 },
  zoom: 1,
});

describe('project chalkboard', () => {
  afterEach(() => {
    // Unmount before the stub goes: the board flushes an unsaved doodle on the
    // way out, so tearing `window.api` down first would only ever fail here.
    cleanup();
    vi.restoreAllMocks();
    delete (window as { api?: unknown }).api;
  });

  it('carries the pane’s own guidance until something is chalked on it', async () => {
    const api = installApi();
    render(<Chalkboard projectId="p1" />);
    await waitFor(() => expect(api.getChalkboard).toHaveBeenCalledWith('p1'));

    expect(screen.getByText('Select a request, or create a new one.')).toBeInTheDocument();
    expect(document.querySelector('.chalk-hint.gone')).toBeNull();
    expect(wipeButton()).toBeNull(); // nothing to wipe yet

    stroke(0, [
      [10, 10],
      [40, 30],
      [80, 60],
    ]);

    // The wipe button is the request's own ask: it appears once there is chalk.
    expect(wipeButton()).not.toBeNull();
    expect(document.querySelector('.chalk-hint.gone')).not.toBeNull();
  });

  it('opens on the board the project was left with', async () => {
    const api = installApi(LINE);
    render(<Chalkboard projectId="p1" />);
    await waitFor(() => expect(wipeButton()).not.toBeNull());
    expect(api.getChalkboard).toHaveBeenCalledWith('p1');
    expect(document.querySelector('.chalk-hint.gone')).not.toBeNull();
  });

  it('stores a left-drag as a stroke, so it survives an app restart', async () => {
    const api = installApi();
    render(<Chalkboard projectId="p1" />);
    await waitFor(() => expect(api.getChalkboard).toHaveBeenCalled());

    stroke(0, [
      [10, 10],
      [40, 30],
      [80, 60],
    ]);

    const board = await saved(api);
    expect(api.saveChalkboard.mock.calls[0][0]).toBe('p1');
    expect(board.strokes).toHaveLength(1);
    expect(board.strokes[0].p).toEqual([10, 10, 40, 30, 80, 60]);
  });

  it('rubs out what a right-drag passes over, and leaves the rest', async () => {
    const api = installApi(LINE);
    render(<Chalkboard projectId="p1" />);
    await waitFor(() => expect(wipeButton()).not.toBeNull());

    // Straight down the middle of the line: it comes back as two pieces, cut on
    // the eraser's own rim — a radius either side of the sweep's ends — rather
    // than at the stored points, which sit 50 apart. Written in terms of
    // ERASER_R so retuning the duster doesn't need this rewritten, only rerun.
    stroke(2, [
      [100, 100],
      [102, 100],
    ]);

    const board = await saved(api);
    expect(board.strokes).toHaveLength(2);
    expect(board.strokes[0].p).toEqual([0, 100, 50, 100, 100 - ERASER_R, 100]);
    expect(board.strokes[1].p).toEqual([102 + ERASER_R, 100, 150, 100, 200, 100]);
  });

  it('shows how far the eraser reaches while it is rubbing, and not after', async () => {
    installApi(LINE);
    render(<Chalkboard projectId="p1" />);
    await waitFor(() => expect(wipeButton()).not.toBeNull());
    const ring = document.querySelector('.chalk-eraser') as HTMLElement;
    expect(ring.classList.contains('on')).toBe(false);

    fireEvent.pointerDown(board(), { button: 2, pointerId: 1, clientX: 100, clientY: 100 });
    expect(ring.classList.contains('on')).toBe(true);
    expect(ring.style.transform).toBe(`translate(${100 - ERASER_R}px, ${100 - ERASER_R}px)`); // centred on the pointer

    fireEvent.pointerUp(board(), { button: 2, pointerId: 1, clientX: 100, clientY: 100 });
    expect(ring.classList.contains('on')).toBe(false);
  });

  it('moves the viewport on a middle-drag without disturbing the chalk', async () => {
    const api = installApi(LINE);
    render(<Chalkboard projectId="p1" />);
    await waitFor(() => expect(wipeButton()).not.toBeNull());

    stroke(1, [
      [200, 200],
      [170, 190],
      [140, 180],
    ]);

    const board = await saved(api);
    // Dragging the board right/down moves the viewport the other way.
    expect(board.view).toEqual({ x: 60, y: 20 });
    expect(board.strokes).toHaveLength(1);
    expect(board.strokes[0].p).toEqual(parseBoard(LINE).strokes[0].p);
  });

  it('zooms about the cursor on the wheel, and remembers it', async () => {
    const api = installApi(LINE);
    render(<Chalkboard projectId="p1" />);
    await waitFor(() => expect(wipeButton()).not.toBeNull());

    // Board point under the cursor before: at zoom 1 with no pan, itself.
    fireEvent.wheel(board(), { deltaY: -100, clientX: 300, clientY: 200 });

    const board1 = await saved(api);
    expect(board1.zoom).toBeGreaterThan(1);
    // Whatever it magnified to, the point under (300, 200) has not moved.
    expect(300 / board1.zoom + board1.view.x).toBeCloseTo(300, 6);
    expect(200 / board1.zoom + board1.view.y).toBeCloseTo(200, 6);
    expect(board1.strokes[0].p).toEqual(parseBoard(LINE).strokes[0].p); // chalk untouched
  });

  it('leaves ctrl+wheel to the app’s own window zoom', () => {
    installApi();
    render(<Chalkboard projectId="p1" />);
    // Not cancelled here, so zoom-wheel.ts's window listener still gets it.
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, ctrlKey: true });
    expect(fireEvent(board(), wheel)).toBe(true);
  });

  it('draws in board units through the zoom, at the one chalk width', async () => {
    // Starts from a board with a line on it: an EMPTY board is stored as
    // nothing at all (see the wipe), zoom included, so there would be no zoom
    // to come back and read.
    const api = installApi(LINE);
    render(<Chalkboard projectId="p1" />);
    await waitFor(() => expect(wipeButton()).not.toBeNull());

    // Magnify about the origin, so screen coordinates are simply zoom x board.
    fireEvent.wheel(board(), { deltaY: -200, clientX: 0, clientY: 0 });
    const zoom = (await saved(api)).zoom;
    expect(zoom).toBeGreaterThan(1.2);

    const saves = api.saveChalkboard.mock.calls.length;
    stroke(0, [
      [0, 0],
      [100, 60],
    ]);

    const after = await saved(api, saves);
    expect(after.strokes).toHaveLength(2);
    const drawn = after.strokes[1];
    // A 100px drag on screen is 100/zoom of board — magnified chalk covers less
    // board, which is what stops a zoomed-in line being a fat one.
    expect(drawn.p[2]).toBeCloseTo(100 / zoom, 1);
    expect(drawn.p[3]).toBeCloseTo(60 / zoom, 1);
    expect(drawn.w).toBe(CHALK_W); // …and the same width as any other
    expect(after.strokes[0].w).toBe(CHALK_W); // including the one drawn unzoomed
  });

  it('keeps the duster one size on screen, whatever the zoom', async () => {
    const api = installApi(LINE);
    render(<Chalkboard projectId="p1" />);
    await waitFor(() => expect(wipeButton()).not.toBeNull());

    // Zoom OUT about the origin, so screen coordinates stay zoom x board.
    fireEvent.wheel(board(), { deltaY: 200, clientX: 0, clientY: 0 });
    const zoom = (await saved(api)).zoom;
    expect(zoom).toBeLessThan(0.9);

    const saves = api.saveChalkboard.mock.calls.length;
    const ring = document.querySelector('.chalk-eraser') as HTMLElement;
    // Press without travel on the board point (100, 100), which is where the
    // shrunken screen now shows it.
    fireEvent.pointerDown(board(), { button: 2, pointerId: 1, clientX: 100 * zoom, clientY: 100 * zoom });

    // The ring is the same circle it is at zoom 1: the eraser is the hand, not
    // something lying on the board…
    expect(ring.style.width).toBe(`${ERASER_R * 2}px`);
    // …so the bite it takes out of the line is BIGGER in board units: a radius
    // on screen is a radius over zoom of board.
    const after = await saved(api, saves);
    expect(after.strokes[0].p[4]).toBeCloseTo(100 - ERASER_R / zoom, 0);
    expect(after.strokes[1].p[0]).toBeCloseTo(100 + ERASER_R / zoom, 0);

    fireEvent.pointerUp(board(), { button: 2, pointerId: 1, clientX: 100 * zoom, clientY: 100 * zoom });
  });

  it('wipes to a blank board, stored as nothing at all', async () => {
    const api = installApi(LINE);
    render(<Chalkboard projectId="p1" />);
    await waitFor(() => expect(wipeButton()).not.toBeNull());

    // Pressed as a pointer really presses it: the button sits on the slate, and
    // the board must neither draw a dot under it nor capture the pointer out
    // from under its own click.
    const button = wipeButton()!;
    fireEvent.pointerDown(button, { button: 0, pointerId: 1, clientX: 700, clientY: 20 });
    fireEvent.pointerUp(button, { button: 0, pointerId: 1, clientX: 700, clientY: 20 });
    fireEvent.click(button);

    expect(api.saveChalkboard).toHaveBeenCalledWith('p1', null);
    expect(wipeButton()).toBeNull();
    expect(screen.getByText('Select a request, or create a new one.')).toBeInTheDocument();
    expect(document.querySelector('.chalk-hint.gone')).toBeNull();
  });

  it('writes out an unsaved board when the pane goes away', async () => {
    const api = installApi();
    const { unmount } = render(<Chalkboard projectId="p1" />);
    await waitFor(() => expect(api.getChalkboard).toHaveBeenCalled());

    stroke(0, [
      [10, 10],
      [40, 30],
    ]);
    // Selecting a request unmounts the board mid-debounce — that must not be
    // how a doodle is lost.
    unmount();
    expect(api.saveChalkboard).toHaveBeenCalledTimes(1);
    expect(parseBoard(api.saveChalkboard.mock.calls[0][1]).strokes).toHaveLength(1);
  });

  it('keeps its buttons to itself — no context menu, no middle-click autoscroll', async () => {
    const api = installApi();
    render(<Chalkboard projectId="p1" />);
    await waitFor(() => expect(api.getChalkboard).toHaveBeenCalled());
    // fireEvent answers false when the handler called preventDefault().
    expect(fireEvent.contextMenu(board(), { button: 2 })).toBe(false);
    expect(fireEvent.mouseDown(board(), { button: 1 })).toBe(false);
    // No fireEvent.auxClick in this Testing Library — build the event by hand.
    const aux = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
    expect(fireEvent(board(), aux)).toBe(false);
  });
});
