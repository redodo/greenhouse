// The sound module's contract, which is entirely about *what plays and when* —
// the waveforms themselves are only judgeable by ear (see
// scripts/serve-sounds-demo.sh). What's pinned here: an action that's switched
// off makes no sound at all, the one that's on plays the sound it was set to,
// and an environment with no Web Audio (jsdom here, but equally a machine with
// no audio device) is silent rather than broken — a comment must still post.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from './env';

type FakeOsc = {
  type: string;
  frequency: { setValueAtTime: ReturnType<typeof vi.fn>; exponentialRampToValueAtTime: ReturnType<typeof vi.fn> };
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
};

// Enough of an AudioContext to record what a sound asked for. jsdom has none of
// this, which is exactly why the module has to cope with its absence.
function installAudio(state: 'running' | 'suspended' = 'running') {
  const oscillators: FakeOsc[] = [];
  const resume = vi.fn();
  const param = () => ({ setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), value: 0 });
  class FakeContext {
    state = state;
    currentTime = 0;
    destination = {};
    resume = resume;
    createOscillator() {
      const osc = {
        type: 'sine',
        frequency: param(),
        connect: (dest: unknown) => dest,
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(osc as unknown as FakeOsc);
      return osc;
    }
    createGain() {
      return { gain: param(), connect: (dest: unknown) => dest };
    }
  }
  (window as unknown as { AudioContext: unknown }).AudioContext = FakeContext;
  return { oscillators, resume };
}

// Module state (the cached context, the cached prefs) is deliberately per-window,
// so each test gets its own copy of the module rather than the last test's.
async function freshSounds() {
  vi.resetModules();
  return import('./sounds');
}

function settings(patch: Partial<AppSettings>): AppSettings {
  return patch as AppSettings;
}

beforeEach(() => {
  delete (window as unknown as { AudioContext?: unknown }).AudioContext;
  delete (window as unknown as { api?: unknown }).api;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('sounds', () => {
  it('plays one oscillator per voice and reports how long it takes', async () => {
    const audio = installAudio();
    const { playSound } = await freshSounds();

    // 'jingle' is three staggered notes: the last starts at 150ms and runs 260ms.
    expect(playSound('jingle')).toBe(410);
    expect(audio.oscillators).toHaveLength(3);
    expect(audio.oscillators.map((o) => o.type)).toEqual(['triangle', 'triangle', 'triangle']);
    expect(audio.oscillators[0].start).toHaveBeenCalled();
    expect(audio.oscillators[0].stop).toHaveBeenCalled();
  });

  it('resumes a context Chromium suspended for want of a gesture', async () => {
    const audio = installAudio('suspended');
    const { playSound } = await freshSounds();

    playSound('ping');
    expect(audio.resume).toHaveBeenCalled();
    expect(audio.oscillators).toHaveLength(2); // still scheduled, on the frozen clock
  });

  it('is silent, and says so, where there is no Web Audio at all', async () => {
    const { playSound, playActionSound, setSoundPrefs, DEFAULT_SOUND_PREFS } = await freshSounds();
    setSoundPrefs(DEFAULT_SOUND_PREFS);

    expect(playSound('ping')).toBe(0);
    expect(playActionSound('newComment')).toBe(0);
  });

  it('plays the sound each action is set to, and nothing for one switched off', async () => {
    const audio = installAudio();
    const { playActionSound, setSoundPrefs, readSoundPrefs } = await freshSounds();
    setSoundPrefs(
      readSoundPrefs(
        settings({
          soundNewComment: 'tick',
          soundNewCommentEnabled: true,
          soundNewRequest: 'jingle',
          soundNewRequestEnabled: false,
        }),
      ),
    );

    expect(playActionSound('newComment')).toBe(35); // 'tick', one short voice
    expect(audio.oscillators).toHaveLength(1);
    expect(audio.oscillators[0].type).toBe('square');

    expect(playActionSound('newRequest')).toBe(0);
    expect(audio.oscillators).toHaveLength(1); // nothing added
  });

  it('reads unset settings as on, with that action default, and ignores a bogus name', async () => {
    const { readSoundPrefs, DEFAULT_SOUND_PREFS } = await freshSounds();

    // Settings written before sounds existed: no keys at all.
    expect(readSoundPrefs(settings({}))).toEqual(DEFAULT_SOUND_PREFS);
    // A name no recipe answers to falls back rather than playing silence.
    expect(readSoundPrefs(settings({ soundNewComment: 'airhorn' })).soundNewComment).toBe('ping');
    expect(readSoundPrefs(settings({ soundNewComment: '' })).soundNewComment).toBe('ping');
    // Only an explicit false is off.
    expect(readSoundPrefs(settings({ soundNewCommentEnabled: false })).soundNewCommentEnabled).toBe(
      false,
    );
  });

  it('picks up a settings change without the window reloading', async () => {
    const audio = installAudio();
    let broadcast: ((evt: { name: string; data: unknown }) => void) | null = null;
    (window as unknown as { api: unknown }).api = {
      getConfig: vi.fn().mockResolvedValue({ settings: settings({ soundNewCommentEnabled: false }) }),
      onEvent: vi.fn((cb: (evt: { name: string; data: unknown }) => void) => {
        broadcast = cb;
        return () => {};
      }),
    };
    const { installSounds, playActionSound } = await freshSounds();
    installSounds();
    await new Promise((resolve) => setTimeout(resolve, 0)); // the getConfig().then(apply)
    expect(playActionSound('newComment')).toBe(0);
    expect(audio.oscillators).toHaveLength(0);

    broadcast!({
      name: 'config:updated',
      data: { settings: settings({ soundNewCommentEnabled: true, soundNewComment: 'pop' }) },
    });
    expect(playActionSound('newComment')).toBe(80); // 'pop'
    expect(audio.oscillators).toHaveLength(1);
  });
});
