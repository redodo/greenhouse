// Configuration → Sounds and narrator, the narration row under the three sound ones. Its
// whole job is to be honest about a ~63 MB download per voice: nothing is fetched
// until the box is checked or a voice is picked, that act is what starts it,
// progress is visible while it runs, and a failure says so and can be retried
// instead of quietly unchecking itself. The picker on top of that has to say
// which voices are already on disk, speak the one being *chosen* rather than the
// one installed, and let an auditioned one be given back.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ConfigSettings from './ConfigSettings';
import type { NarrationStatus, NarrationVoice } from './env';
import { makeConfig, makeSettings } from './test-fixtures';

const ALBA = 'en_GB-alba-medium';
const AMY = 'en_US-amy-medium';

// Two of the curated voices, as the host reports them — enough for "this one, not
// that one" without standing in for the whole list.
const voices = (installed: string[] = []): NarrationVoice[] =>
  [
    { id: ALBA, label: 'Alba (en_GB)', bytes: 63_206_182 },
    { id: AMY, label: 'Amy (en_US)', bytes: 63_206_176 },
  ].map((v) => ({ ...v, installed: installed.includes(v.id) }));

const status = (patch: Partial<NarrationStatus> = {}): NarrationStatus => ({
  state: 'missing',
  voiceId: ALBA,
  voice: 'Alba (en_GB)',
  voices: voices(),
  downloadMb: 90,
  received: 0,
  total: 89_661_756,
  ...patch,
});

function installApi(
  opts: {
    enabled?: boolean;
    voice?: string;
    speed?: number;
    volume?: number;
    status?: NarrationStatus;
  } = {},
) {
  const config = makeConfig({
    settings: makeSettings({
      narrationEnabled: opts.enabled === true,
      narrationVoice: opts.voice ?? '',
      narrationSpeed: opts.speed ?? 0,
      narrationVolume: opts.volume ?? 0.8,
    }),
  });
  let listener: ((evt: { name: string; data: unknown }) => void) | null = null;
  const api = {
    getConfig: vi.fn().mockResolvedValue(config),
    saveSettings: vi.fn().mockResolvedValue(config),
    listDirs: vi.fn().mockResolvedValue([]),
    listAccounts: vi.fn().mockResolvedValue([]),
    // The host answers about the voice it was asked about, the way narrate.ts
    // does — so a row showing one voice's state can be told about another's.
    narrationStatus: vi.fn(async (voiceId?: string) => {
      const base = opts.status ?? status();
      if (!voiceId || voiceId === base.voiceId) return base;
      const v = base.voices.find((x) => x.id === voiceId);
      return status({
        voices: base.voices,
        voiceId,
        voice: v?.label ?? voiceId,
        state: v?.installed ? 'ready' : 'missing',
        downloadMb: 63,
      });
    }),
    installNarration: vi.fn(async (voiceId?: string) => {
      const id = voiceId ?? ALBA;
      return status({
        state: 'ready',
        voiceId: id,
        voice: voices().find((v) => v.id === id)?.label ?? id,
        voices: voices([id]),
      });
    }),
    removeNarrationVoice: vi.fn(async () => status({ voices: voices() })),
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
  fireEvent.click(screen.getByRole('tab', { name: 'Sounds and narrator' }));
  return handle;
}

const toggle = () => screen.getByRole('checkbox', { name: /^Narrator/ });
const play = () => screen.getByRole('button', { name: 'Play a sample narration' });
const voicePicker = () => screen.getByRole('combobox', { name: 'Narration voice' });
const speedPicker = () => screen.getByRole('combobox', { name: 'Narration speed' });
const volumeSlider = () => screen.getByRole('slider', { name: 'Narration volume' });

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { api?: unknown }).api;
});

describe('Configuration → Sounds and narrator → narration', () => {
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
    expect(screen.getByText(/Downloading Alba \(en_GB\) — 42 of 90 MB/)).toBeInTheDocument();
  });

  it('speaks a sample once the voice is there, so it can be heard before it matters', async () => {
    const { api } = await openSounds({
      enabled: true,
      speed: 1.15,
      status: status({ state: 'ready', voices: voices([ALBA]) }),
    });

    expect(screen.getByText(/synthesized on this machine by Piper/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(play());
    });
    // In the voice and at the speed the row is *set to*, not whatever the host
    // would have defaulted to.
    expect(api.narrate).toHaveBeenCalledWith('Narrator support request is ready for review.', {
      voice: ALBA,
      speed: 1.15,
    });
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
    expect(voicePicker()).toBeDisabled();
    expect(screen.getByText(/No prebuilt Piper for this platform \(win32-x64\)/)).toBeInTheDocument();
  });
});

