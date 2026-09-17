import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ClaudeLogin from './ClaudeLogin';
import type { Account, AccountUsage } from './env';

function installApi(accounts: Account[], usage: AccountUsage[] = []) {
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  const api = {
    listAccounts: vi.fn().mockResolvedValue(accounts),
    usageStatus: vi.fn().mockResolvedValue(usage),
    renameAccount: vi.fn().mockResolvedValue(accounts),
    setDefaultAccount: vi.fn().mockResolvedValue(accounts),
    beginLogin: vi.fn().mockResolvedValue({ started: true }),
    beginCodexLogin: vi.fn().mockResolvedValue({ started: true }),
    removeAccount: vi.fn().mockResolvedValue(accounts),
    onEvent: vi.fn((cb: (evt: { name: string; data: any }) => void) => {
      emit = cb;
      return () => {
        emit = null;
      };
    }),
  };
  (window as unknown as { api: typeof api }).api = api;
  return { api, fire: (name: string, data: any) => act(() => emit?.({ name, data })) };
}

// Usage polling is the only thing that exercises a stored refresh token, so its
// per-account error is how the panel learns that a login has died.
const expiredUsage = (accountId: string, error: string): AccountUsage => ({
  accountId,
  label: '',
  fetchedAt: Date.now(),
  session: null,
  week: null,
  weekScoped: null,
  error,
});

describe('ClaudeLogin: sign in to Claude', () => {
  it('offers full logins for requests and labels legacy tokens as unsupported', async () => {
    installApi([
      { id: 'a1', label: 'Personal', type: 'setup-token', isDefault: false, present: true, savedAt: Date.now() },
      { id: 'a2', label: 'Work', type: 'login', isDefault: false, present: true, scopes: ['user:profile'], savedAt: Date.now() },
    ]);
    render(<ClaudeLogin />);

    expect(await screen.findByText(/setup token unsupported/)).toBeInTheDocument();
    expect(await screen.findByText(/Claude, saved/)).toBeInTheDocument();
    const legacy = screen.getByText('Personal').closest('.account-row')! as HTMLElement;
    expect(within(legacy).queryByRole('button', { name: 'Make default' })).toBeNull();
    expect(screen.queryByText('Get token')).toBeNull();
    expect(screen.queryByText('Paste a token manually')).toBeNull();
  });

  it('starts the login flow with the entered label', async () => {
    const { api } = installApi([]);
    render(<ClaudeLogin />);

    const input = screen.getByPlaceholderText('Account name (e.g. Work, Personal)');
    await userEvent.type(input, 'Work');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(api.beginLogin).toHaveBeenCalledWith('Work', undefined);
  });

  it('shows the fallback login link and a failure note from login:setup events', async () => {
    const { fire } = installApi([]);
    render(<ClaudeLogin />);

    fire('login:setup', { phase: 'url', url: 'https://claude.com/cai/oauth/authorize?fake=1' });
    expect(await screen.findByRole('link', { name: 'open login link' })).toHaveAttribute(
      'href',
      'https://claude.com/cai/oauth/authorize?fake=1',
    );

    fire('login:setup', { phase: 'failed', error: 'login expired — sign in again' });
    expect(await screen.findByText('login expired — sign in again')).toBeInTheDocument();
  });
});

