import { audioContext } from './sounds';
import type { AppSettings } from './env';

// Spoken narration of the three moments an agent hands a turn back: it submitted
// for review, it asked a question, or it failed. Each is said after that
// moment's sound (sounds.ts) rather than instead of it — the sound is what makes
// you look up, the line is which request it was about.
//
// This half decides what is said and plays it. The voice itself is synthesized
// host-side by Piper TTS (app/src/main/narrate.ts), which answers a WAV over
// `window.api.narrate`; a renderer is the only part of the app with an audio
// output, so playback lands here, through the same AudioContext (and the same
// one-time unlock) the UI sounds use.

export type NarrationKind = 'readyForReview' | 'question' | 'failed';

// What each moment says. `name` is the request's title, and reads as part of the
// sentence — an untitled request falls back to "A", so the line degrades into
// the same "A request is ready for review" the desktop notification says.
const LINES: Record<NarrationKind, (name: string) => string> = {
  readyForReview: (name) => `${name} request is ready for review.`,
  question: (name) => `${name} request has a question for you.`,
  failed: (name) => `${name} request has failed.`,
};

export function narrationLine(kind: NarrationKind, title: string): string {
  const name = String(title ?? '').replace(/\s+/g, ' ').trim() || 'A';
  return LINES[kind](name);
}

// The sample the Configuration section's play button speaks, so pressing it is
// the same thing you will hear when work comes back.
export const NARRATION_SAMPLE = narrationLine('readyForReview', 'Narrator support');

// The speaking rates offered beside the voice — piper takes the inverse of these
// as --length_scale, per invocation, so this costs nothing and needs no second
// download. A handful of steps rather than a slider: what's wanted is "a bit
// quicker than that", not a number.
export const NARRATION_SPEEDS: { value: number; label: string }[] = [
  { value: 0.85, label: '0.85×' },
  { value: 1, label: '1×' },
  { value: 1.15, label: '1.15×' },
  { value: 1.3, label: '1.3×' },
];

// How loud the voice is, as the human set it (Configuration → Sounds and
// narrator): a 0–1 slider position, turned into an amplitude by `narrationGain`
// below. Its own gain node rather than sounds.ts's master gain — the voice is
// a lot louder than a two-oscillator chime at the same gain, so the two are set
// by ear against each other, and this slider moves only the speech. The default
// is roughly the level narration shipped at.
export const DEFAULT_NARRATION_VOLUME = 0.8;

export function clampVolume(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return DEFAULT_NARRATION_VOLUME;
  return Math.min(1, Math.max(0, n));
}

// The slider is a position, not an amplitude. Loudness grows with roughly the
// 0.6th power of amplitude (Stevens' law: -10 dB, an amplitude of 0.32, is what
// sounds like "half as loud"), so a slider handed straight to a gain node feels
// wrong in both directions: the top half of its travel barely gets quieter, and
// everything audibly quiet is crammed into the last centimetre. Raising the
// position to 1/0.6 undoes that curve, so halfway up the slider sounds half as
// loud, and each equal step down is the same drop in dB-ish terms.
const VOLUME_EXPONENT = 5 / 3;

export function narrationGain(v: unknown): number {
  const position = clampVolume(v);
  return position ** VOLUME_EXPONENT;
}
// A beat between the sound ending and the voice starting — back to back, the
// jingle's tail sounds like the first syllable.
const SOUND_GAP_MS = 120;

let enabled = false;
// Which voice says it and how fast, as the human set them. Empty/0 means "the
// host's default", which is narrate.ts's business to resolve — this side never
// needs to know which id that is.
let voice = '';
let speed = 0;
let volume = DEFAULT_NARRATION_VOLUME;
// Narrations play one after another: two requests coming back at once would
// otherwise talk over each other. Synthesis still overlaps (it's a subprocess
// each, ~0.3s) — only playback is serialized.
let queue: Promise<void> = Promise.resolve();

export function setNarrationEnabled(on: boolean): void {
  enabled = on;
}

// Called wherever config lands, the same way the sound prefs are cached: this is
// what lets a call site narrate without an IPC round trip to ask whether it may,
// or which voice it should be in.
export function applyNarrationSettings(settings: Partial<AppSettings> | undefined): void {
  setNarrationEnabled(settings?.narrationEnabled === true);
  voice = typeof settings?.narrationVoice === 'string' ? settings.narrationVoice : '';
  speed = Number(settings?.narrationSpeed) || 0;
  volume = clampVolume(settings?.narrationVolume);
}

export function narrationEnabled(): boolean {
  return enabled;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function play(bytes: Uint8Array, gainValue: number): Promise<void> {
  const ctx = audioContext();
  if (!ctx) return; // no Web Audio here (jsdom, no audio device) — silent, not broken
  if (ctx.state === 'suspended') {
    try {
      await ctx.resume();
    } catch {
      /* still suspended: the buffer below just won't be heard */
    }
  }
  // decodeAudioData detaches the buffer it's given, so hand it a copy of our own
  // bytes rather than the view IPC delivered.
  const wav = bytes.slice().buffer as ArrayBuffer;
  const buffer = await ctx.decodeAudioData(wav);
  const src = ctx.createBufferSource();
  const gain = ctx.createGain();
  gain.gain.value = gainValue;
  src.buffer = buffer;
  src.connect(gain).connect(ctx.destination);
  await new Promise<void>((resolve) => {
    src.onended = () => resolve();
    src.start();
  });
}

// Say `text`, no more than once at a time, starting no sooner than `afterMs`
// from now (which is how it lands after a sound that is still playing).
// Synthesis starts immediately, in parallel with that sound, so the wait is
// usually already over by the time the WAV is here. Resolves when it has been
// said — nothing awaits it in the app, but the tests do.
//
// `voice`/`speed`/`volume` override the settings for this one line: that's how the
// Configuration pickers preview the voice, pace and level being *chosen*, which
// are a save away from being the ones settled here.
export function speakNarration(
  text: string,
  afterMs = 0,
  opts: { voice?: string; speed?: number; volume?: number } = {},
): Promise<void> {
  const said = { voice: opts.voice ?? voice, speed: opts.speed ?? speed };
  // Loudness is ours, not piper's — it never reaches the host.
  const gain = narrationGain(opts.volume === undefined ? volume : opts.volume);
  const wav = Promise.resolve(window.api.narrate?.(text, said) ?? null).catch(() => null);
  const notBefore = Date.now() + afterMs;
  queue = queue.then(async () => {
    const bytes = await wav;
    if (!bytes || !bytes.length) return; // nothing to say: not installed, or piper failed
    const wait = notBefore - Date.now();
    if (wait > 0) await sleep(wait);
    await play(bytes, gain);
  });
  // Keep the chain alive: one narration that throws (a WAV Chromium won't
  // decode) must not silence every later one.
  queue = queue.catch(() => {});
  return queue;
}

// What the call sites use: the moment and the request, not a sentence. `soundMs`
// is what that moment's sound reported (0 when it is switched off), so the voice
// waits it out.
export function narrate(kind: NarrationKind, title: string, soundMs = 0): void {
  if (!enabled) return;
  void speakNarration(narrationLine(kind, title), soundMs > 0 ? soundMs + SOUND_GAP_MS : 0);
}
