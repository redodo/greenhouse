import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ClaudeCodeUpdate from './ClaudeCodeUpdate';
import type { ClaudeUpdateStatus } from './env';

type Listener = (evt: { name: string; data: unknown }) => void;

function installApi(status: ClaudeUpdateStatus, updateResult?: ClaudeUpdateStatus) {
  const listeners = new Set<Listener>();
  const api = {
    claudeUpdateStatus: vi.fn().mockResolvedValue(status),
    updateClaudeCode: vi.fn().mockResolvedValue(updateResult ?? status),
    onEvent: vi.fn((cb: Listener) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    }),
    // What the orchestrator broadcasts as claude:updated, for the states that
    // only ever arrive that way (an automatic update's rebuild).
    emit(data: ClaudeUpdateStatus) {
      for (const l of listeners) l({ name: 'claude:updated', data });
    },
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

const current = (): ClaudeUpdateStatus => ({
  installed: '2.1.212',
  latest: '2.1.212',
  updateAvailable: false,
  updating: false,
  error: null,
  fetchedAt: 1,
});

function card(): HTMLElement {
  return document.querySelector('.claude-update') as HTMLElement;
}

// The glyph is decorative (aria-hidden), so assert the state class the card
// carries: it's what picks both the glyph and its colour.
function cardState(): string | undefined {
  return [...card().classList].find((c) => c.startsWith('state-'));
}

describe('ClaudeCodeUpdate', () => {
  it('shows "Up to date" and no button when installed matches latest', async () => {
    installApi(current());
    render(<ClaudeCodeUpdate />);

    expect(await screen.findByText('Up to date')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(cardState()).toBe('state-current');
  });

  it('does not claim up to date before the first check resolves', () => {
    installApi(current());
    render(<ClaudeCodeUpdate />);

    expect(screen.getByText('Checking…')).toBeInTheDocument();
    expect(cardState()).toBe('state-unknown');
  });

  it('offers an Update button when a newer version is available, and applies it', async () => {
    const api = installApi(
      { installed: '2.1.200', latest: '2.1.220', updateAvailable: true, updating: false, error: null, fetchedAt: 1 },
      { installed: '2.1.220', latest: '2.1.220', updateAvailable: false, updating: false, error: null, fetchedAt: 2 },
    );
    render(<ClaudeCodeUpdate />);

    const btn = await screen.findByRole('button', { name: /update and rebuild image/i });
    expect(screen.getByText('Update available')).toBeInTheDocument();
    expect(cardState()).toBe('state-update');
    await userEvent.click(btn);

    expect(api.updateClaudeCode).toHaveBeenCalled();
    expect(await screen.findByText('Up to date')).toBeInTheDocument();
    // the glyph follows the new status, it isn't stuck on "upgrade"
    expect(cardState()).toBe('state-current');
  });

  // The automatic update rebuilds without a click here, so the card learns of
  // it from the orchestrator's status rather than from its own button.
  it('shows a rebuild the orchestrator started on its own, and holds the button while it runs', async () => {
    const api = installApi({
      installed: '2.1.200',
      latest: '2.1.220',
      updateAvailable: true,
      updating: false,
      error: null,
      fetchedAt: 1,
    });
    render(<ClaudeCodeUpdate />);
    await screen.findByText('Update available');

    act(() => {
      api.emit({ installed: '2.1.200', latest: '2.1.220', updateAvailable: true, updating: true, error: null, fetchedAt: 1 });
    });
    expect(screen.getByText('Rebuilding the sandbox image…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /rebuilding image/i })).toBeDisabled();

    act(() => {
      api.emit({ ...current(), installed: '2.1.220', latest: '2.1.220', fetchedAt: 2 });
    });
    expect(screen.getByText('Up to date')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows when the version check last ran, with the exact time on hover', async () => {
    const fetchedAt = Date.now() - 90 * 60_000;
    installApi({ ...current(), fetchedAt });
    render(<ClaudeCodeUpdate />);

    const checked = await screen.findByText('2 hrs ago');
    expect(checked).toHaveAttribute('title', new Date(fetchedAt).toLocaleString());
  });

  it('says the check never ran rather than showing a bogus time', async () => {
    installApi({ installed: null, latest: null, updateAvailable: false, updating: false, error: null, fetchedAt: null });
    render(<ClaudeCodeUpdate />);

    expect(await screen.findByText('never')).toBeInTheDocument();
  });

  it('does not claim "Up to date" when the image has never been built', async () => {
    installApi({ installed: null, latest: '2.1.220', updateAvailable: false, updating: false, error: null, fetchedAt: 1 });
    render(<ClaudeCodeUpdate />);

    expect(await screen.findByText('Image not built yet')).toBeInTheDocument();
    expect(screen.queryByText('Up to date')).not.toBeInTheDocument();
    expect(cardState()).toBe('state-unknown');
  });

  it('reports a check failure instead of silently showing stale data', async () => {
    installApi({
      installed: null,
      latest: null,
      updateAvailable: false,
      updating: false,
      error: 'npm registry fetch failed: HTTP 500',
      fetchedAt: null,
    });
    render(<ClaudeCodeUpdate />);

    expect(await screen.findByText('npm registry fetch failed: HTTP 500')).toBeInTheDocument();
    expect(cardState()).toBe('state-unknown');
  });

  // A rebuild that failed leaves the update available and the button offered
  // again, with the build's own error under the rows: the retry is the button.
  it('keeps offering the update when a rebuild failed', async () => {
    installApi({
      installed: '2.1.200',
      latest: '2.1.220',
      updateAvailable: true,
      updating: false,
      error: 'podman build failed (image greenhouse-agent:real): no space left on device',
      fetchedAt: 1,
    });
    render(<ClaudeCodeUpdate />);

    expect(await screen.findByText(/no space left on device/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /update and rebuild image/i })).toBeEnabled();
  });
});
