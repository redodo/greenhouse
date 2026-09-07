import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ClaudeLogin from './ClaudeLogin';
import type { Account } from './env';

function installApi(accounts: Account[]) {
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  const api = {
    listAccounts: vi.fn().mockResolvedValue(accounts),
    renameAccount: vi.fn().mockResolvedValue(accounts),
    setDefaultAccount: vi.fn().mockResolvedValue(accounts),
    beginTokenSetup: vi.fn().mockResolvedValue({ started: true }),
    beginLogin: vi.fn().mockResolvedValue({ started: true }),
    addAccount: vi.fn().mockResolvedValue(accounts),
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

describe('ClaudeLogin — sign in for real usage data', () => {
  it('renders a login-type account distinctly from a setup-token account', async () => {
    installApi([
      { id: 'a1', label: 'Personal', type: 'setup-token', isDefault: true, present: true, validPrefix: true, prefix: 'sk-ant-oat01-a', savedAt: Date.now() },
      { id: 'a2', label: 'Work', type: 'login', isDefault: false, present: true, scopes: ['user:profile'], savedAt: Date.now() },
    ]);
    render(<ClaudeLogin />);

    expect(await screen.findByText(/sk-ant-oat01-a/)).toBeInTheDocument();
    expect(await screen.findByText(/full login/)).toBeInTheDocument();
  });

  it('starts the login flow with the entered label', async () => {
    const { api } = installApi([]);
    render(<ClaudeLogin />);

    const inputs = screen.getAllByPlaceholderText('Account name (e.g. Work, Personal)');
    await userEvent.type(inputs[1], 'Work');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(api.beginLogin).toHaveBeenCalledWith('Work');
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

describe('ClaudeLogin — sign in to Codex', () => {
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

describe('ClaudeLogin — renaming and the default account', () => {
  const twoTokens: Account[] = [
    { id: 'a1', label: 'Personal', type: 'setup-token', isDefault: true, present: true, validPrefix: true, prefix: 'sk-ant-oat01-a', savedAt: Date.now() },
    { id: 'a2', label: 'Work', type: 'setup-token', isDefault: false, present: true, validPrefix: true, prefix: 'sk-ant-oat01-b', savedAt: Date.now() },
  ];

  it('renames an account inline', async () => {
    const { api } = installApi(twoTokens);
    render(<ClaudeLogin />);

    await userEvent.click((await screen.findAllByTitle('Rename account'))[1]);
    const input = screen.getByLabelText('Rename Work');
    await userEvent.clear(input);
    await userEvent.type(input, 'Work laptop{Enter}');

    expect(api.renameAccount).toHaveBeenCalledWith('a2', 'Work laptop');
  });

  it('leaves the label alone when the rename is cancelled with Escape', async () => {
    const { api } = installApi(twoTokens);
    render(<ClaudeLogin />);

    await userEvent.click((await screen.findAllByTitle('Rename account'))[1]);
    const input = screen.getByLabelText('Rename Work');
    await userEvent.type(input, ' laptop{Escape}');

    expect(api.renameAccount).not.toHaveBeenCalled();
    expect(screen.getByText('Work')).toBeInTheDocument();
  });

  it('marks the default account and lets another be made the default', async () => {
    const { api } = installApi(twoTokens);
    render(<ClaudeLogin />);

    expect(await screen.findByText('default')).toBeInTheDocument();
    const make = screen.getAllByRole('button', { name: 'Make default' });
    expect(make).toHaveLength(1); // only the one that isn't already
    await userEvent.click(make[0]);

    expect(api.setDefaultAccount).toHaveBeenCalledWith('a2');
  });

  it('offers no default button for a full-login account, which cannot run tasks', async () => {
    installApi([
      { id: 'a2', label: 'Work', type: 'login', isDefault: false, present: true, scopes: ['user:profile'], savedAt: Date.now() },
    ]);
    render(<ClaudeLogin />);

    expect(await screen.findByTitle('Rename account')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make default' })).toBeNull();
  });
});
