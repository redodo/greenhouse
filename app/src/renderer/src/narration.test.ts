// The narration module's contract — like sounds.test.ts, entirely about *what
// gets said and when*, since how Alba sounds is only judgeable by ear (see
// scripts/serve-narration-demo.sh). What's pinned here: the line each moment
// says, that a switched-off narration asks the host for nothing at all, that two
// narrations at once don't talk over each other, and that every way the host can
// fail to speak (not installed, piper broken, no Web Audio) is silence rather
// than a throw — a submission must still land.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A WAV that never gets decoded: playback needs Web Audio, which jsdom hasn't
// got, so a test that only cares about *what was asked for* leaves it absent.
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);

// Enough of an AudioContext to see a buffer reach the output. Mirrors the one in
// sounds.test.ts — the two modules share the real context, and this is the shape
// narration.ts uses of it.
//
// `autoEnd: false` leaves each playback running until the test ends it, which is
// the only way to observe that the *next* one is being held back rather than
// merely having finished quickly.
function installAudio({
  state = 'running',
  autoEnd = true,
}: { state?: 'running' | 'suspended'; autoEnd?: boolean } = {}) {
  const played: { started: boolean; end: () => void }[] = [];
  const gains: { value: number }[] = [];
  const decode = vi.fn().mockResolvedValue({ duration: 2.4 });
  const resume = vi.fn();
  class FakeContext {
    state = state;
    currentTime = 0;
    destination = {};
    resume = resume;
    decodeAudioData = decode;
    createGain() {
      const gain = { value: 0 };
      gains.push(gain);
      return { gain, connect: (dest: unknown) => dest };
    }
    createBufferSource() {
      const src = {
        buffer: null,
        onended: null as null | (() => void),
        connect: (dest: unknown) => dest,
        start() {
          entry.started = true;
          if (autoEnd) setTimeout(() => src.onended?.(), 0);
        },
      };
      const entry = { started: false, end: () => src.onended?.() };
      played.push(entry);
      return src;
    }
  }
  (window as unknown as { AudioContext: unknown }).AudioContext = FakeContext;
  return { played, gains, decode, resume };
}

// Per-window module state (the enabled flag, the playback queue), so each test
// gets its own copy rather than the last test's.
async function freshNarration() {
  vi.resetModules();
  return import('./narration');
}

function installApi(narrateImpl?: () => Promise<Uint8Array | null>) {
  const narrate = vi.fn(narrateImpl ?? (() => Promise.resolve(WAV)));
  (window as unknown as { api: unknown }).api = { narrate };
  return narrate;
}

