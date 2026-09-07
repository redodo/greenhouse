import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ConfigSettings from './ConfigSettings';
import type { Account, Config } from './env';
import { makeConfig } from './test-fixtures';

// Claude accounts used to live behind their own "Token" nav-rail item; they are
// now Configuration's first section, and the one it opens on. These tests pin
// that (it's what the no-token banner and the usage popover's "Add one" link
// rely on landing) plus the Save button belonging only to the sections that
// actually defer their fields to it.
function config(): Config {
  return makeConfig({
    models: ['claude-opus-5'],
    efforts: ['high'],
  });
}

function installApi(accounts: Account[] = []) {
  const api = {
    getConfig: vi.fn().mockResolvedValue(config()),
    saveSettings: vi.fn().mockResolvedValue(config()),
    listDirs: vi.fn().mockResolvedValue([]),
    listAccounts: vi.fn().mockResolvedValue(accounts),
    beginTokenSetup: vi.fn().mockResolvedValue({ started: true }),
    beginLogin: vi.fn().mockResolvedValue({ started: true }),
    removeAccount: vi.fn().mockResolvedValue(accounts),
    claudeUpdateStatus: vi.fn().mockResolvedValue({
      installed: '2.1.212',
      latest: '2.1.212',
      updateAvailable: false,
      updating: false,
      error: null,
      fetchedAt: 1,
    }),
    onEvent: vi.fn(() => () => {}),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

describe('Configuration sections', () => {
  it('opens on Claude login and shows the configured accounts', async () => {
    installApi([
      {
        id: 'a1',
        label: 'Personal',
        type: 'setup-token',
        isDefault: true,
        present: true,
        validPrefix: true,
        prefix: 'sk-ant-oat01-a',
        savedAt: Date.now(),
      },
    ]);
    render(<ConfigSettings onClose={() => {}} />);
    await act(async () => {});

    const tabs = screen.getAllByRole('tab');
    expect(tabs[0]).toHaveTextContent('Claude login');
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText(/sk-ant-oat01-a/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Get token' })).toBeInTheDocument();
  });

  it('keeps Save off the apply-immediately sections and on the ones that need it', async () => {
    installApi();
    render(<ConfigSettings onClose={() => {}} />);
    await act(async () => {});

    // Claude login's own actions are its Save — a settings Save here would be a
    // second, unrelated primary button.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Project settings' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Fonts and theme' }));
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  // The Claude Code version check used to be a status-bar widget; it is a
  // Configuration section now, second in the nav, with the automatic update's
  // switch under the card. The switch reads the setting the orchestrator
  // defaults to on (orchestrator/src/settings.ts) and saves it on its own.
  it('shows the Claude Code version card and the automatic update switch', async () => {
    const api = installApi();
    api.getConfig.mockResolvedValue(makeConfig({ settings: { claudeAutoUpdate: true } }));
    render(<ConfigSettings onClose={() => {}} />);
    await act(async () => {});

    const tab = screen.getByRole('tab', { name: 'Claude Code' });
    expect(screen.getAllByRole('tab')[1]).toBe(tab);
    fireEvent.click(tab);
    expect(await screen.findByText('Up to date')).toBeInTheDocument();
    // Apply-immediately, like every other switch in this modal.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

    const box = screen.getByRole('checkbox', { name: /Update automatically/ });
    expect(box).toBeChecked();
    fireEvent.click(box);
    await act(async () => {});
    expect(api.saveSettings).toHaveBeenCalledWith({ claudeAutoUpdate: false });
  });

  // The Greenhouse API is off on a fresh install and switched on here, which is
  // the whole of how an install comes to serve its unix socket
  // (design/greenhouse-api.md §2). The hint names the socket a client would open,
  // so the human need not work out which runtime directory this install resolved
  // to.
  it('offers the Greenhouse API as an off-by-default Development switch', async () => {
    const api = installApi();
    render(<ConfigSettings onClose={() => {}} />);
    await act(async () => {});

    fireEvent.click(screen.getByRole('tab', { name: 'Development' }));
    const box = screen.getByRole('checkbox', { name: /Serve the Greenhouse API/ });
    expect(box).not.toBeChecked();
    expect(screen.getByText('/home/human/.greenhouse/api.sock')).toBeInTheDocument();

    fireEvent.click(box);
    await act(async () => {});
    expect(api.saveSettings).toHaveBeenCalledWith({ apiEnabled: true });
  });
});