describe('Configuration → Sounds and narrator → narration voice', () => {
  it('offers the curated voices, saying which are on disk and what the others cost', async () => {
    await openSounds({ enabled: true, status: status({ state: 'ready', voices: voices([ALBA]) }) });

    expect(voicePicker()).toHaveValue(ALBA);
    expect(screen.getByRole('option', { name: 'Alba (en_GB) ✓' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Amy (en_US) · 63 MB' })).toBeInTheDocument();
  });

  it('picking one saves it and fetches it, and says which one is coming down', async () => {
    const { api } = await openSounds({ enabled: true, status: status({ state: 'ready', voices: voices([ALBA]) }) });

    await act(async () => {
      fireEvent.change(voicePicker(), { target: { value: AMY } });
    });
    expect(api.saveSettings).toHaveBeenCalledWith({ narrationVoice: AMY });
    expect(api.installNarration).toHaveBeenCalledWith(AMY);
    expect(voicePicker()).toHaveValue(AMY);
    expect(screen.getByText(/Amy \(en_US\), synthesized on this machine/)).toBeInTheDocument();
  });

  it('remembers a voice picked while narration is off without downloading it', async () => {
    const { api } = await openSounds({ status: status({ state: 'ready', voices: voices([ALBA]) }) });

    await act(async () => {
      fireEvent.change(voicePicker(), { target: { value: AMY } });
    });
    expect(api.saveSettings).toHaveBeenCalledWith({ narrationVoice: AMY });
    expect(api.installNarration).not.toHaveBeenCalled();
    // Switching narration on afterwards is what asks for it.
    await act(async () => {
      fireEvent.click(toggle());
    });
    expect(api.installNarration).toHaveBeenCalledWith(AMY);
  });

  it('downloads the voice the setting names, not the one it shipped with', async () => {
    const { api } = await openSounds({ voice: AMY, status: status({ state: 'ready', voices: voices([ALBA]) }) });

    expect(api.narrationStatus).toHaveBeenCalledWith(AMY);
    await act(async () => {
      fireEvent.click(toggle());
    });
    expect(api.installNarration).toHaveBeenCalledWith(AMY);
  });

  it('changes speed without a download, and speaks the sample at it', async () => {
    const { api } = await openSounds({
      enabled: true,
      voice: ALBA,
      status: status({ state: 'ready', voices: voices([ALBA]) }),
    });

    await act(async () => {
      fireEvent.change(speedPicker(), { target: { value: '1.3' } });
    });
    expect(api.saveSettings).toHaveBeenCalledWith({ narrationSpeed: 1.3 });
    expect(api.installNarration).not.toHaveBeenCalled();
    expect(api.narrate).toHaveBeenCalledWith(expect.any(String), { voice: ALBA, speed: 1.3 });
  });

  it('saves the volume when the drag is let go, and auditions it at that level', async () => {
    const { api } = await openSounds({
      enabled: true,
      voice: ALBA,
      status: status({ state: 'ready', voices: voices([ALBA]) }),
    });

    expect(volumeSlider()).toHaveValue('0.8');
    // Dragging moves the slider and nothing else: one save and one sample per
    // gesture, not per step of it.
    await act(async () => {
      fireEvent.change(volumeSlider(), { target: { value: '0.5' } });
      fireEvent.change(volumeSlider(), { target: { value: '0.35' } });
    });
    expect(volumeSlider()).toHaveValue('0.35');
    expect(api.saveSettings).not.toHaveBeenCalled();
    expect(api.narrate).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.pointerUp(volumeSlider());
    });
    expect(api.saveSettings).toHaveBeenCalledWith({ narrationVolume: 0.35 });
    expect(api.narrate).toHaveBeenCalledTimes(1);
  });

  it('gives back a voice that was auditioned and not kept', async () => {
    const { api } = await openSounds({
      enabled: true,
      voice: ALBA,
      status: status({ state: 'ready', voices: voices([ALBA, AMY]) }),
    });

    // The chosen one isn't offered for deletion — it would only download again.
    expect(screen.queryByRole('button', { name: 'Delete Alba (en_GB)' })).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete Amy (en_US)' }));
    });
    expect(api.removeNarrationVoice).toHaveBeenCalledWith(AMY);
    expect(screen.queryByText(/Also downloaded/)).not.toBeInTheDocument();
  });
});
