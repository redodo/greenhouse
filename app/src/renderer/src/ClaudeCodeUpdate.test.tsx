import React from 'react';
import { describe, expect, it, vi } from 'vitest';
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

function widget(): HTMLElement {
  return document.querySelector('.rail-claude-update') as HTMLElement;
}

async function hoverWidget() {
  await userEvent.hover(widget());
}

// The rail icon is decorative (aria-hidden), so assert the state class the
// widget carries — it's what picks both the glyph and its color.
function railState(): string | undefined {
  return [...widget().classList].find((c) => c.startsWith('state-'));
}

describe('ClaudeCodeUpdate', () => {
  it('shows "Up to date" and no button when installed matches latest', async () => {
    installApi({ installed: '2.1.212', latest: '2.1.212', updateAvailable: false, error: null, fetchedAt: 1 });
    render(<ClaudeCodeUpdate />);
    await hoverWidget();

    expect(await screen.findByText('Up to date')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(railState()).toBe('state-current');
  });

  it('does not claim up to date before the first check resolves', () => {
    installApi({ installed: '2.1.212', latest: '2.1.212', updateAvailable: false, error: null, fetchedAt: 1 });
    render(<ClaudeCodeUpdate />);

    expect(railState()).toBe('state-unknown');
  });

  it('offers an Update button when a newer version is available, and applies it', async () => {
    const api = installApi(
      { installed: '2.1.200', latest: '2.1.220', updateAvailable: true, error: null, fetchedAt: 1 },
      { installed: '2.1.220', latest: '2.1.220', updateAvailable: false, error: null, fetchedAt: 2 },
    );
    render(<ClaudeCodeUpdate />);
    await hoverWidget();

    const btn = await screen.findByRole('button', { name: /update and rebuild image/i });
    expect(railState()).toBe('state-update');
    await userEvent.click(btn);

    expect(api.updateClaudeCode).toHaveBeenCalled();
    expect(await screen.findByText('Up to date')).toBeInTheDocument();
    // the rail glyph follows the new status, it isn't stuck on "upgrade"
    expect(railState()).toBe('state-current');
  });

  it('shows when the version check last ran, with the exact time on hover', async () => {
    const fetchedAt = Date.now() - 90 * 60_000;
    installApi({ installed: '2.1.212', latest: '2.1.212', updateAvailable: false, error: null, fetchedAt });
    render(<ClaudeCodeUpdate />);
    await hoverWidget();

    const checked = await screen.findByText('Checked 2 hrs ago');
    expect(checked).toHaveAttribute('title', new Date(fetchedAt).toLocaleString());
  });

  it('says the check never ran rather than showing a bogus time', async () => {
    installApi({ installed: null, latest: null, updateAvailable: false, error: null, fetchedAt: null });
    render(<ClaudeCodeUpdate />);
    await hoverWidget();

    expect(await screen.findByText('Checked never')).toBeInTheDocument();
  });

  it('does not claim "Up to date" when the image has never been built', async () => {
    installApi({ installed: null, latest: '2.1.220', updateAvailable: false, error: null, fetchedAt: 1 });
    render(<ClaudeCodeUpdate />);
    await hoverWidget();

    expect(await screen.findByText('Image not built yet')).toBeInTheDocument();
    expect(screen.queryByText('Up to date')).not.toBeInTheDocument();
    expect(railState()).toBe('state-unknown');
  });

  // Marks itself the way the neighbouring Usage item does, so the fill under it
  // outlives the pointer crossing into the popover (see hover-bridge.ts).
  it('highlights the bar item while its popover is open', async () => {
    installApi({ installed: '2.1.212', latest: '2.1.212', updateAvailable: false, error: null, fetchedAt: 1 });
    render(<ClaudeCodeUpdate />);
    expect(widget().className).not.toContain('active');

    await hoverWidget();

    expect(widget().className).toContain('active');
  });

  it('surfaces a check failure instead of silently showing stale data', async () => {
    installApi({ installed: null, latest: null, updateAvailable: false, error: 'npm registry fetch failed: HTTP 500', fetchedAt: null });
    render(<ClaudeCodeUpdate />);
    await hoverWidget();

    expect(await screen.findByText(/Check failed: npm registry fetch failed/)).toBeInTheDocument();
    expect(railState()).toBe('state-unknown');
  });
});
