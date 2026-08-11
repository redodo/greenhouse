import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import UsageBars from './UsageBars';
import type { UsageStatus } from './env';

// Mirrors the exact string orchestrator/src/claude-usage.js's fetchUsage() throws for a 403 —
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

function widget() {
  return screen.getByTitle(/^Usage limits/);
}

async function hoverWidget() {
  await userEvent.hover(widget());
}

describe('UsageBars error states', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders a clean explanation for the usage-scope error instead of the raw message', async () => {
    installApi({ fetchedAt: 1, session: null, week: null, error: SCOPE_ERROR });
    render(<UsageBars />);
    await hoverWidget();

    expect(await screen.findByText(`${SCOPE_ERROR}.`)).toBeInTheDocument();
  });

  it('still offers to add an account when none is configured', async () => {
    installApi({ fetchedAt: null, session: null, week: null, error: 'no Claude account configured' });
    const onOpenLogin = vi.fn();
    render(<UsageBars onOpenLogin={onOpenLogin} />);
    await hoverWidget();

    expect(await screen.findByText(/No Claude account configured/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add one' })).toBeInTheDocument();
  });

  it('falls back to the generic wrapper for an unrecognized error', async () => {
    installApi({ fetchedAt: 1, session: null, week: null, error: 'usage fetch failed: HTTP 500 — boom' });
    render(<UsageBars />);
    await hoverWidget();

    expect(await screen.findByText('Usage data unavailable (usage fetch failed: HTTP 500 — boom)')).toBeInTheDocument();
  });
});

// One `userEvent.setup()` per test: keyboard state (which keys are down) lives on
// that instance, so a `{u>}` hold and its matching `{/u}` release have to come
// from the same one — a bare `userEvent.keyboard('{/u}')` starts from a fresh
// state where nothing is held and emits no keyup at all.
describe('UsageBars hold-u shortcut', () => {
  beforeEach(() => {
    installApi({ fetchedAt: 1, session: { utilization: 42, resetsAt: null }, week: null, error: null });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the details while u is held and hides them on release, highlighting the rail item', async () => {
    const user = userEvent.setup();
    render(<UsageBars />);
    await screen.findByText('Usage');
    expect(screen.queryByText('Your usage limits')).not.toBeInTheDocument();

    await user.keyboard('{u>}');
    expect(await screen.findByText('Your usage limits')).toBeInTheDocument();
    expect(widget().className).toContain('active');

    await user.keyboard('{/u}');
    expect(screen.queryByText('Your usage limits')).not.toBeInTheDocument();
    expect(widget().className).not.toContain('active');
  });

  it('ignores u typed into a text field', async () => {
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="field" />
        <UsageBars />
      </>,
    );
    await user.click(screen.getByLabelText('field'));
    await user.keyboard('{u>}');

    expect(screen.queryByText('Your usage limits')).not.toBeInTheDocument();
  });

  it('releases the popover when the window loses focus mid-hold', async () => {
    const user = userEvent.setup();
    render(<UsageBars />);
    await screen.findByText('Usage');

    await user.keyboard('{u>}');
    expect(await screen.findByText('Your usage limits')).toBeInTheDocument();

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(screen.queryByText('Your usage limits')).not.toBeInTheDocument();
  });
});
