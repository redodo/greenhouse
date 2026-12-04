// The sound module's contract, which is entirely about *what plays and when* —
// the waveforms themselves are only judgeable by ear (see
// scripts/serve-sounds-demo.sh). What's pinned here: an action that's switched
// off makes no sound at all, the one that's on plays the sound it was set to,
// and an environment with no Web Audio (jsdom here, but equally a machine with
// no audio device) is silent rather than broken — a comment must still post.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from './env';

type FakeParam = {
  setValueAtTime: ReturnType<typeof vi.fn>;
  exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  value: number;
};
type FakeOsc = {
  type: string;
  frequency: FakeParam;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
};
type FakeBand = { type: string; Q: { value: number }; frequency: FakeParam };

// Enough of an AudioContext to record what a sound asked for. jsdom has none of
// this, which is exactly why the module has to cope with its absence.
function installAudio(state: 'running' | 'suspended' = 'running') {
  const oscillators: FakeOsc[] = [];
  const noises: { buffer: unknown; start: ReturnType<typeof vi.fn> }[] = [];
  const bands: FakeBand[] = [];
  const gains: { gain: FakeParam }[] = [];
  const resume = vi.fn();
  const param = (): FakeParam => ({
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    value: 0,
  });
  class FakeContext {
    state = state;
    currentTime = 0;
    sampleRate = 48000;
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
      const g = { gain: param(), connect: (dest: unknown) => dest };
      gains.push(g);
      return g;
    }
    // Noise voices: a shared buffer of white noise per window, one source and
    // one bandpass each.
    createBuffer(_channels: number, length: number) {
      const data = new Float32Array(length);
      return { getChannelData: () => data };
    }
    createBufferSource() {
      const src = {
        buffer: null as unknown,
        playbackRate: { value: 1 },
        connect: (dest: unknown) => dest,
        start: vi.fn(),
        stop: vi.fn(),
      };
      noises.push(src);
      return src;
    }
    createBiquadFilter() {
      const band = { type: '', Q: { value: 0 }, frequency: param(), connect: (d: unknown) => d };
      bands.push(band as unknown as FakeBand);
      return band;
    }
  }
  (window as unknown as { AudioContext: unknown }).AudioContext = FakeContext;
  // What loadSamples decodes a recording with: an AudioBuffer stand-in of a
  // third of a second.
  class FakeOffline {
    decodeAudioData() {
      return Promise.resolve({ duration: 0.31 });
    }
  }
  (window as unknown as { OfflineAudioContext: unknown }).OfflineAudioContext = FakeOffline;
  // loadSamples fetches each recording's file before decoding it.
  vi.stubGlobal('fetch', async () => ({ arrayBuffer: async () => new ArrayBuffer(8) }));
  return { oscillators, noises, bands, gains, resume };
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
  delete (window as unknown as { OfflineAudioContext?: unknown }).OfflineAudioContext;
  delete (window as unknown as { api?: unknown }).api;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

  it('offers every sound once, in families, and each one plays', async () => {
    const audio = installAudio();
    const { playSound, loadSamples, SOUND_GROUPS, SOUND_OPTIONS } = await freshSounds();
    await loadSamples();

    // The count is the guard that a new recipe didn't get a label but no family:
    // SOUND_OPTIONS is derived from the families, so a sound left out of them is
    // missing here too — and RECIPES/LABELS being Record<SoundId, …> means the
    // compiler catches the other direction.
    expect(SOUND_OPTIONS).toHaveLength(53);
    expect(new Set(SOUND_OPTIONS.map((o) => o.key)).size).toBe(53);
    expect(SOUND_GROUPS.flatMap((g) => g.options.map((o) => o.key))).toEqual(
      SOUND_OPTIONS.map((o) => o.key),
    );
    for (const o of SOUND_OPTIONS) {
      expect(o.label, `label for ${o.key}`).toMatch(/^[A-Z]/);
      const sources = audio.oscillators.length + audio.noises.length;
      expect(playSound(o.key), `${o.key} plays`).toBeGreaterThan(0);
      expect(audio.oscillators.length + audio.noises.length, `${o.key} makes a source`).toBeGreaterThan(
        sources,
      );
    }
  });

  it('keeps every sound inside its family length, and every mix inside its headroom', async () => {
    const audio = installAudio();
    const { playSound, loadSamples, SOUND_GROUPS } = await freshSounds();
    await loadSamples();

    for (const g of SOUND_GROUPS) {
      const tune = g.label.startsWith('Tunes');
      for (const o of g.options) {
        const before = audio.gains.length;
        const ms = playSound(o.key);
        // A notification, not a track — except the tunes, which are the one
        // family that's allowed to be seconds long, and says so in its label.
        expect(ms, `${o.key} is audible`).toBeGreaterThanOrEqual(20);
        if (tune) {
          // A floor rather than a target: the point is to catch a "tune" that
          // silently fell back to a 130ms blip, not to insist every one runs
          // two seconds — the playful ones are shorter on purpose.
          expect(ms, `${o.key} is a tune`).toBeGreaterThanOrEqual(1500);
          expect(ms, `${o.key} is under four seconds`).toBeLessThanOrEqual(4000);
        } else {
          expect(ms, `${o.key} is short`).toBeLessThanOrEqual(950);
        }
        // Headroom: the loudest instant of the mix stays under 1.0, so
        // MASTER_GAIN can't be driven into clipping by a recipe. Each voice's
        // envelope is read back off its gain node — silent at `start`, `peak` by
        // the end of the attack, silent again at `end` — and summed at every
        // voice's peak, which for a melody is a handful of notes ringing
        // together rather than all twenty of them.
        const env = audio.gains
          .slice(before)
          .filter((v) => v.gain.exponentialRampToValueAtTime.mock.calls.length === 2)
          .map((v) => ({
            start: Number(v.gain.setValueAtTime.mock.calls[0][1]),
            peak: Number(v.gain.exponentialRampToValueAtTime.mock.calls[0][0]),
            end: Number(v.gain.exponentialRampToValueAtTime.mock.calls[1][1]),
          }));
        const loudest = Math.max(
          ...env.map((v) =>
            env.reduce((sum, w) => sum + (w.start <= v.start && v.start <= w.end ? w.peak : 0), 0),
          ),
        );
        expect(loudest, `${o.key} loudest instant`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('plays a recording as it is, with nothing between it and the master gain', async () => {
    const audio = installAudio();
    const { playSound, loadSamples } = await freshSounds();
    await loadSamples();

    expect(playSound('shutter')).toBe(310);
    expect(audio.noises).toHaveLength(1);
    expect(audio.noises[0].buffer).toEqual({ duration: 0.31 });
    expect(audio.oscillators).toHaveLength(0);
    expect(audio.bands).toHaveLength(0);
  });

  it('plays a noise voice as a band of white noise rather than a tone', async () => {
    const audio = installAudio();
    const { playSound } = await freshSounds();

    // 'swoosh' is nothing but air: two noise voices, no oscillator at all.
    playSound('swoosh');
    expect(audio.noises).toHaveLength(2);
    expect(audio.oscillators).toHaveLength(0);
    expect(audio.bands.map((b) => b.type)).toEqual(['bandpass', 'bandpass']);
    expect(audio.bands[0].frequency.exponentialRampToValueAtTime).toHaveBeenCalled(); // the sweep
    expect(audio.noises[0].buffer).not.toBeNull(); // the shared noise buffer

    // 'knock' mixes the two kinds: a band of noise over a falling tone.
    playSound('knock');
    expect(audio.noises).toHaveLength(3);
    expect(audio.oscillators).toHaveLength(1);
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
