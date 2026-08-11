import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RendererCrashBanner from './RendererCrashBanner';
import type { RendererCrash } from './env';

// What's worth pinning is that a renderer death stops being invisible: the page
// main reloaded in the dead one's place asks what happened and says so, in words
// plus the raw reason a bug report needs — and that a window which simply started
// normally stays silent.
function installApi(crash: RendererCrash | null = null) {
  const api = { rendererCrashInfo: vi.fn().mockResolvedValue(crash) };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

const crashed = (patch: Partial<RendererCrash> = {}): RendererCrash => ({
  reason: 'crashed',
  exitCode: 133,
  description: 'crashed',
  ...patch,
});

describe('RendererCrashBanner', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stays out of the way of a window that started normally', async () => {
    const api = installApi(null);
    const { container } = render(<RendererCrashBanner />);
    await vi.waitFor(() => expect(api.rendererCrashInfo).toHaveBeenCalled());

    expect(container).toBeEmptyDOMElement();
  });

  it('names how the previous renderer died, and says the reload cost nothing', async () => {
    installApi(crashed({ reason: 'oom', exitCode: 9, description: 'ran out of memory' }));
    render(<RendererCrashBanner />);

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('This window’s renderer ran out of memory.');
    expect(banner).toHaveTextContent('nothing was lost');
    // The raw reason too: it's what an Electron issue would be filed with.
    expect(banner).toHaveTextContent('oom (exit code 9)');
  });

  it('goes away when dismissed', async () => {
    installApi(crashed());
    render(<RendererCrashBanner />);
    await screen.findByRole('alert');

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
