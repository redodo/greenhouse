import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LiveRevisionButton } from './LiveRevision';
import type { LiveRevisionStatus } from './env';

// The Live Revision launcher (design/live-revision-spike.md §5.1). What matters
// here is what the button does when there is nothing to launch — it stays and
// says why, rather than disappearing — and that the wait is legible: the build's
// own log while it builds, and the failure itself rather than a blank frame.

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
    } satisfies LiveRevisionStatus),
    launchLiveRevision: vi.fn().mockResolvedValue({ url: 'http://127.0.0.1:20011/', hostPort: 20011 }),
    closeLiveRevision: vi.fn().mockResolvedValue({ key: 'task:t1' }),
    openExternal: vi.fn(),
    // The frame waits on this: the origin it is about to load is a recycled host
    // port, so what the previous occupant left in Chromium's cache goes first
    // (preview-modal.tsx).
    forgetPreviewOrigin: vi.fn().mockResolvedValue(true),
    onEvent: vi.fn(() => () => {}),
    ...over,
  } as Record<string, ReturnType<typeof vi.fn>>;
  (window as unknown as { api: unknown }).api = api;
  return api;
}

beforeEach(() => installApi());

const SOURCE = { kind: 'task' as const, taskId: 't1' };

it('stays visible and disabled when the revision has no Live Revision, saying why', async () => {
  installApi({
    liveRevisionAvailability: vi.fn().mockResolvedValue({
      key: 'task:t1',
      available: false,
      reason: 'this project commits no .greenhouse/live-revision/Containerfile',
      phase: 'idle',
    }),
  });
  render(<LiveRevisionButton source={SOURCE} label="Rename two" />);
  const btn = await screen.findByRole('button', { name: 'Live Revision' });
  await waitFor(() => expect(btn).toBeDisabled());
  expect(btn.title).toContain('commits no .greenhouse/live-revision/Containerfile');
});

it('marks a Containerfile that came from the local overlay, in the tooltip', async () => {
  installApi({
    liveRevisionAvailability: vi.fn().mockResolvedValue({
      key: 'task:t1',
      available: true,
      local: true,
      reason: null,
      phase: 'idle',
    }),
  });
  render(<LiveRevisionButton source={SOURCE} label="Rename two" />);
  const btn = await screen.findByRole('button', { name: 'Live Revision' });
  await waitFor(() => expect(btn).not.toBeDisabled());
  expect(btn.title).toContain('local configuration');
  expect(btn.querySelector('.local-config-pill')).toBeTruthy();
});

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
  render(<LiveRevisionButton source={SOURCE} label="Rename two" />);
  const btn = await screen.findByRole('button', { name: 'Live Revision' });
  await waitFor(() => expect(btn).not.toBeDisabled());
  await userEvent.click(btn);

  expect(api.launchLiveRevision).toHaveBeenCalledWith(SOURCE);
  await waitFor(() => expect(screen.getByText(/Building the image/)).toBeTruthy());
  // The build narrates itself into the loader — the long wait is the build, and
  // this is what fills it.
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

it('forgets the recycled origin before framing it, and waits for that', async () => {
  let forgotten: ((v: boolean) => void) | null = null;
  const api = installApi({
    forgetPreviewOrigin: vi.fn(() => new Promise((res) => (forgotten = res as typeof forgotten))),
  });
  render(<LiveRevisionButton source={SOURCE} label="Rename two" />);
  const btn = await screen.findByRole('button', { name: 'Live Revision' });
  await waitFor(() => expect(btn).not.toBeDisabled());
  await userEvent.click(btn);

  await waitFor(() => expect(api.forgetPreviewOrigin).toHaveBeenCalledWith('http://127.0.0.1:20011/'));
  // Still no frame: loading it now is what let another project's cached app
  // answer for this revision on the same host port.
  expect(document.querySelector('.preview-modal-frame')).toBeNull();
  await act(async () => forgotten?.(true));
  await waitFor(() => expect(document.querySelector('.preview-modal-frame')).toBeTruthy());
});

it('frames the revision even when the origin could not be cleared', async () => {
  installApi({ forgetPreviewOrigin: vi.fn().mockRejectedValue(new Error('no such session')) });
  render(<LiveRevisionButton source={SOURCE} label="Rename two" />);
  const btn = await screen.findByRole('button', { name: 'Live Revision' });
  await waitFor(() => expect(btn).not.toBeDisabled());
  await userEvent.click(btn);
  await waitFor(() => expect(document.querySelector('.preview-modal-frame')).toBeTruthy());
});

it('reports a failed build in the modal, with the failure itself and a retry', async () => {
  const api = installApi({
    launchLiveRevision: vi
      .fn()
      .mockRejectedValue(new Error('podman build failed: no such file .greenhouse/live-revision/start.sh')),
  });
  render(<LiveRevisionButton source={SOURCE} label="Rename two" />);
  const btn = await screen.findByRole('button', { name: 'Live Revision' });
  await waitFor(() => expect(btn).not.toBeDisabled());
  await userEvent.click(btn);
  await waitFor(() => expect(screen.getByText(/Live Revision failed/)).toBeTruthy());
  expect(screen.getByText(/no such file/)).toBeTruthy();
  // No frame: a failed launch must not leave a blank iframe looking like a demo.
  expect(document.querySelector('.preview-modal-frame')).toBeNull();

  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(api.launchLiveRevision.mock.calls.length).toBe(2);
});

it('starts the host-side countdowns when the human closes it', async () => {
  const api = installApi();
  render(<LiveRevisionButton source={SOURCE} label="Rename two" />);
  const btn = await screen.findByRole('button', { name: 'Live Revision' });
  await waitFor(() => expect(btn).not.toBeDisabled());
  await userEvent.click(btn);
  await waitFor(() => expect(document.querySelector('.preview-modal-frame')).toBeTruthy());
  await userEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(api.closeLiveRevision).toHaveBeenCalledWith(SOURCE));
});

it('rechecks availability when the request reaches a new commit', async () => {
  // A task source is `{kind:'task', taskId}` at every commit the request has, so
  // the revision prop is the only thing that tells the check to run again. Before
  // the submit there is no commit and the orchestrator says so; after it, the
  // same source resolves to a revision that commits a Live Revision.
  const api = installApi({
    liveRevisionAvailability: vi
      .fn()
      .mockResolvedValueOnce({
        key: 'task:t1',
        available: false,
        reason: 'this request has no commit yet',
        phase: 'idle',
      })
      .mockResolvedValue({
        key: 'task:t1',
        available: true,
        local: false,
        revision: 'abc1234',
        reason: null,
        phase: 'idle',
      }),
  });
  const { rerender } = render(<LiveRevisionButton source={SOURCE} label="Rename two" revision={null} />);
  const btn = await screen.findByRole('button', { name: 'Live Revision' });
  await waitFor(() => expect(btn).toBeDisabled());

  rerender(<LiveRevisionButton source={SOURCE} label="Rename two" revision="abc1234" />);
  await waitFor(() => expect(btn).not.toBeDisabled());
  expect(api.liveRevisionAvailability.mock.calls.length).toBe(2);
});