describe('Claude login progress', () => {
  it('keeps sign-in disabled while the browser link is displayed', async () => {
    const { fire } = installApi([]);
    render(<ClaudeLogin />);
    await act(async () => {});
    fire('login:setup', { phase: 'url', url: 'https://login.test/oauth' });
    expect(screen.getByRole('button', { name: 'Waiting for browser login…' })).toBeDisabled();
    fire('login:setup', { phase: 'done' });
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('allows retry after sign-in cannot start', async () => {
    const { api } = installApi([]);
    api.beginLogin.mockRejectedValueOnce(new Error('could not launch Claude'));
    render(<ClaudeLogin />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('could not launch Claude')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });
});

describe('ClaudeLogin: sign in to Codex', () => {
  it('shows the fallback login link and the outcome from codex-login:setup events', async () => {
    const { fire } = installApi([]);
    render(<ClaudeLogin />);

    fire('codex-login:setup', { phase: 'url', url: 'https://auth.openai.com/oauth/authorize?fake=1' });
    const links = await screen.findAllByRole('link', { name: 'open login link' });
    expect(links[links.length - 1]).toHaveAttribute('href', 'https://auth.openai.com/oauth/authorize?fake=1');

    fire('codex-login:setup', { phase: 'failed', error: 'login exited with code 1: Address already in use' });
    expect(await screen.findByText(/Address already in use/)).toBeInTheDocument();
  });
});

describe('ClaudeLogin: renaming and the default account', () => {
  const twoLogins: Account[] = [
    { id: 'a1', label: 'Personal', type: 'login', isDefault: true, present: true, scopes: ['user:inference', 'user:profile'], savedAt: Date.now() },
    { id: 'a2', label: 'Work', type: 'login', isDefault: false, present: true, scopes: ['user:inference', 'user:profile'], savedAt: Date.now() },
  ];

  it('renames an account inline', async () => {
    const { api } = installApi(twoLogins);
    render(<ClaudeLogin />);

    await userEvent.click((await screen.findAllByTitle('Rename account'))[1]);
    const input = screen.getByLabelText('Rename Work');
    await userEvent.clear(input);
    await userEvent.type(input, 'Work laptop{Enter}');

    expect(api.renameAccount).toHaveBeenCalledWith('a2', 'Work laptop');
  });

  it('leaves the label alone when the rename is cancelled with Escape', async () => {
    const { api } = installApi(twoLogins);
    render(<ClaudeLogin />);

    await userEvent.click((await screen.findAllByTitle('Rename account'))[1]);
    const input = screen.getByLabelText('Rename Work');
    await userEvent.type(input, ' laptop{Escape}');

    expect(api.renameAccount).not.toHaveBeenCalled();
    expect(screen.getByText('Work')).toBeInTheDocument();
  });

  it('marks the default account and lets another be made the default', async () => {
    const { api } = installApi(twoLogins);
    render(<ClaudeLogin />);

    expect(await screen.findByText('default')).toBeInTheDocument();
    const make = screen.getAllByRole('button', { name: 'Make default' });
    expect(make).toHaveLength(1); // only the one that isn't already
    await userEvent.click(make[0]);

    expect(api.setDefaultAccount).toHaveBeenCalledWith('a2');
  });

  it('allows a full-login account to become the default', async () => {
    installApi([
      { id: 'a2', label: 'Work', type: 'login', isDefault: false, present: true, scopes: ['user:profile'], savedAt: Date.now() },
    ]);
    render(<ClaudeLogin />);

    expect(await screen.findByTitle('Rename account')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make default' })).toBeInTheDocument();
  });
});

// A refresh token the provider has stopped honouring can only be replaced by
// signing that same account in again: removing the account and adding a new one
// gives it a new id, which every request that selected the old one still names.
describe('ClaudeLogin: signing an account in again', () => {
  const personal: Account = {
    id: 'a1', label: 'Personal', type: 'login', isDefault: true, present: true,
    scopes: ['user:inference', 'user:profile'], savedAt: Date.now(),
  };
  const codex: Account = {
    id: 'a2', label: 'Codex', type: 'codex', vendor: 'codex', isDefault: false, present: true,
    planType: 'plus', savedAt: Date.now(),
  };

  it('re-authenticates the account the button belongs to, not a new one', async () => {
    const { api } = installApi([personal, codex]);
    render(<ClaudeLogin />);

    const rows = await screen.findAllByRole('button', { name: 'Sign in again' });
    await userEvent.click(rows[0]);
    expect(api.beginLogin).toHaveBeenCalledWith(undefined, 'a1');

    await userEvent.click(rows[1]);
    expect(api.beginCodexLogin).toHaveBeenCalledWith(undefined, 'a2');
  });

  it('marks the account whose usage reports an expired login', async () => {
    installApi([personal, codex], [
      expiredUsage('a1', 'login expired — sign in again'),
      expiredUsage('a2', 'Codex login expired; sign in again'),
    ]);
    render(<ClaudeLogin />);

    expect(await screen.findByText(/Claude, login expired/)).toBeInTheDocument();
    expect(screen.getByText(/Codex plus, login expired/)).toBeInTheDocument();
    expect(screen.queryByText(/saved/)).toBeNull();
  });

  it('leaves an account alone when usage failed for another reason', async () => {
    installApi([personal], [expiredUsage('a1', 'usage fetch failed: HTTP 500')]);
    render(<ClaudeLogin />);

    expect(await screen.findByText(/Claude, saved/)).toBeInTheDocument();
    expect(screen.queryByText(/login expired/)).toBeNull();
  });

  it('reports the sign-in on the row that started it, and ends there', async () => {
    const { api, fire } = installApi([personal]);
    render(<ClaudeLogin />);

    await userEvent.click(await screen.findByRole('button', { name: 'Sign in again' }));
    fire('login:setup', { phase: 'url', url: 'https://login.test/oauth' });
    const row = () => document.querySelector('.account-row') as HTMLElement;
    expect(within(row()).getByText(/Waiting for browser/)).toBeInTheDocument();
    expect(within(row()).getByRole('link', { name: 'open login link' })).toBeInTheDocument();
    // The section below adds an account; it must not claim this attempt.
    expect(screen.queryByText(/If the browser didn/)).toBeNull();

    // Done leaves the row showing the account again, not a note about it: the
    // credential it now reports is the confirmation.
    fire('login:setup', { phase: 'done' });
    expect(within(row()).getByText('Personal')).toBeInTheDocument();
    expect(screen.queryByText('Signed in.')).toBeNull();
    expect(api.beginLogin).toHaveBeenCalledWith(undefined, 'a1');
  });

  it('reports a failed re-sign-in on its own row', async () => {
    const { fire } = installApi([personal]);
    render(<ClaudeLogin />);

    await userEvent.click(await screen.findByRole('button', { name: 'Sign in again' }));
    fire('login:setup', { phase: 'failed', error: 'login exited with code 1' });
    const row = document.querySelector('.account-row') as HTMLElement;
    expect(within(row).getByText(/login exited with code 1/)).toBeInTheDocument();
  });

  it('offers a legacy setup token the full login its row asks for', async () => {
    const { api } = installApi([
      { id: 'a3', label: 'Old', type: 'setup-token', isDefault: false, present: true, savedAt: Date.now() },
    ]);
    render(<ClaudeLogin />);

    await userEvent.click(await screen.findByRole('button', { name: 'Sign in again' }));
    expect(api.beginLogin).toHaveBeenCalledWith(undefined, 'a3');
  });
});
