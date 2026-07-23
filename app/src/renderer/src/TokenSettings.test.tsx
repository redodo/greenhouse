import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TokenSettings from './TokenSettings';
import type { Account } from './env';

function installApi(accounts: Account[]) {
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  const api = {
    listAccounts: vi.fn().mockResolvedValue(accounts),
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

describe('TokenSettings — sign in for real usage data', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders a login-type account distinctly from a setup-token account', async () => {
    installApi([
      { id: 'a1', label: 'Personal', type: 'setup-token', present: true, validPrefix: true, prefix: 'sk-ant-oat01-a', savedAt: Date.now() },
      { id: 'a2', label: 'Work', type: 'login', present: true, scopes: ['user:profile'], savedAt: Date.now() },
    ]);
    render(<TokenSettings onClose={() => {}} />);

    expect(await screen.findByText(/sk-ant-oat01-a/)).toBeInTheDocument();
    expect(await screen.findByText(/full login/)).toBeInTheDocument();
  });

  it('starts the login flow with the entered label', async () => {
    const { api } = installApi([]);
    render(<TokenSettings onClose={() => {}} />);

    const inputs = screen.getAllByPlaceholderText('Account name (e.g. Work, Personal)');
    await userEvent.type(inputs[1], 'Work');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(api.beginLogin).toHaveBeenCalledWith('Work');
  });

  it('shows the fallback login link and a failure note from login:setup events', async () => {
    const { fire } = installApi([]);
    render(<TokenSettings onClose={() => {}} />);

    fire('login:setup', { phase: 'url', url: 'https://claude.com/cai/oauth/authorize?fake=1' });
    expect(await screen.findByRole('link', { name: 'open login link' })).toHaveAttribute(
      'href',
      'https://claude.com/cai/oauth/authorize?fake=1',
    );

    fire('login:setup', { phase: 'failed', error: 'login expired — sign in again' });
    expect(await screen.findByText('login expired — sign in again')).toBeInTheDocument();
  });
});
