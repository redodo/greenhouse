import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { agoText } from './time-ago';
import Backdrop from './backdrop';
import UsageBars from './UsageBars';
import type { AccountUsage } from './env';

// Mirrors the exact string orchestrator/src/claude-usage.ts's fetchUsage() throws for a 403 —
// kept in sync manually since the two live in separate packages/processes.
const SCOPE_ERROR = 'Usage limits require a full account login (not available with a setup-token)';

// The orchestrator answers with one entry per usage account (see
// Orchestrator#refreshUsage) — `account()` fills in the parts a test doesn't
// care about.
function account(over: Partial<AccountUsage> = {}): AccountUsage {
  return {
    accountId: 'a1',
    label: 'Work',
    fetchedAt: 1,
    session: null,
    week: null,
    weekScoped: null,
    error: null,
    ...over,
  };
}

function installApi(usage: AccountUsage[]) {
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
  it('renders a clean explanation for the usage-scope error instead of the raw message', async () => {
    installApi([account({ error: SCOPE_ERROR })]);
    render(<UsageBars />);
    await hoverWidget();

    expect(await screen.findByText(`${SCOPE_ERROR}.`)).toBeInTheDocument();
  });

  it('still offers to add an account when none is configured', async () => {
    installApi([account({ accountId: null, label: '', fetchedAt: null, error: 'no Claude account configured' })]);
    const onOpenLogin = vi.fn();
    render(<UsageBars onOpenLogin={onOpenLogin} />);
    await hoverWidget();

    expect(await screen.findByText(/No Claude account configured/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add one' })).toBeInTheDocument();
  });

  it('falls back to the generic wrapper for an unrecognized error', async () => {
    installApi([account({ error: 'usage fetch failed: HTTP 500 — boom' })]);
    const onOpenLogin = vi.fn();
    render(<UsageBars onOpenLogin={onOpenLogin} />);
    await hoverWidget();

    expect(await screen.findByText(/Usage data unavailable \(usage fetch failed: HTTP 500 — boom\)/)).toBeInTheDocument();
    // A transient fetch failure is not something Configuration can fix.
    expect(screen.queryByRole('button', { name: 'Open Accounts' })).toBeNull();
  });

  it('points an expired login at the account row that can be signed in again', async () => {
    installApi([account({ label: 'Personal', error: 'login expired — sign in again' })]);
    const onOpenLogin = vi.fn();
    render(<UsageBars onOpenLogin={onOpenLogin} />);
    await hoverWidget();

    await userEvent.click(await screen.findByRole('button', { name: 'Open Accounts' }));
    expect(onOpenLogin).toHaveBeenCalled();
  });
});

// One `userEvent.setup()` per test: keyboard state (which keys are down) lives on
// that instance, so a `{u>}` hold and its matching `{/u}` release have to come
// from the same one — a bare `userEvent.keyboard('{/u}')` starts from a fresh
// state where nothing is held and emits no keyup at all.
describe('UsageBars hold-u shortcut', () => {
  beforeEach(() => {
    installApi([account({ session: { utilization: 42, resetsAt: null } })]);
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

  it('ignores u while an overlay holds the keyboard: the popover would open under the scrim', async () => {
    const user = userEvent.setup();
    render(<UsageBars />);
    await screen.findByText('Usage');
    render(
      <Backdrop className="modal-backdrop" onEscape={() => {}}>
        <div className="modal">a modal</div>
      </Backdrop>,
    );

    await user.keyboard('{u>}');
    expect(screen.queryByText('Your usage limits')).not.toBeInTheDocument();
    await user.keyboard('{/u}');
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

// The third bar: the weekly limit scoped to one model (Fable), which the
// endpoint reports per account and not every plan has — see claude-usage.ts's
// scopedWeek().
describe('UsageBars per-model weekly limit', () => {
  const fable = { label: 'Fable', utilization: 12, resetsAt: null };

  it('adds a bar named by the response, and calls the plain weekly one All models', async () => {
    installApi([account({ week: { utilization: 44, resetsAt: null }, weekScoped: fable })]);
    render(<UsageBars />);
    await hoverWidget();

    expect(await screen.findByText('Fable')).toBeInTheDocument();
    expect(screen.getByText('All models')).toBeInTheDocument();
    expect(screen.queryByText('Weekly')).not.toBeInTheDocument();
    expect(screen.getByText('12%')).toBeInTheDocument();
    expect(widget().querySelectorAll('.usage-mini-track')).toHaveLength(3);
  });

  it('leaves a plan without one exactly as it was', async () => {
    installApi([account({ week: { utilization: 44, resetsAt: null } })]);
    render(<UsageBars />);
    await hoverWidget();

    expect(await screen.findByText('Weekly')).toBeInTheDocument();
    expect(screen.queryByText('All models')).not.toBeInTheDocument();
    expect(widget().querySelectorAll('.usage-mini-track')).toHaveLength(2);
  });

  it('keeps the columns aligned when only one account has a scoped limit', async () => {
    installApi([
      account({ accountId: 'a1', label: 'Work', weekScoped: fable }),
      account({ accountId: 'a2', label: 'Personal' }),
    ]);
    render(<UsageBars />);
    await hoverWidget();

    // Three rows in both columns; the account without the limit shows the row
    // as 'no data' rather than dropping it and shifting its bars up a line.
    await screen.findByText('Fable');
    const columns = document.querySelectorAll('.usage-account');
    expect(columns[0].querySelectorAll('.usage-row')).toHaveLength(3);
    expect(columns[1].querySelectorAll('.usage-row')).toHaveLength(3);
    expect(columns[1].textContent).toContain('Weekly (per model)');
    expect(widget().querySelectorAll('.usage-mini-track')).toHaveLength(6);
  });
});

// Several full-login subscriptions are shown side by side rather than the
// orchestrator picking one — see claude-usage.ts's usageAccounts().
describe('UsageBars with multiple accounts', () => {
  const two = [
    account({ accountId: 'a1', label: 'Work', session: { utilization: 89, resetsAt: null }, fetchedAt: 3 }),
    account({ accountId: 'a2', label: 'Personal', session: { utilization: 12, resetsAt: null }, fetchedAt: 1 }),
  ];

  it('gives every account its own labelled column of bars', async () => {
    installApi(two);
    render(<UsageBars />);
    await hoverWidget();

    expect(await screen.findByText('Work')).toBeInTheDocument();
    expect(screen.getByText('Personal')).toBeInTheDocument();
    expect(screen.getAllByText('Current session')).toHaveLength(2);
    expect(screen.getByText('89%')).toBeInTheDocument();
    expect(screen.getByText('12%')).toBeInTheDocument();
    // A column of mini bars per account in the rail icon, two bars each.
    expect(widget().querySelectorAll('.usage-mini-col')).toHaveLength(2);
    expect(widget().querySelectorAll('.usage-mini-track')).toHaveLength(4);
  });

  it("reports the oldest account's fetch in the shared footer", async () => {
    installApi(two);
    render(<UsageBars />);
    await hoverWidget();

    // 1, not 3 — "everything here is at least this fresh".
    expect(await screen.findByText(`Last updated: ${agoText(1, Date.now())}`)).toBeInTheDocument();
  });

  it('keeps one account label-free, exactly as before', async () => {
    installApi([account()]);
    render(<UsageBars />);
    await hoverWidget();

    expect(await screen.findByText('Your usage limits')).toBeInTheDocument();
    expect(screen.queryByText('Work')).not.toBeInTheDocument();
    expect(widget().querySelectorAll('.usage-mini-col')).toHaveLength(1);
  });

  it("reports a per-account failure in that account's column only", async () => {
    installApi([two[0], account({ accountId: 'a2', label: 'Personal', error: SCOPE_ERROR })]);
    render(<UsageBars />);
    await hoverWidget();

    const columns = document.querySelectorAll('.usage-account');
    expect(columns).toHaveLength(2);
    expect(columns[0].textContent).not.toContain(SCOPE_ERROR);
    expect(columns[1].textContent).toContain(SCOPE_ERROR);
  });
});
