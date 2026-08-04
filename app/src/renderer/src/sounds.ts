import type { AppSettings, Config } from './env';

// Sound effects for the three moments worth hearing about: filing a request,
// posting a comment, and an agent handing work back for review. Each is
// independently switchable and independently choosable (Configuration →
// Sounds), which is why the settings come in pairs — unchecking one keeps the
// sound it was set to.
//
// The sounds are *synthesized* here rather than shipped as audio files: each is
// a couple of oscillators and a gain envelope through the Web Audio API. That
// keeps them out of the bundle (nothing binary to ship, review or license) and
// makes "a bit shorter, a bit lower" a diff in the table below instead of a
// re-export from an audio editor.

export type SoundId = 'bubble' | 'ping' | 'jingle' | 'pop' | 'chime' | 'tick';

// One oscillator's worth of a sound: a waveform swept from `from` to `to` Hz,
// opened with a short attack and let decay to silence over `dur` seconds.
type Voice = {
  type?: OscillatorType; // default 'sine'
  from: number;
  to?: number; // glide target; omitted = a steady tone
  at?: number; // delay from the trigger, for staggering voices into a melody
  dur: number;
  peak?: number; // 0–1, before MASTER_GAIN
};

const RECIPES: Record<SoundId, Voice[]> = {
  // Rising sine damped almost immediately — a bubble surfacing.
  bubble: [
    { from: 260, to: 760, dur: 0.13, peak: 0.5 },
    { from: 520, to: 1520, dur: 0.1, peak: 0.12 },
  ],
  // Two-partial bell: a fundamental plus its octave, decaying together.
  ping: [
    { from: 1180, dur: 0.34, peak: 0.4 },
    { from: 2360, dur: 0.2, peak: 0.1 },
  ],
  // Three notes up a D–G–C arpeggio, 75ms apart.
  jingle: [
    { type: 'triangle', from: 587.33, dur: 0.18, peak: 0.32 },
    { type: 'triangle', from: 783.99, at: 0.075, dur: 0.18, peak: 0.32 },
    { type: 'triangle', from: 1046.5, at: 0.15, dur: 0.26, peak: 0.32 },
  ],
  // A short drop, no tail — a cork out of a bottle.
  pop: [{ from: 420, to: 150, dur: 0.08, peak: 0.6 }],
  // Soft glassy fifth, the longest of the set.
  chime: [
    { from: 880, dur: 0.6, peak: 0.3 },
    { from: 1320, at: 0.05, dur: 0.5, peak: 0.16 },
  ],
  // Barely there: feedback without a tune, for when a sound every time would
  // otherwise be too much.
  tick: [{ type: 'square', from: 1700, to: 900, dur: 0.035, peak: 0.18 }],
};

export const SOUND_OPTIONS: { key: SoundId; label: string }[] = [
  { key: 'bubble', label: 'Bubble' },
  { key: 'ping', label: 'Ping' },
  { key: 'jingle', label: 'Jingle' },
  { key: 'pop', label: 'Pop' },
  { key: 'chime', label: 'Chime' },
  { key: 'tick', label: 'Tick' },
];

// Everything below this is scaled by MASTER_GAIN, so overall loudness is one
// number rather than six sets of peaks. ATTACK/SILENT exist because an
// exponential ramp can't touch zero: the envelope runs between near-silence and
// the peak, and the oscillator is stopped once it's back down.
const MASTER_GAIN = 0.35;
const ATTACK = 0.006;
const SILENT = 0.0001;

type SoundSetting = 'soundNewRequest' | 'soundNewComment' | 'soundReadyForReview';
type SoundEnabledSetting =
  | 'soundNewRequestEnabled'
  | 'soundNewCommentEnabled'
  | 'soundReadyForReviewEnabled';

export type SoundActionKey = 'newRequest' | 'newComment' | 'readyForReview';

// The rows of the Sounds settings section, in the order they're shown, each
// naming the two settings keys that hold whether it makes a sound and which.
export const SOUND_ACTIONS: {
  key: SoundActionKey;
  label: string;
  hint: string;
  enabledKey: SoundEnabledSetting;
  soundKey: SoundSetting;
  fallback: SoundId;
}[] = [
  {
    key: 'newRequest',
    label: 'Submitting a new request',
    hint: 'When you send a request off to an agent.',
    enabledKey: 'soundNewRequestEnabled',
    soundKey: 'soundNewRequest',
    fallback: 'bubble',
  },
  {
    key: 'readyForReview',
    label: 'An agent submitting for review',
    hint: 'When work comes back and a request is waiting on you — the same moment as the desktop notification.',
    enabledKey: 'soundReadyForReviewEnabled',
    soundKey: 'soundReadyForReview',
    fallback: 'jingle',
  },
  {
    key: 'newComment',
    label: 'Submitting a comment',
    hint: 'Anywhere you post one: the diff, a thread reply, the conversation, a deep dive.',
    enabledKey: 'soundNewCommentEnabled',
    soundKey: 'soundNewComment',
    fallback: 'ping',
  },
];

