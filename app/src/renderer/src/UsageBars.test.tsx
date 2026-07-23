import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import UsageBars from './UsageBars';
import type { UsageStatus } from './env';

// Mirrors the exact string orchestrator/src/usage.js's fetchUsage() throws for a 403 —
// kept in sync manually since the two live in separate packages/processes.
const SCOPE_ERROR = 'Usage limits require a full account login (not available with a setup-token)';

function installApi(usage: UsageStatus) {
  const api = {
    usageStatus: vi.fn().mockResolvedValue(usage),
    refreshUsage: vi.fn().mockResolvedValue(usage),
    onEvent: vi.fn().mockReturnValue(() => {}),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

async function hoverWidget() {
  const widget = screen.getByTitle('Usage limits');
  await userEvent.hover(widget);
}

describe('UsageBars error states', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders a clean explanation for the usage-scope error instead of the raw message', async () => {
    installApi({ fetchedAt: 1, session: null, week: null, fable: null, error: SCOPE_ERROR });
    render(<UsageBars />);
    await hoverWidget();

    expect(await screen.findByText(`${SCOPE_ERROR}.`)).toBeInTheDocument();
  });

  it('still offers to add an account when none is configured', async () => {
    installApi({ fetchedAt: null, session: null, week: null, fable: null, error: 'no Claude account configured' });
    const onOpenToken = vi.fn();
    render(<UsageBars onOpenToken={onOpenToken} />);
    await hoverWidget();

    expect(await screen.findByText(/No Claude account configured/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add one' })).toBeInTheDocument();
  });

  it('falls back to the generic wrapper for an unrecognized error', async () => {
    installApi({ fetchedAt: 1, session: null, week: null, fable: null, error: 'usage fetch failed: HTTP 500 — boom' });
    render(<UsageBars />);
    await hoverWidget();

    expect(await screen.findByText('Usage data unavailable (usage fetch failed: HTTP 500 — boom)')).toBeInTheDocument();
  });
});
