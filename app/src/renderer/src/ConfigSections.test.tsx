import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ConfigSettings from './ConfigSettings';
import type { Account, Config } from './env';

// Claude accounts used to live behind their own "Token" nav-rail item; they are
// now Configuration's first section, and the one it opens on. These tests pin
// that (it's what the no-token banner and the usage popover's "Add one" link
// rely on landing) plus the Save button belonging only to the sections that
// actually defer their fields to it.
function config(): Config {
  return {
    defaultModel: 'claude-opus-5',
    models: ['claude-opus-5'],
    efforts: ['high'],
    defaultMaxConcurrent: 2,
    defaultPreviewIdleTimeoutSec: 300,
    accounts: [],
    settings: {
      baseDir: '',
      model: '',
      effort: '',
      maxConcurrent: '',
      previewIdleTimeoutSec: '',
    } as Config['settings'],
  };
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
    onEvent: vi.fn(() => () => {}),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as any).api;
});

describe('Configuration sections', () => {
  it('opens on Claude login and shows the configured accounts', async () => {
    installApi([
      {
        id: 'a1',
        label: 'Personal',
        type: 'setup-token',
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
});