beforeEach(() => {
  delete (window as unknown as { AudioContext?: unknown }).AudioContext;
  delete (window as unknown as { api?: unknown }).api;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('narration lines', () => {
  it('names the request in each of the three moments', async () => {
    const { narrationLine } = await freshNarration();

    expect(narrationLine('readyForReview', 'Narrator support')).toBe(
      'Narrator support request is ready for review.',
    );
    expect(narrationLine('question', 'Narrator support')).toBe(
      'Narrator support request has a question for you.',
    );
    expect(narrationLine('failed', 'Narrator support')).toBe('Narrator support request has failed.');
  });

  it('reads a title as one line, however it was typed', async () => {
    const { narrationLine } = await freshNarration();

    expect(narrationLine('readyForReview', '  Sound  the\nthree moments ')).toBe(
      'Sound the three moments request is ready for review.',
    );
    // An untitled request degrades into the sentence the desktop notification
    // says for the same case, rather than a line starting mid-air.
    expect(narrationLine('readyForReview', '')).toBe('A request is ready for review.');
  });
});

describe('narrate', () => {
  it('says nothing, and asks the host for nothing, while switched off', async () => {
    installAudio();
    const narrate$ = installApi();
    const { narrate } = await freshNarration();

    narrate('readyForReview', 'Narrator support');
    await new Promise((r) => setTimeout(r, 0));
    expect(narrate$).not.toHaveBeenCalled();
  });

  it('speaks the moment it is switched on for, and plays what the host answers', async () => {
    const audio = installAudio();
    const narrate$ = installApi();
    const { narrate, applyNarrationSettings } = await freshNarration();
    applyNarrationSettings({ narrationEnabled: true });

    narrate('readyForReview', 'Narrator support');
    await vi.waitFor(() => expect(audio.played).toHaveLength(1));
    // Nothing picked: the host is left to resolve its own default voice and pace.
    expect(narrate$).toHaveBeenCalledWith('Narrator support request is ready for review.', {
      voice: '',
      speed: 0,
    });
    expect(audio.played[0].started).toBe(true);
  });

  it('says it in the voice and at the speed that were picked', async () => {
    installAudio();
    const narrate$ = installApi();
    const { narrate, applyNarrationSettings } = await freshNarration();
    applyNarrationSettings({
      narrationEnabled: true,
      narrationVoice: 'en_US-amy-medium',
      narrationSpeed: 1.3,
    });

    narrate('failed', 'Narrator support');
    await vi.waitFor(() => expect(narrate$).toHaveBeenCalled());
    expect(narrate$).toHaveBeenCalledWith('Narrator support request has failed.', {
      voice: 'en_US-amy-medium',
      speed: 1.3,
    });
  });

  it('speaks at the volume that was set, and at the shipped level until one is', async () => {
    const audio = installAudio();
    installApi();
    const { narrate, applyNarrationSettings, narrationGain } = await freshNarration();
    applyNarrationSettings({ narrationEnabled: true });

    // The last gain node made is this line's own — the first one is sounds.ts's
    // master, created with the shared context.
    const spoken = () => audio.gains[audio.gains.length - 1].value;

    narrate('readyForReview', 'Narrator support');
    await vi.waitFor(() => expect(audio.played).toHaveLength(1));
    // The slider position is a perceptual one, so what reaches the gain node is
    // the amplitude it stands for, not the position itself.
    expect(spoken()).toBeCloseTo(narrationGain(0.8), 6);
    expect(spoken()).toBeLessThan(0.8);

    // A level the human moved the slider to — including all the way down, which
    // is a volume of zero rather than the default creeping back in.
    applyNarrationSettings({ narrationEnabled: true, narrationVolume: 0 });
    narrate('failed', 'Narrator support');
    await vi.waitFor(() => expect(audio.played).toHaveLength(2));
    expect(spoken()).toBe(0);

    // Full is full: the taper only bends the travel between the ends.
    applyNarrationSettings({ narrationEnabled: true, narrationVolume: 1 });
    narrate('failed', 'Narrator support');
    await vi.waitFor(() => expect(audio.played).toHaveLength(3));
    expect(spoken()).toBe(1);
  });

  it('halves the perceived loudness halfway down the slider', async () => {
    const { narrationGain } = await freshNarration();
    // Stevens' law: half as loud is about -10 dB, an amplitude of ~0.32. That is
    // the whole point of the taper, so it gets its own assertion rather than
    // riding on the exponent's spelling.
    expect(narrationGain(0.5)).toBeCloseTo(0.315, 2);
    expect(narrationGain(0.25)).toBeCloseTo(0.315 ** 2, 2);
  });

  it('waits out the sound it follows before speaking', async () => {
    vi.useFakeTimers();
    try {
      const audio = installAudio();
      installApi();
      const { narrate, applyNarrationSettings } = await freshNarration();
      applyNarrationSettings({ narrationEnabled: true });

      // 410ms is what a 'jingle' reports; the line starts a beat after it.
      narrate('readyForReview', 'Narrator support', 410);
      await vi.advanceTimersByTimeAsync(400);
      expect(audio.played).toHaveLength(0); // the jingle is still playing
      await vi.advanceTimersByTimeAsync(200);
      expect(audio.played).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('plays two narrations one after the other rather than over each other', async () => {
    const audio = installAudio({ autoEnd: false });
    const narrate$ = installApi();
    const { speakNarration } = await freshNarration();

    const first = speakNarration('one request is ready for review.');
    const second = speakNarration('another request has failed.');
    // Both are synthesized at once (a subprocess each on the host)…
    await vi.waitFor(() => expect(narrate$).toHaveBeenCalledTimes(2));
    // …but only one is *playing*: the second's buffer isn't even created until
    // the first has ended.
    await vi.waitFor(() => expect(audio.played).toHaveLength(1));
    audio.played[0].end();
    await first;
    await vi.waitFor(() => expect(audio.played).toHaveLength(2));
    audio.played[1].end();
    await second;
  });

  it('resumes a context Chromium suspended for want of a gesture', async () => {
    const audio = installAudio({ state: 'suspended' });
    installApi();
    const { speakNarration } = await freshNarration();

    await speakNarration('a request is ready for review.');
    expect(audio.resume).toHaveBeenCalled();
    expect(audio.played).toHaveLength(1);
  });

  it('stays silent when the host cannot speak, and keeps speaking after one that threw', async () => {
    const audio = installAudio();
    // Nothing installed (null), then a WAV Chromium refuses, then a good one.
    const narrate$ = installApi();
    narrate$
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(WAV)
      .mockResolvedValueOnce(WAV);
    audio.decode.mockRejectedValueOnce(new Error('not a WAV'));
    const { speakNarration } = await freshNarration();

    await speakNarration('nothing installed.');
    expect(audio.played).toHaveLength(0);
    await speakNarration('undecodable.');
    await speakNarration('this one is fine.');
    expect(audio.played).toHaveLength(1); // only the last one reached the output
  });

  it('is silent where there is no Web Audio at all', async () => {
    installApi();
    const { speakNarration } = await freshNarration();

    await expect(speakNarration('a request is ready for review.')).resolves.toBeUndefined();
  });

  it('survives an api with no narrate at all', async () => {
    installAudio();
    (window as unknown as { api: unknown }).api = {};
    const { speakNarration } = await freshNarration();

    await expect(speakNarration('a request is ready for review.')).resolves.toBeUndefined();
  });
});
