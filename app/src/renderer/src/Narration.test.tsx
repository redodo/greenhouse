// Configuration → Sounds, the narration row under the three sound ones. Its
// whole job is to be honest about a ~90 MB download: nothing is fetched until the
// box is checked, that check is what starts it, progress is visible while it
// runs, and a failure says so and can be retried instead of quietly unchecking
// itself.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ConfigSettings from './ConfigSettings';
import type { NarrationStatus } from './env';
import { makeConfig, makeSettings } from './test-fixtures';

const status = (patch: Partial<NarrationStatus> = {}): NarrationStatus => ({
  state: 'missing',
  voice: 'Alba (en_GB, medium)',
  downloadMb: 90,
  received: 0,
  total: 89_661_756,
  ...patch,
});

function installApi(opts: { enabled?: boolean; status?: NarrationStatus } = {}) {
  const config = makeConfig({ settings: makeSettings({ narrationEnabled: opts.enabled === true }) });
  let listener: ((evt: { name: string; data: unknown }) => void) | null = null;
  const api = {
    getConfig: vi.fn().mockResolvedValue(config),
    saveSettings: vi.fn().mockResolvedValue(config),
    listDirs: vi.fn().mockResolvedValue([]),
    listAccounts: vi.fn().mockResolvedValue([]),
    narrationStatus: vi.fn().mockResolvedValue(opts.status ?? status()),
    installNarration: vi.fn().mockResolvedValue(status({ state: 'ready' })),
    narrate: vi.fn().mockResolvedValue(null),
    onEvent: vi.fn((cb: (evt: { name: string; data: unknown }) => void) => {
      listener = cb;
      return () => {};
    }),
  };
  (window as unknown as { api: typeof api }).api = api;
  return { api, push: (evt: { name: string; data: unknown }) => act(() => listener?.(evt)) };
}

async function openSounds(opts: Parameters<typeof installApi>[0] = {}) {
  const handle = installApi(opts);
  render(<ConfigSettings onClose={() => {}} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole('tab', { name: 'Sounds' }));
  return handle;
}

const toggle = () => screen.getByRole('checkbox', { name: /Say which request it was/ });
const play = () => screen.getByRole('button', { name: 'Play a sample narration' });

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { api?: unknown }).api;
});

describe('Configuration → Sounds → narration', () => {
  it('states the one-time download, and cannot be played before it happened', async () => {
    await openSounds();

    expect(toggle()).not.toBeChecked();
    expect(screen.getByText(/a one-time 90 MB download/)).toBeInTheDocument();
    expect(play()).toBeDisabled();
  });

  it('checking it both saves the setting and starts the download', async () => {
    const { api } = await openSounds();

    await act(async () => {
      fireEvent.click(toggle());
    });
    expect(api.saveSettings).toHaveBeenCalledWith({ narrationEnabled: true });
    expect(api.installNarration).toHaveBeenCalled();
    expect(toggle()).toBeChecked();
  });

  it('does not download anything for a box being unchecked', async () => {
    const { api } = await openSounds({ enabled: true, status: status({ state: 'ready' }) });

    await act(async () => {
      fireEvent.click(toggle());
    });
    expect(api.saveSettings).toHaveBeenCalledWith({ narrationEnabled: false });
    expect(api.installNarration).not.toHaveBeenCalled();
  });

  it('shows the megabytes as they arrive', async () => {
    const { push } = await openSounds();

    await push({ name: 'narration:status', data: status({ state: 'installing', received: 42_000_000 }) });
    expect(screen.getByText(/Downloading Alba \(en_GB, medium\) — 42 of 90 MB/)).toBeInTheDocument();
  });

  it('speaks a sample once the voice is there, so it can be heard before it matters', async () => {
    const { api } = await openSounds({ enabled: true, status: status({ state: 'ready' }) });

    expect(screen.getByText(/synthesized on this machine by Piper/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(play());
    });
    expect(api.narrate).toHaveBeenCalledWith('Narrator support request is ready for review.');
  });

  it('reports a failed download in its own words, and retries it', async () => {
    const { api } = await openSounds({
      enabled: true,
      status: status({ state: 'error', error: '404 Not Found' }),
    });

    expect(screen.getByText(/Download failed: 404 Not Found/)).toBeInTheDocument();
    expect(toggle()).toBeChecked(); // still on: the setting is the wish, not the state
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    expect(api.installNarration).toHaveBeenCalled();
  });

  it('cannot be switched on at all where there is no Piper to install', async () => {
    await openSounds({ status: status({ state: 'unsupported', error: 'win32-x64' }) });

    expect(toggle()).toBeDisabled();
    expect(screen.getByText(/No prebuilt Piper for this platform \(win32-x64\)/)).toBeInTheDocument();
  });
});