export type SoundPrefs = Record<SoundSetting, SoundId> & Record<SoundEnabledSetting, boolean>;

export const DEFAULT_SOUND_PREFS: SoundPrefs = {
  soundNewRequest: 'bubble',
  soundNewRequestEnabled: true,
  soundReadyForReview: 'jingle',
  soundReadyForReviewEnabled: true,
  soundNewComment: 'ping',
  soundNewCommentEnabled: true,
};

// Settings as stored → the pair each action actually plays with. An unset or
// unknown sound name falls back to that action's default; only an explicit
// `false` counts as off, so settings written before this existed sound.
export function readSoundPrefs(settings: Partial<AppSettings> | undefined): SoundPrefs {
  const prefs = { ...DEFAULT_SOUND_PREFS };
  for (const a of SOUND_ACTIONS) {
    const id = settings?.[a.soundKey];
    if (typeof id === 'string' && id in RECIPES) prefs[a.soundKey] = id as SoundId;
    prefs[a.enabledKey] = settings?.[a.enabledKey] !== false;
  }
  return prefs;
}

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let prefs: SoundPrefs = { ...DEFAULT_SOUND_PREFS };

// Lazily built, and only on the first sound: constructing an AudioContext takes
// a real audio device, so a window that never plays anything never opens one.
// Null means this environment has no Web Audio at all (jsdom under the tests),
// which every caller treats as "no sound", not as an error.
function audio(): AudioContext | null {
  if (ctx) return ctx;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
    master = ctx.createGain();
    master.gain.value = MASTER_GAIN;
    master.connect(ctx.destination);
  } catch {
    ctx = null;
    master = null;
    return null;
  }
  return ctx;
}

// The window's one AudioContext, for narration.ts — which plays Piper's WAV
// through it rather than opening a second one, so both share this file's lazy
// construction and the gesture unlock installSounds sets up. Null means no Web
// Audio here at all, which every caller treats as "no sound".
export function audioContext(): AudioContext | null {
  return audio();
}

// Returns how long the sound will take, in ms — 0 when nothing is going to play
// (no Web Audio here at all), which is what a caller about to tear its window
// down waits on before doing it. Never throws: a sound that can't play is not a
// failure of whatever action asked for it.
export function playSound(id: SoundId): number {
  const c = audio();
  if (!c || !master) return 0;
  // Chromium keeps an AudioContext suspended until its window has been
  // interacted with. resume() is async, but the voices below are scheduled on
  // the context's own clock, which doesn't advance while it's suspended — so
  // they play from the top once it starts rather than being cut off.
  if (c.state === 'suspended') void c.resume();
  const now = c.currentTime;
  const voices = RECIPES[id] ?? RECIPES.bubble;
  for (const v of voices) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = v.type ?? 'sine';
    const start = now + (v.at ?? 0);
    const end = start + v.dur;
    osc.frequency.setValueAtTime(v.from, start);
    if (v.to != null && v.to !== v.from) osc.frequency.exponentialRampToValueAtTime(v.to, end);
    gain.gain.setValueAtTime(SILENT, start);
    gain.gain.exponentialRampToValueAtTime(v.peak ?? 0.3, start + ATTACK);
    gain.gain.exponentialRampToValueAtTime(SILENT, end);
    osc.connect(gain).connect(master);
    osc.start(start);
    osc.stop(end + 0.02);
  }
  return Math.round(Math.max(...voices.map((v) => (v.at ?? 0) + v.dur)) * 1000);
}

// What the call sites use: the action, not the sound. Returns 0 — plays nothing
// — when that action is switched off.
export function playActionSound(key: SoundActionKey): number {
  const action = SOUND_ACTIONS.find((a) => a.key === key);
  if (!action || !prefs[action.enabledKey]) return 0;
  return playSound(prefs[action.soundKey]);
}

export function setSoundPrefs(next: SoundPrefs): void {
  prefs = next;
}

// Called once per window from main.tsx, next to the other per-window installs.
// Caching the settings here is what lets playActionSound be a plain synchronous
// call at the moment of the action instead of an IPC round trip.
export function installSounds(): void {
  const apply = (c: Config): void => setSoundPrefs(readSoundPrefs(c.settings));
  window.api
    .getConfig()
    .then(apply)
    .catch(() => {}); // defaults already loaded; a failed read isn't worth a banner
  window.api.onEvent(({ name, data }) => {
    if (name === 'config:updated') apply(data as Config);
  });
  // An agent submitting for review is not a user gesture, so the context it
  // would have to open is one Chromium refuses to start. Open it on the
  // window's first click/keypress instead, when it is allowed to run.
  const unlock = (): void => {
    const c = audio();
    if (c?.state === 'suspended') void c.resume();
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
}
