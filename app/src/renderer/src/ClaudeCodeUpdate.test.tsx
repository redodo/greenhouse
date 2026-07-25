import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ClaudeCodeUpdate from './ClaudeCodeUpdate';
import type { ClaudeUpdateStatus } from './env';

function installApi(status: ClaudeUpdateStatus, updateResult?: ClaudeUpdateStatus) {
  const api = {
    claudeUpdateStatus: vi.fn().mockResolvedValue(status),
    updateClaudeCode: vi.fn().mockResolvedValue(updateResult ?? status),
    onEvent: vi.fn().mockReturnValue(() => {}),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

async function hoverWidget() {
  const widget = screen.getByTitle('Claude Code version');
  await userEvent.hover(widget);
}

describe('ClaudeCodeUpdate', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows "Up to date" and no button when installed matches latest', async () => {
    installApi({ installed: '2.1.212', latest: '2.1.212', updateAvailable: false, error: null, fetchedAt: 1 });
    render(<ClaudeCodeUpdate />);
    await hoverWidget();

    expect(await screen.findByText('Up to date')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers an Update button when a newer version is available, and applies it', async () => {
    const api = installApi(
      { installed: '2.1.200', latest: '2.1.220', updateAvailable: true, error: null, fetchedAt: 1 },
      { installed: '2.1.220', latest: '2.1.220', updateAvailable: false, error: null, fetchedAt: 2 },
    );
    render(<ClaudeCodeUpdate />);
    await hoverWidget();

    const btn = await screen.findByRole('button', { name: /update available/i });
    await userEvent.click(btn);

    expect(api.updateClaudeCode).toHaveBeenCalled();
    expect(await screen.findByText('Up to date')).toBeInTheDocument();
  });

  it('does not claim "Up to date" when the image has never been built', async () => {
    installApi({ installed: null, latest: '2.1.220', updateAvailable: false, error: null, fetchedAt: 1 });
    render(<ClaudeCodeUpdate />);
    await hoverWidget();

    expect(await screen.findByText('Image not built yet')).toBeInTheDocument();
    expect(screen.queryByText('Up to date')).not.toBeInTheDocument();
  });

  it('surfaces a check failure instead of silently showing stale data', async () => {
    installApi({ installed: null, latest: null, updateAvailable: false, error: 'npm registry fetch failed: HTTP 500', fetchedAt: null });
    render(<ClaudeCodeUpdate />);
    await hoverWidget();

    expect(await screen.findByText(/Check failed: npm registry fetch failed/)).toBeInTheDocument();
  });
});
