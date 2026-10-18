import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LiveRevisionWindow from './LiveRevisionWindow';
import TitleBar from './TitleBar';

// The window a Live Revision runs in (design/live-revision-spike.md §5.3): it
// launches as it opens, and the wait is legible while it does — the build's own
// log while it builds, the container's while it starts, and the failure itself
// rather than a blank frame. The button that opens it is LiveRevision.test.tsx.
//
// The window is all frame: it names the revision through the title, which is the
// window's own title bar strip, and offers "Open in browser" as a button in that
// strip (titlebar-action.ts). The tests that need the button therefore render a
// TitleBar beside the window, the way main.tsx does.

afterEach(cleanup);

function installApi(over: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    liveRevisionAvailability: vi.fn().mockResolvedValue({
      key: 'task:t1',
      available: true,
      local: false,
      revision: 'abc1234',
      reason: null,
      phase: 'idle',
    }),
    launchLiveRevision: vi.fn().mockResolvedValue({ url: 'http://127.0.0.1:20011/', hostPort: 20011 }),
    openExternal: vi.fn(),
    // The frame waits on this: the origin it is about to load is a recycled host
    // port, so what the previous occupant left in Chromium's cache goes first
    // (preview-modal.tsx).
    forgetPreviewOrigin: vi.fn().mockResolvedValue(true),
    serverExitInfo: vi.fn().mockResolvedValue(null),
    onEvent: vi.fn(() => () => {}),
    // What a TitleBar rendered beside the window calls (see below).
    setTitleBarColors: vi.fn(),
    onFullScreen: vi.fn(() => () => {}),
    // The zoom the window frames the revision at: steps arrive from the main
    // process, and the window's own factor is what they are relative to
    // (frame-zoom.ts).
    onFrameZoom: vi.fn(() => () => {}),
    zoomFactor: vi.fn(() => 1),
    ...over,
  } as Record<string, ReturnType<typeof vi.fn>>;
  (window as unknown as { api: unknown }).api = api;
  return api;
}

beforeEach(() => installApi());

const SOURCE = { kind: 'task' as const, taskId: 't1' };

it('shows the build log while it builds, then frames the running revision', async () => {
  let emit: ((evt: { name: string; data: unknown }) => void) | null = null;
  let resolveLaunch: ((v: { url: string; hostPort: number }) => void) | null = null;
  const api = installApi({
    onEvent: vi.fn((cb) => {
      emit = cb as typeof emit;
      return () => {};
    }),
    launchLiveRevision: vi.fn(
      () => new Promise((res) => (resolveLaunch = res as typeof resolveLaunch)),
    ),
  });
  render(<LiveRevisionWindow source={SOURCE} label="Rename two" />);

  // Opening the window IS the launch — nothing else is pressed.
  await waitFor(() => expect(api.launchLiveRevision).toHaveBeenCalledWith(SOURCE));
  expect(screen.getByText(/Building the image/)).toBeTruthy();
  // …and it names the revision it is of, in the window title, which is all the
  // naming there is now that the window has no header bar of its own.
  expect(document.querySelector('.preview-modal-head')).toBeNull();
  expect(document.title).toBe('Live Revision — Rename two');

  // The build narrates itself into the loader — the long wait is the build, and
  // this is what fills it.
  await waitFor(() => expect(api.liveRevisionAvailability).toHaveBeenCalled());
  act(() =>
    emit?.({
      name: 'live_revision:status',
      data: { key: 'task:t1', phase: 'building', log: 'STEP 3/9: RUN bun install' },
    }),
  );
  await waitFor(() => expect(screen.getByLabelText('Live Revision log')).toBeTruthy());
  expect(screen.getByLabelText('Live Revision log').textContent).toContain('bun install');

  // …and the started container keeps narrating into the same box while it seeds
  // its data, below the separator the orchestrator appended.
  act(() =>
    emit?.({
      name: 'live_revision:status',
      data: {
        key: 'task:t1',
        phase: 'starting',
        log: 'STEP 3/9: RUN bun install\n──── container output ────\nseeding 200 requests',
      },
    }),
  );
  await waitFor(() => expect(screen.getByText(/Starting the container/)).toBeTruthy());
  expect(screen.getByLabelText('Live Revision log').textContent).toContain('seeding 200 requests');

  await act(async () => resolveLaunch?.({ url: 'http://127.0.0.1:20011/', hostPort: 20011 }));
  await waitFor(() => expect(document.querySelector('.preview-modal-frame')).toBeTruthy());
  expect(document.querySelector('.preview-modal-frame')?.getAttribute('src')).toBe(
    'http://127.0.0.1:20011/',
  );
});

