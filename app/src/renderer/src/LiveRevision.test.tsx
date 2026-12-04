import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LiveRevisionButton } from './LiveRevision';
import type { LiveRevisionStatus } from './env';

// The Live Revision launcher (design/live-revision-spike.md §5.1). What matters
// here is what the button does when there is nothing to launch — it stays and
// says why, rather than disappearing — and that pressing it hands the revision to
// a window of its own rather than framing it over the request. The window's side
// of that is LiveRevisionWindow.test.tsx.

afterEach(cleanup);

function installApi(over: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    liveRevisionAvailability: vi.fn().mockResolvedValue({
      key: 'codebase:p1:abc1234',
      available: true,
      local: false,
      revision: 'abc1234',
      reason: null,
      phase: 'idle',
    } satisfies LiveRevisionStatus),
    openLiveRevision: vi.fn(),
    onEvent: vi.fn(() => () => {}),
    ...over,
  } as Record<string, ReturnType<typeof vi.fn>>;
  (window as unknown as { api: unknown }).api = api;
  return api;
}

beforeEach(() => installApi());

const SOURCE = { kind: 'codebase' as const, projectId: 'p1', revision: 'main' };

it('stays visible and disabled when the revision has no Live Revision, saying why', async () => {
  installApi({
    liveRevisionAvailability: vi.fn().mockResolvedValue({
      key: 'codebase:p1:abc1234',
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
      key: 'codebase:p1:abc1234',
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

it('opens the revision in a window of its own, naming it, and frames nothing here', async () => {
  const api = installApi();
  render(<LiveRevisionButton source={SOURCE} label="Rename two" />);
  const btn = await screen.findByRole('button', { name: 'Live Revision' });
  await waitFor(() => expect(btn).not.toBeDisabled());
  await userEvent.click(btn);

  expect(api.openLiveRevision).toHaveBeenCalledWith(SOURCE, 'Rename two');
  // The build, the log and the frame are all the window's now: the surface the
  // human pressed the button on carries none of it and is left as it was.
  expect(document.querySelector('.preview-modal-backdrop')).toBeNull();
  expect(document.querySelector('.preview-modal-frame')).toBeNull();
});
