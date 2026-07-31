// The reviewer's own terminal into a request's container: the header's icon-only
// Terminal button. What's pinned is the gate — it only exists while a container
// does, so an integrated request (whose container Adopt/Merge destroyed) doesn't
// offer one.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TerminalButton } from './RequestDetail';
import { makeTask } from './test-fixtures';

function installApi(): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    openTerminal: vi.fn().mockResolvedValue(true),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

describe('TerminalButton', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('opens a terminal on the request under review', async () => {
    const api = installApi();
    render(<TerminalButton task={makeTask({ id: 't1', lifecycle: 'AWAITING_REVIEW' })} />);

    await userEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    expect(api.openTerminal).toHaveBeenCalledWith('t1');
  });

  it('is there while the agent works and while it rebases', () => {
    installApi();
    for (const lifecycle of ['WORKING', 'REBASING']) {
      cleanup();
      render(<TerminalButton task={makeTask({ lifecycle })} />);
      expect(screen.queryByRole('button', { name: 'Terminal' })).toBeTruthy();
    }
  });

  it('is gone once the request is integrated, or before a container exists', () => {
    installApi();
    render(<TerminalButton task={makeTask({ lifecycle: 'MERGED' })} />);
    expect(screen.queryByRole('button', { name: 'Terminal' })).toBeNull();
    cleanup();
    render(<TerminalButton task={makeTask({ lifecycle: 'AWAITING_REVIEW', container: null })} />);
    expect(screen.queryByRole('button', { name: 'Terminal' })).toBeNull();
  });
});