it('ignores another revision building in another window', async () => {
  let emit: ((evt: { name: string; data: unknown }) => void) | null = null;
  installApi({
    onEvent: vi.fn((cb) => {
      emit = cb as typeof emit;
      return () => {};
    }),
    launchLiveRevision: vi.fn(() => new Promise(() => {})),
  });
  const api = window.api as unknown as Record<string, ReturnType<typeof vi.fn>>;
  render(<LiveRevisionWindow source={SOURCE} label="Rename two" />);
  await waitFor(() => expect(api.liveRevisionAvailability).toHaveBeenCalled());

  // The orchestrator broadcasts every Live Revision's progress to every window,
  // so a window that took a key's word for it would show its neighbour's build.
  act(() =>
    emit?.({
      name: 'live_revision:status',
      data: { key: 'codebase:p1:9f41c0b', phase: 'building', log: 'STEP 1/4: FROM node:22' },
    }),
  );
  expect(screen.queryByLabelText('Live Revision log')).toBeNull();
  expect(screen.getByText(/Building the image/)).toBeTruthy();
});

it('forgets the recycled origin before framing it, and waits for that', async () => {
  let forgotten: ((v: boolean) => void) | null = null;
  const api = installApi({
    forgetPreviewOrigin: vi.fn(() => new Promise((res) => (forgotten = res as typeof forgotten))),
  });
  render(<LiveRevisionWindow source={SOURCE} label="Rename two" />);

  await waitFor(() => expect(api.forgetPreviewOrigin).toHaveBeenCalledWith('http://127.0.0.1:20011/'));
  // Still no frame: loading it now is what let another project's cached app
  // answer for this revision on the same host port.
  expect(document.querySelector('.preview-modal-frame')).toBeNull();
  await act(async () => forgotten?.(true));
  await waitFor(() => expect(document.querySelector('.preview-modal-frame')).toBeTruthy());
});

it('frames the revision even when the origin could not be cleared', async () => {
  installApi({ forgetPreviewOrigin: vi.fn().mockRejectedValue(new Error('no such session')) });
  render(<LiveRevisionWindow source={SOURCE} label="Rename two" />);
  await waitFor(() => expect(document.querySelector('.preview-modal-frame')).toBeTruthy());
});

it('reports a failed build in the window, with the failure itself and a retry', async () => {
  const api = installApi({
    launchLiveRevision: vi
      .fn()
      .mockRejectedValue(new Error('podman build failed: no such file .greenhouse/live-revision/start.sh')),
  });
  render(<LiveRevisionWindow source={SOURCE} label="Rename two" />);
  await waitFor(() => expect(screen.getByText(/Live Revision failed/)).toBeTruthy());
  expect(screen.getByText(/no such file/)).toBeTruthy();
  // No frame: a failed launch must not leave a blank iframe looking like a demo.
  expect(document.querySelector('.preview-modal-frame')).toBeNull();

  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(api.launchLiveRevision.mock.calls.length).toBe(2);
});

