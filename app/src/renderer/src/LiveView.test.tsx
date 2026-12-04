import React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LiveViewButton } from './LiveView';
import type { LiveViewAvailability, LiveViewStatus } from './env';

// A request's Live view button (LiveView.tsx): disabled with the reason when the
// project has no live view, a loader while it prepares, and once it is open a
// live state with a close button attached. A page is opened in the browser.

afterEach(cleanup);

const TASK = { id: 't1', lifecycle: 'AWAITING_REVIEW', container: 'greenhouse-t1' } as const;

function availability(over: Partial<LiveViewAvailability> = {}): LiveViewAvailability {
  return {
    taskId: 't1',
    phase: 'idle',
    kind: 'wayland',
    url: null,
    error: null,
    available: true,
    reason: null,
    local: false,
    ...over,
  };
}

function installApi(over: Record<string, unknown> = {}) {
  let emit: (evt: { name: string; data: unknown }) => void = () => {};
  const api = {
    liveViewAvailability: vi.fn().mockResolvedValue(availability()),
    openLiveView: vi.fn(),
    closeLiveView: vi.fn().mockResolvedValue(availability()),
    openExternal: vi.fn().mockResolvedValue(true),
    onEvent: vi.fn((cb) => {
      emit = cb;
      return () => {};
    }),
    ...over,
  } as Record<string, ReturnType<typeof vi.fn>>;
  (window as unknown as { api: unknown }).api = api;
  return { api, emit: (data: LiveViewStatus) => act(() => emit({ name: 'live_view:status', data })) };
}

const status = (over: Partial<LiveViewStatus>): LiveViewStatus => ({
  taskId: 't1',
  phase: 'idle',
  kind: 'wayland',
  url: null,
  error: null,
  ...over,
});

it('stays visible and disabled when the project has no live view, saying why', async () => {
  installApi({
    liveViewAvailability: vi.fn().mockResolvedValue(
      availability({ available: false, kind: null, reason: 'this project has no .greenhouse/live-view.json' }),
    ),
  });
  render(<LiveViewButton task={TASK} />);
  const btn = await screen.findByRole('button', { name: 'Live view' });
  await waitFor(() => expect(btn).toBeDisabled());
  expect(btn.title).toContain('no .greenhouse/live-view.json');
});

it('shows a loader while preparing, then the open state with a close button that stops it', async () => {
  const { api, emit } = installApi();
  api.openLiveView.mockImplementation(() => new Promise(() => {}));
  render(<LiveViewButton task={TASK} />);
  const btn = await screen.findByRole('button', { name: 'Live view' });
  await waitFor(() => expect(btn).toBeEnabled());
  await userEvent.click(btn);
  expect(api.openLiveView).toHaveBeenCalledWith('t1');

  emit(status({ phase: 'preparing' }));
  const busy = screen.getByRole('button', { name: /Preparing/ });
  expect(busy).toBeDisabled();
  expect(busy.querySelector('.spinner')).not.toBeNull();

  emit(status({ phase: 'live' }));
  expect(screen.getByRole('button', { name: 'Live view' }).title).toContain('window on your desktop');
  await userEvent.click(screen.getByRole('button', { name: 'Close the live view' }));
  expect(api.closeLiveView).toHaveBeenCalledWith('t1');

  emit(status({ phase: 'idle' }));
  expect(screen.queryByRole('button', { name: 'Close the live view' })).toBeNull();
});

it('opens a web live view in the browser once it answers, and again from the open button', async () => {
  const url = 'http://127.0.0.1:20000/';
  const { api, emit } = installApi({
    liveViewAvailability: vi.fn().mockResolvedValue(availability({ kind: 'web' })),
  });
  api.openLiveView.mockResolvedValue(status({ phase: 'live', kind: 'web', url }));
  render(<LiveViewButton task={TASK} />);
  const btn = await screen.findByRole('button', { name: 'Live view' });
  await waitFor(() => expect(btn).toBeEnabled());
  await userEvent.click(btn);
  await waitFor(() => expect(api.openExternal).toHaveBeenCalledWith(url));

  emit(status({ phase: 'live', kind: 'web', url }));
  await userEvent.click(screen.getByRole('button', { name: 'Live view' }));
  expect(api.openExternal).toHaveBeenCalledTimes(2);
});

it('says why it stopped, and reports a failed open to the request', async () => {
  const onError = vi.fn();
  const { api, emit } = installApi();
  api.openLiveView.mockRejectedValue(new Error('the live view command exited 3 times'));
  render(<LiveViewButton task={TASK} onError={onError} />);
  const btn = await screen.findByRole('button', { name: 'Live view' });
  await waitFor(() => expect(btn).toBeEnabled());
  await userEvent.click(btn);
  await waitFor(() => expect(onError).toHaveBeenCalledWith('Opening the live view', expect.any(Error)));

  emit(status({ phase: 'error', error: 'the live view command exited 3 times' }));
  const failed = screen.getByRole('button', { name: 'Live view' });
  expect(failed).toBeEnabled();
  expect(failed.title).toContain('exited 3 times');
});