it('says so rather than launching nothing when its own URL carried no source', async () => {
  const api = installApi();
  render(<LiveRevisionWindow source={null} label="this revision" />);
  await waitFor(() => expect(screen.getByText(/opened without a revision/)).toBeTruthy());
  expect(api.launchLiveRevision).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

// "Open in browser" was the one part of the removed header bar the title bar
// could not already do, so the window publishes it as a button in the strip
// (titlebar-action.ts). It arrives with the running revision: while the image is
// still building there is no port to open.
it('offers "Open in browser" in the title bar once the revision is running', async () => {
  let resolveLaunch: ((v: { url: string; hostPort: number }) => void) | null = null;
  const api = installApi({
    launchLiveRevision: vi.fn(
      () => new Promise((res) => (resolveLaunch = res as typeof resolveLaunch)),
    ),
  });
  render(
    <>
      <TitleBar />
      <LiveRevisionWindow source={SOURCE} label="Rename two" />
    </>,
  );

  await waitFor(() => expect(api.launchLiveRevision).toHaveBeenCalled());
  expect(screen.queryByRole('button', { name: 'Open in browser' })).toBeNull();

  await act(async () => resolveLaunch?.({ url: 'http://127.0.0.1:20011/', hostPort: 20011 }));
  const button = await screen.findByRole('button', { name: 'Open in browser' });
  expect(button.closest('.titlebar')).toBeTruthy();

  await userEvent.click(button);
  expect(api.openExternal).toHaveBeenCalledWith('http://127.0.0.1:20011/');
});

// The store the button goes through is module-level rather than a prop, so a
// strip that kept it would go on offering a port that nothing serves any more.
it('takes the button away with the window that offered it', async () => {
  const api = installApi();
  render(<TitleBar />);
  const win = render(<LiveRevisionWindow source={SOURCE} label="Rename two" />);
  await waitFor(() => expect(api.launchLiveRevision).toHaveBeenCalled());
  await screen.findByRole('button', { name: 'Open in browser' });

  win.unmount();
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Open in browser' })).toBeNull());
});

// The revision's zoom is its own: it starts at 100% however far the app around
// it has been zoomed, and a step moves the frame rather than the window.
it('zooms the framed revision on a step from the main process, not the window', async () => {
  let step: ((delta: number | null) => void) | null = null;
  installApi({
    onFrameZoom: vi.fn((cb) => {
      step = cb as typeof step;
      return () => {};
    }),
    // The app has been zoomed to 144%, and this window shares that zoom level
    // because Chromium keeps one per origin.
    zoomFactor: vi.fn(() => 1.44),
  });
  render(<LiveRevisionWindow source={SOURCE} label="Rename two" />);
  await waitFor(() => expect(document.querySelector('.preview-modal-frame')).toBeTruthy());
  const frame = (): HTMLIFrameElement => document.querySelector('.preview-modal-frame')!;
  // What the frame is scaled by, and how wide its box was made to lay the framed
  // page out at that scale. Nothing at all means 1:1, which is what a frame at
  // the window's own scale is left as.
  const scale = (): number =>
    frame().style.transform ? Number(/scale\(([\d.]+)\)/.exec(frame().style.transform)![1]) : 1;
  const boxWidth = (): number => (frame().style.width ? parseFloat(frame().style.width) : 100);

  // 100%, in a window whose own pixels are 1.44x: the app's zoom is divided out,
  // and the page lays out 44% wider than the frame to come back to it.
  expect(scale()).toBeCloseTo(1 / 1.44);
  expect(boxWidth()).toBeCloseTo(144);

  // Four chords in, a chord being half a zoom level, is 1.2^2, exactly this
  // window's own factor, so the frame is left unscaled.
  for (let i = 0; i < 4; i++) act(() => step?.(0.5));
  expect(scale()).toBeCloseTo(1);
  expect(boxWidth()).toBeCloseTo(100);

  // …and Ctrl+0 puts the revision back at 100%, not at the window's 144%.
  act(() => step?.(null));
  expect(scale()).toBeCloseTo(1 / 1.44);

  // The zoom stayed the frame's throughout: nothing here asks to zoom a window.
  const api = window.api as unknown as Record<string, ReturnType<typeof vi.fn>>;
  expect(api.zoomBy).toBeUndefined();
});

// A zoom of the app while a revision is open moves this window's own factor
// under the frame, and Chromium reports that as a resize.
it('holds the revision where it is when the app around it is zoomed', async () => {
  let factor = 1;
  installApi({ zoomFactor: vi.fn(() => factor) });
  render(<LiveRevisionWindow source={SOURCE} label="Rename two" />);
  await waitFor(() => expect(document.querySelector('.preview-modal-frame')).toBeTruthy());
  const frame = (): HTMLIFrameElement => document.querySelector('.preview-modal-frame')!;
  expect(frame().style.transform).toBe('');

  factor = 1.2;
  act(() => void window.dispatchEvent(new Event('resize')));
  expect(frame().style.transform).toBe(`scale(${1 / 1.2})`);
});

it('shows a desktop program’s output instead of a frame, and offers to run it again once it exits', async () => {
  let emit: ((evt: { name: string; data: unknown }) => void) | null = null;
  const api = installApi({
    onEvent: vi.fn((cb) => {
      emit = cb as typeof emit;
      return () => {};
    }),
    launchLiveRevision: vi.fn().mockResolvedValue({ url: null, hostPort: 20011, display: true }),
  });
  render(<LiveRevisionWindow source={SOURCE} label="A game" />);
  await waitFor(() => expect(api.liveRevisionAvailability).toHaveBeenCalled());
  await waitFor(() => expect(emit).toBeTruthy());

  act(() => emit!({
    name: 'live_revision:status',
    data: { key: 'task:t1', phase: 'live', display: true, log: 'Selected GPU 0: radv' },
  }));
  await waitFor(() => expect(screen.getByText(/Running in its own window on your desktop/)).toBeTruthy());
  expect(screen.getByText(/Selected GPU 0: radv/)).toBeTruthy();
  expect(document.querySelector('iframe')).toBeNull();

  act(() => emit!({
    name: 'live_revision:status',
    data: { key: 'task:t1', phase: 'exited', display: true, log: 'Selected GPU 0: radv\nexited with code 0' },
  }));
  await userEvent.click(await screen.findByRole('button', { name: 'Run again' }));
  expect(api.launchLiveRevision).toHaveBeenCalledTimes(2);
});
