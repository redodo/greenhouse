import type { AppSettings, Config } from './env';
import SHUTTER_MP3 from '../../../vendor/freesound-shutter/shutter.mp3';

// Sound effects for the four moments worth hearing about: filing a request,
// posting a comment, an agent handing work back for review, and screenshotting
// a widget into the reply box. Each is
// independently switchable and independently choosable (Configuration →
// Sounds), which is why the settings come in pairs — unchecking one keeps the
// sound it was set to.
//
// The sounds are *synthesized* here rather than shipped as audio files: each is
// a couple of voices and a gain envelope through the Web Audio API. That keeps
// them out of the bundle (nothing binary to ship, review or license) and makes
// "a bit shorter, a bit lower" a diff in the table below instead of a re-export
// from an audio editor — which is also why there are fifty-three of them: another
// one costs three lines, so the palette can be wide enough to actually pick from.
//
// One sound is a recording instead: the shutter (SAMPLES below), because no
// synthesized click read as a camera. Its tuning is applied to the file by the
// script that writes it, scripts/update-shutter-sound.sh.

export type SoundId =
  // Tones and bells — one struck thing, ringing.
  | 'ping'
  | 'chime'
  | 'bell'
  | 'glass'
  | 'chord'
  | 'sonar'
  | 'doorbell'
  // Melodies — more than one note, going somewhere.
  | 'jingle'
  | 'marimba'
  | 'harp'
  | 'fanfare'
  | 'flourish'
  | 'victory'
  | 'question'
  | 'rise'
  // Playful — a shape you'd read as a character rather than a notification.
  | 'bubble'
  | 'pop'
  | 'coin'
  | 'powerup'
  | 'warp'
  | 'chirp'
  | 'boing'
  | 'trill'
  | 'flutter'
  | 'whistle'
  // Short and physical — no pitch to speak of, just a knock or a rush of air.
  | 'tick'
  | 'click'
  | 'knock'
  | 'thunk'
  | 'shaker'
  | 'swoosh'
  | 'shutter'
  // Tunes, seconds long rather than fractions of one — for the one moment that
  // can carry it: the house's own first, then quotations, then the ones written
  // here.
  | 'greenhouse'
  | 'bach'
  | 'invention'
  | 'vivaldi'
  | 'mozart'
  | 'beethoven'
  | 'elise'
  | 'fifth'
  | 'surprise'
  | 'danube'
  | 'waltz'
  | 'musicbox'
  | 'overture'
  | 'baroque'
  | 'chorale'
  | 'gigue'
  | 'gavotte'
  | 'toccata'
  | 'serenade'
  | 'rondo'
  | 'cadence';

// One voice of a sound: a source swept from `from` to `to` Hz, opened with a
// short attack and let decay to silence over `dur` seconds. Two sources only —
// an oscillator (pitched) or a band of white noise (`noise`, everything a
// waveform can't do: knocks, air, brushed transients). Deliberately no
// modulation, no LFOs, no effects: a sound is a handful of rows in this table,
// which is what keeps the file below a synth and this a lookup rather than a
// signal graph anyone has to reason about.
type Voice = {
  type?: OscillatorType; // default 'sine'; ignored by a noise voice
  noise?: true; // white noise through a bandpass at from→to, instead of a tone
  q?: number; // noise only: bandpass Q, 0.7 airy … 8 nearly pitched (default 1)
  from: number;
  to?: number; // glide target; omitted = a steady tone
  at?: number; // delay from the trigger, for staggering voices into a melody
  dur: number;
  attack?: number; // seconds to reach `peak`; longer than the default = a swell
  peak?: number; // 0–1, before MASTER_GAIN
};

// Note name → Hz, equal temperament off A4 = 440. Only the tunes at the bottom
// use it: at four notes you read 783.99 fine, at twenty you don't.
const SEMITONE: Record<string, number> = { C: -9, D: -7, E: -5, F: -4, G: -2, A: 0, B: 2 };
function hz(note: string): number {
  const octave = Number(note.slice(-1));
  return 440 * 2 ** ((SEMITONE[note[0]] + (note.includes('#') ? 1 : 0)) / 12 + (octave - 4));
}

// A line of melody as one string, notes a steady `step` apart: '-' holds the note
// before it for another step, '.' rests. Still the same Voice rows underneath —
// this only spares the table twenty near-identical ones per tune, and lets two
// calls with the same rhythm line up as staves (a melody over its own bass).
// `ring` is how long a note sounds relative to the step: under 1 plucks, over 1
// runs the notes into each other. `at` starts the line partway in, which is how
// one gets louder halfway (a line has one `peak`, so a crescendo is two lines).
function tune(
  notes: string,
  o: { step: number; type?: OscillatorType; peak?: number; ring?: number; at?: number },
): Voice[] {
  const voices: Voice[] = [];
  notes.split(/\s+/).forEach((note, i) => {
    if (note === '-') {
      if (voices.length) voices[voices.length - 1].dur += o.step;
      return;
    }
    if (note === '.') return;
    voices.push({
      type: o.type,
      from: hz(note),
      at: (o.at ?? 0) + i * o.step,
      dur: o.step * (o.ring ?? 1.2),
      peak: o.peak,
    });
  });
  return voices;
}

// The sounds that are recordings rather than RECIPES: the URL of an MP3 the
// build emits, fetched and decoded once (loadSamples) and played as it is,
// into MASTER_GAIN like every other sound. Any filtering or level change is
// made to the file by the script that writes it (scripts/update-shutter-sound.sh).
type SampleId = 'shutter';
const SAMPLES: Record<SampleId, { url: string }> = {
  shutter: { url: SHUTTER_MP3 },
};
const isSample = (id: string): id is SampleId => id in SAMPLES;

const RECIPES: Record<Exclude<SoundId, SampleId>, Voice[]> = {
  // ── Tones and bells ──────────────────────────────────────────────────────
  // Two-partial bell: a fundamental plus its octave, decaying together.
  ping: [
    { from: 1180, dur: 0.34, peak: 0.4 },
    { from: 2360, dur: 0.2, peak: 0.1 },
  ],
  // Soft glassy fifth.
  chime: [
    { from: 880, dur: 0.6, peak: 0.3 },
    { from: 1320, at: 0.05, dur: 0.5, peak: 0.16 },
  ],
  // A real bell rings *inharmonic* partials (2.76× and 5.4× the fundamental,
  // the classic hum/tierce ratios) — that, plus the long tail, is the whole
  // difference between this and `ping`.
  bell: [
    { from: 660, dur: 0.9, peak: 0.3 },
    { from: 1822, dur: 0.5, peak: 0.1 },
    { from: 3564, dur: 0.28, peak: 0.05 },
  ],
  // Two near-identical highs beating slowly against each other: the shimmer is
  // the 12 Hz difference, not a tremolo.
  glass: [
    { from: 1568, dur: 0.5, peak: 0.2 },
    { from: 1580, dur: 0.5, peak: 0.2 },
    { from: 2350, at: 0.02, dur: 0.35, peak: 0.07 },
  ],
  // A C major triad, strummed rather than struck (12ms apart).
  chord: [
    { from: 523.25, dur: 0.55, peak: 0.22 },
    { from: 659.25, at: 0.012, dur: 0.55, peak: 0.18 },
    { from: 783.99, at: 0.024, dur: 0.55, peak: 0.16 },
  ],
  // Low, roomy, and answered by its own echo 420ms later.
  sonar: [
    { from: 300, dur: 0.7, peak: 0.36 },
    { from: 300, at: 0.42, dur: 0.5, peak: 0.11 },
  ],
  // Ding-dong: a major third down, the second note left to hang.
  doorbell: [
    { type: 'triangle', from: 659.25, dur: 0.45, peak: 0.3 },
    { type: 'triangle', from: 523.25, at: 0.22, dur: 0.6, peak: 0.3 },
  ],

  // ── Melodies ─────────────────────────────────────────────────────────────
  // Three notes up a D–G–C arpeggio, 75ms apart.
  jingle: [
    { type: 'triangle', from: 587.33, dur: 0.18, peak: 0.32 },
    { type: 'triangle', from: 783.99, at: 0.075, dur: 0.18, peak: 0.32 },
    { type: 'triangle', from: 1046.5, at: 0.15, dur: 0.26, peak: 0.32 },
  ],
  // Wooden two-note mallet: each note is a sine plus a quick octave ping, which
  // is what reads as struck wood rather than a beep.
  marimba: [
    { from: 783.99, dur: 0.22, peak: 0.3 },
    { from: 1568, dur: 0.09, peak: 0.08 },
    { from: 1046.5, at: 0.085, dur: 0.3, peak: 0.28 },
    { from: 2093, at: 0.085, dur: 0.09, peak: 0.06 },
  ],
  // Five-note pentatonic run up, 50ms apart — no semitones, so it can't sound
  // wrong however it lands.
  harp: [
    { type: 'triangle', from: 523.25, dur: 0.3, peak: 0.18 },
    { type: 'triangle', from: 587.33, at: 0.05, dur: 0.3, peak: 0.18 },
    { type: 'triangle', from: 698.46, at: 0.1, dur: 0.3, peak: 0.18 },
    { type: 'triangle', from: 880, at: 0.15, dur: 0.3, peak: 0.18 },
    { type: 'triangle', from: 1046.5, at: 0.2, dur: 0.45, peak: 0.2 },
  ],
  // Two short calls on the same note, then the octave held as a chord.
  fanfare: [
    { type: 'triangle', from: 783.99, dur: 0.1, peak: 0.28 },
    { type: 'triangle', from: 783.99, at: 0.12, dur: 0.1, peak: 0.28 },
    { type: 'triangle', from: 1046.5, at: 0.24, dur: 0.42, peak: 0.28 },
    { type: 'triangle', from: 1318.51, at: 0.24, dur: 0.42, peak: 0.12 },
  ],
  // `fanfare`'s idea taken upward: three quick steps up a G major triad and then
  // the octave held. Shorter steps than `harp`, so it arrives rather than runs.
  flourish: [
    { type: 'triangle', from: 783.99, dur: 0.08, peak: 0.22 },
    { type: 'triangle', from: 987.77, at: 0.07, dur: 0.08, peak: 0.22 },
    { type: 'triangle', from: 1174.66, at: 0.14, dur: 0.08, peak: 0.22 },
    { type: 'triangle', from: 1567.98, at: 0.21, dur: 0.34, peak: 0.24 },
  ],
  // Da-da-da-DAA: three on the spot, then up a fourth and held with its octave
  // over it. The longest thing here, and the most pleased with itself.
  victory: [
    { type: 'triangle', from: 659.25, dur: 0.09, peak: 0.22 },
    { type: 'triangle', from: 659.25, at: 0.11, dur: 0.09, peak: 0.22 },
    { type: 'triangle', from: 659.25, at: 0.22, dur: 0.09, peak: 0.22 },
    { type: 'triangle', from: 880, at: 0.33, dur: 0.4, peak: 0.26 },
    { from: 1760, at: 0.33, dur: 0.22, peak: 0.06 },
  ],
  // Rising, and left unresolved — the second note keeps sliding up. A question
  // read out loud does the same thing.
  question: [
    { from: 587.33, dur: 0.16, peak: 0.3 },
    { from: 880, to: 987.77, at: 0.13, dur: 0.3, peak: 0.3 },
  ],
  // A swell rather than a hit: 80ms of attack under a rising glide, with a
  // sparkle where it arrives. Something leaving, not something landing.
  rise: [
    { type: 'triangle', from: 330, to: 990, dur: 0.35, attack: 0.08, peak: 0.3 },
    { from: 1568, at: 0.3, dur: 0.25, peak: 0.12 },
  ],

  // ── Playful ──────────────────────────────────────────────────────────────
  // Rising sine damped almost immediately — a bubble surfacing.
  bubble: [
    { from: 260, to: 760, dur: 0.13, peak: 0.5 },
    { from: 520, to: 1520, dur: 0.1, peak: 0.12 },
  ],
  // A short drop, no tail — a cork out of a bottle.
  pop: [{ from: 420, to: 150, dur: 0.08, peak: 0.6 }],
  // Squares, a fourth apart, the second one held: the arcade pickup.
  coin: [
    { type: 'square', from: 987.77, dur: 0.07, peak: 0.24 },
    { type: 'square', from: 1318.51, at: 0.07, dur: 0.22, peak: 0.22 },
  ],
  // `coin`'s squares, but six of them climbing in 200ms — the arcade ladder up.
  powerup: [
    { type: 'square', from: 523.25, dur: 0.06, peak: 0.15 },
    { type: 'square', from: 659.25, at: 0.04, dur: 0.06, peak: 0.15 },
    { type: 'square', from: 783.99, at: 0.08, dur: 0.06, peak: 0.15 },
    { type: 'square', from: 1046.5, at: 0.12, dur: 0.06, peak: 0.15 },
    { type: 'square', from: 1318.51, at: 0.16, dur: 0.06, peak: 0.15 },
    { type: 'square', from: 1567.98, at: 0.2, dur: 0.18, peak: 0.18 },
  ],
  // The same squares glided instead of stepped — a whoop up two octaves, capped
  // by a blip where it lands.
  warp: [
    { type: 'square', from: 300, to: 1400, dur: 0.28, peak: 0.28 },
    { type: 'square', from: 600, to: 2800, dur: 0.28, peak: 0.1 },
    { type: 'square', from: 1760, at: 0.26, dur: 0.12, peak: 0.2 },
  ],
  // Two fast up-glides on top of each other — a bird, at a bird's pitch.
  chirp: [
    { from: 1800, to: 2900, dur: 0.05, peak: 0.3 },
    { from: 2000, to: 3200, at: 0.07, dur: 0.06, peak: 0.25 },
  ],
  // Down hard, then a smaller bounce back up.
  boing: [
    { type: 'triangle', from: 700, to: 220, dur: 0.18, peak: 0.4 },
    { type: 'triangle', from: 260, to: 520, at: 0.16, dur: 0.12, peak: 0.18 },
  ],
  // A–C–A–C as fast as it reads: four notes in 240ms.
  trill: [
    { from: 880, dur: 0.09, peak: 0.24 },
    { from: 1046.5, at: 0.05, dur: 0.09, peak: 0.24 },
    { from: 880, at: 0.1, dur: 0.09, peak: 0.24 },
    { from: 1046.5, at: 0.15, dur: 0.2, peak: 0.24 },
  ],
  // `trill` widened and hurried: six notes a fifth apart in 260ms rather than
  // four a third apart. Reads as excited where the trill reads as neat.
  flutter: [
    { from: 880, dur: 0.07, peak: 0.15 },
    { from: 1318.51, at: 0.04, dur: 0.07, peak: 0.15 },
    { from: 880, at: 0.08, dur: 0.07, peak: 0.15 },
    { from: 1318.51, at: 0.12, dur: 0.07, peak: 0.15 },
    { from: 880, at: 0.16, dur: 0.07, peak: 0.15 },
    { from: 1318.51, at: 0.2, dur: 0.16, peak: 0.16 },
  ],
  // Up over the top and back down, one continuous slide handed between two
  // voices — a slide whistle needs the turn, not just the rise.
  whistle: [
    { from: 700, to: 1500, dur: 0.13, peak: 0.28 },
    { from: 1500, to: 900, at: 0.12, dur: 0.18, peak: 0.28 },
  ],

  // ── Short and physical ───────────────────────────────────────────────────
  // Barely there: feedback without a tune, for when a sound every time would
  // otherwise be too much.
  tick: [{ type: 'square', from: 1700, to: 900, dur: 0.035, peak: 0.18 }],
  // Crisper than `tick` and shorter: a 20ms band of noise up top, with just
  // enough tone under it to have a pitch. A keystroke.
  click: [
    { noise: true, from: 2400, q: 1.5, dur: 0.02, peak: 0.5 },
    { type: 'square', from: 1100, dur: 0.012, peak: 0.15 },
  ],
  // Knuckle on wood: a narrow band of noise low down over a falling thump.
  knock: [
    { noise: true, from: 260, q: 2, dur: 0.07, peak: 0.6 },
    { from: 150, to: 90, dur: 0.08, peak: 0.4 },
  ],
  // The same idea with no noise in it at all — a soft body hit, all bottom end.
  thunk: [
    { from: 180, to: 60, dur: 0.14, peak: 0.6 },
    { type: 'triangle', from: 90, dur: 0.1, peak: 0.2 },
  ],
  // Two brushed bursts of wide, high noise falling in pitch — a hand shaker.
  shaker: [
    { noise: true, from: 7000, to: 4000, q: 0.8, dur: 0.05, peak: 0.35 },
    { noise: true, from: 6000, to: 3200, q: 0.8, at: 0.09, dur: 0.07, peak: 0.25 },
  ],
  // Air: a wide noise band swept up over a quarter second, swelling in rather
  // than starting. Nothing pitched happens here at all.
  swoosh: [
    { noise: true, from: 400, to: 3000, q: 0.7, dur: 0.26, attack: 0.1, peak: 0.5 },
    { noise: true, from: 300, to: 1800, q: 0.9, dur: 0.3, attack: 0.12, peak: 0.2 },
  ],

  // ── Tunes ────────────────────────────────────────────────────────────────
  // Seconds long rather than fractions of one, so they're a different
  // proposition from everything above: worth it for an agent handing work back
  // (which you hear from the next room), too much for every comment you post.
  // One group in the picker; the two headings below are only how the file is
  // organised, since a quotation and something written here are read differently
  // when you're editing them.
  //
  // The house's own — a glasshouse in under two seconds. Pentatonic pops
  // climbing to the top of the scale, then the chord waiting up there: growth
  // said the only way music says it, and playful because the notes *stop*
  // instead of ringing on. Nothing here bends a held note back and forth.
  greenhouse: [
    ...tune('C5 E5 G5 C6 . E6 G6 A6', { step: 0.14, peak: 0.2, ring: 0.7 }),
    { from: 2093, at: 1.15, dur: 0.7, peak: 0.16 },
    { from: 2637, at: 1.19, dur: 0.66, peak: 0.1 },
    { from: 1568, at: 1.15, dur: 0.7, peak: 0.12 },
  ],

  // ── Tunes, quoted ────────────────────────────────────────────────────────
  // Openings transcribed rather than evoked — everyone quoted here is a century
  // or two out of copyright, and a phrase you *recognize* is a better "your
  // request is back" than one that merely sounds classical. All are written an
  // octave or so up from where they're printed, to sit where a notification can
  // be heard across a room, and all are the melody line alone: an accompaniment
  // that's right on a piano is a drone at three seconds through a laptop.
  // They're from memory, so read them as arrangements, not as an edition.
  //
  // Prelude in C, BWV 846, bars 1–2 and back: one unbroken chord figure, so it
  // plays evenly and never resolves anywhere — Bach at his most mechanical, which
  // is what makes it work at this length.
  bach: [
    ...tune('C4 E4 G4 C5 E5 G4 C5 E5 C4 D4 A4 D5 F5 A4 D5 F5 C4 E4 G4 C5 E5 - -', {
      type: 'triangle',
      step: 0.115,
      peak: 0.24,
      ring: 0.9,
    }),
  ],
  // Invention No. 1 in C, BWV 772: the subject, then the same shape answered a
  // fifth up, which is the whole trick of the piece in two bars.
  invention: [
    ...tune('C5 D5 E5 F5 D5 E5 C5 - G5 A5 B5 C6 A5 B5 G5 - -', {
      step: 0.12,
      peak: 0.24,
      ring: 0.95,
    }),
  ],
  // Spring, from the Four Seasons: the ritornello, and then the same figure a
  // fifth up as the second violins answer it.
  vivaldi: [
    ...tune('E5 - . E5 E5 G#5 F#5 E5 - . B5 - . B5 B5 D#6 C#6 B5 - -', {
      type: 'triangle',
      step: 0.15,
      peak: 0.24,
      ring: 1.1,
    }),
  ],
  // Piano Sonata No. 16 in C, K. 545 — do-mi-sol, ti-do-re-do. Melody only: its
  // Alberti bass is charming under fingers and a nuisance in a notification.
  mozart: [
    ...tune('C5 - E5 - G5 - B5 C6 D6 C6 - -', {
      type: 'triangle',
      step: 0.2,
      peak: 0.26,
      ring: 1.1,
    }),
  ],
  // Ode to Joy, from the ninth — the plainest, most stepwise tune any of them
  // wrote. It ends on the octave above rather than the printed step down, so it
  // lifts at the finish: this marks a good moment, not the end of a movement.
  beethoven: [
    ...tune('E5 E5 F5 G5 G5 F5 E5 D5 C5 C5 D5 E5 D5 - C6 - -', {
      type: 'triangle',
      step: 0.19,
      peak: 0.24,
      ring: 1.1,
    }),
  ],
  // Für Elise: the turning figure, and the two arpeggios that answer it.
  elise: [
    ...tune('E6 D#6 E6 D#6 E6 B5 D6 C6 A5 - C5 E5 A5 B5 - E5 G#5 B5 C6 - -', {
      step: 0.13,
      peak: 0.24,
      ring: 1,
    }),
  ],
  // The fifth's four notes, both times — the only thing here that arrives as a
  // question rather than an answer.
  fifth: [
    ...tune('G5 G5 G5 D#5 - - . F5 F5 F5 D5 - - -', {
      type: 'triangle',
      step: 0.15,
      peak: 0.26,
      ring: 1,
    }),
  ],
  // The andante of the Surprise symphony: a tune built entirely out of thirds,
  // which is why it sounds like it's smiling.
  surprise: [
    ...tune('C5 C5 E5 E5 G5 G5 E5 - F5 F5 D5 D5 B4 B4 G4 - -', {
      step: 0.19,
      peak: 0.24,
      ring: 1.05,
    }),
  ],
  // The Blue Danube's opening lift, ending up an octave instead of settling.
  danube: [
    // Shorter notes than it had (ring under 1, so each one stops rather than
    // smears), doubled an octave down for weight, over accented downbeats: three
    // ways of saying punch that don't just mean louder.
    ...tune('D5 F#5 A5 - - . A5 A5 . A5 A5 . D6 - -', {
      type: 'triangle',
      step: 0.2,
      peak: 0.24,
      ring: 0.95,
    }),
    ...tune('D4 F#4 A4 - - . A4 A4 . A4 A4 . D5 - -', {
      step: 0.2,
      peak: 0.12,
      ring: 0.95,
    }),
    ...tune('D3 . . . . . D3 . . A3 . . D3 - -', {
      type: 'triangle',
      step: 0.2,
      peak: 0.14,
      ring: 0.7,
    }),
  ],

  // ── Tunes, written here ──────────────────────────────────────────────────
  // Not quotations — the same idioms with our own notes in them, for when a
  // recognizable tune is exactly what you don't want going off every hour.
  //
  // Three beats to the bar in G, over its own oom-pah-pah bass.
  waltz: [
    ...tune('D5 G5 B5 A5 - . C6 B5 A5 G5 - -', {
      type: 'triangle',
      step: 0.2,
      peak: 0.22,
      ring: 1.2,
    }),
    ...tune('G3 . . D4 . . G3 . . D4 . .', { step: 0.2, peak: 0.12, ring: 1 }),
  ],
  // Plucked, high and clockwork-even — a wound music box, so the notes are
  // shorter than their step rather than longer.
  musicbox: [
    ...tune('C6 E6 G6 E6 D6 C6 A5 C6 D6 E6 D6 C6 - -', {
      step: 0.17,
      peak: 0.22,
      ring: 0.9,
    }),
  ],
  // A call, an answer and a chord to stand on: `fanfare` given room to develop.
  overture: [
    ...tune('G5 . G5 G5 C6 - . B5 C6 D6 E6 D6 C6 - - -', {
      type: 'triangle',
      step: 0.18,
      peak: 0.24,
      ring: 1.1,
    }),
    // The same rhythm as a stave, so these two land under the closing C6.
    ...tune('. . . . . . . . . . . . E5 - -', {
      type: 'triangle',
      step: 0.18,
      peak: 0.12,
      ring: 1.1,
    }),
    ...tune('. . . . . . . . . . . . G4 - -', {
      type: 'triangle',
      step: 0.18,
      peak: 0.1,
      ring: 1.1,
    }),
  ],

  // Running sixteenths up and down a D major chord: a concerto's first bar
  // without the concerto.
  baroque: [
    ...tune('D5 F#5 A5 D6 A5 F#5 A5 D6 F#6 D6 A5 D6 A5 F#5 D5 - -', {
      type: 'triangle',
      step: 0.12,
      peak: 0.22,
      ring: 0.95,
    }),
  ],
  // Four hymn chords walking home, as three staves on the same rhythm.
  chorale: [
    ...tune('G5 F5 E5 D5 C5 - -', { type: 'triangle', step: 0.5, peak: 0.2, ring: 1 }),
    ...tune('E5 D5 C5 B4 G4 - -', { type: 'triangle', step: 0.5, peak: 0.12, ring: 1 }),
    ...tune('C4 D4 G3 G3 C4 - -', { step: 0.5, peak: 0.12, ring: 1 }),
  ],
  // Six-eight, so it limps in the way a jig is supposed to.
  gigue: [
    ...tune('G5 - A5 B5 - C6 D6 - C6 B5 - A5 G5 - -', {
      step: 0.14,
      peak: 0.22,
      ring: 1,
    }),
  ],
  // Square, four-square, and up the scale at the end — a court dance.
  gavotte: [
    ...tune('C5 E5 G5 E5 F5 D5 E5 C5 D5 E5 F5 G5 C5 - -', {
      type: 'triangle',
      step: 0.17,
      peak: 0.22,
      ring: 1.05,
    }),
    // A chord held under each bar — root and third, changing on the strong beat,
    // so the tune sits on harmony instead of hanging in the air.
    ...tune('C4 - - - F4 - - - G4 - - - C4 - -', {
      type: 'triangle',
      step: 0.17,
      peak: 0.13,
      ring: 1,
    }),
    ...tune('E4 - - - A4 - - - B4 - - - E4 - -', {
      type: 'triangle',
      step: 0.17,
      peak: 0.1,
      ring: 1,
    }),
  ],
  // A repeated note worried at until it resolves: an organ loft in three
  // seconds.
  toccata: [
    ...tune('D6 C#6 D6 C#6 D6 A5 D6 F6 E6 D6 C#6 D6 - -', {
      type: 'triangle',
      step: 0.14,
      peak: 0.22,
      ring: 0.95,
    }),
  ],
  // A melody over its own plucked arpeggio — several staves, separately clocked,
  // landing in the same absolute time.
  serenade: [
    // The melody climbs the chord a note per bar, runs, and tops out on the high
    // tonic — the climax.
    ...tune('A5 - - - C#6 - - - E6 - - - F#6 E6 F#6 G#6 A6 - - -', {
      type: 'triangle',
      step: 0.14,
      peak: 0.22,
      ring: 1,
    }),
    // …over a plucked figure that's the build: the same arpeggio quiet and low
    // for half of it, then louder and a register up under the run.
    ...tune('A4 C#5 E5 A5 E5 C#5 A4 C#5 E5 A5 E5 C#5', {
      step: 0.14,
      peak: 0.07,
      ring: 0.9,
    }),
    ...tune('A4 C#5 E5 A5 C#6 E6 A5 C#6', { at: 1.68, step: 0.14, peak: 0.12, ring: 0.9 }),
    // …and the tonic chord it lands on, so it ends somewhere rather than stopping.
    ...tune('A5 - - - - -', { at: 2.8, type: 'triangle', step: 0.14, peak: 0.16, ring: 1 }),
    ...tune('C#6 - - - - -', { at: 2.8, type: 'triangle', step: 0.14, peak: 0.12, ring: 1 }),
    ...tune('A6 - - - - -', { at: 2.8, type: 'triangle', step: 0.14, peak: 0.14, ring: 1 }),
  ],
  // The theme comes back twice in three seconds, which is the joke of a rondo.
  rondo: [
    ...tune('C6 B5 C6 G5 . C6 B5 C6 E6 - . C6 G5 E5 C5 - -', {
      type: 'triangle',
      step: 0.15,
      peak: 0.22,
      ring: 1,
    }),
  ],
  // Three chords: away, further, home. Nothing else — the shortest thing that
  // still sounds finished.
  cadence: [
    ...tune('F5 G5 C6 - -', { type: 'triangle', step: 0.6, peak: 0.22, ring: 1 }),
    ...tune('A4 B4 E5 - -', { type: 'triangle', step: 0.6, peak: 0.12, ring: 1 }),
    ...tune('F3 G3 C4 - -', { step: 0.6, peak: 0.12, ring: 1 }),
  ],

};

// The picker's contents, in families — 53 sounds in one flat list is a wall, and
// the family is the first thing you'd choose by ("something bell-ish", "something
// short"). The order within a family is roughly plainest first.
const FAMILIES: { label: string; keys: SoundId[] }[] = [
  { label: 'Tones & bells', keys: ['ping', 'chime', 'bell', 'glass', 'chord', 'sonar', 'doorbell'] },
  {
    label: 'Melodies',
    keys: ['jingle', 'marimba', 'harp', 'fanfare', 'flourish', 'victory', 'question', 'rise'],
  },
  {
    label: 'Playful',
    keys: [
      'bubble',
      'pop',
      'coin',
      'powerup',
      'warp',
      'chirp',
      'boing',
      'trill',
      'flutter',
      'whistle',
    ],
  },
  { label: 'Short & physical', keys: ['tick', 'click', 'knock', 'thunk', 'shaker', 'swoosh', 'shutter'] },
  {
    label: 'Tunes',
    keys: [
      'greenhouse',
      'bach',
      'invention',
      'vivaldi',
      'mozart',
      'beethoven',
      'elise',
      'fifth',
      'surprise',
      'danube',
      'waltz',
      'musicbox',
      'overture',
      'baroque',
      'chorale',
      'gigue',
      'gavotte',
      'toccata',
      'serenade',
      'rondo',
      'cadence',
    ],
  },
];

const LABELS: Record<SoundId, string> = {
  ping: 'Ping',
  chime: 'Chime',
  bell: 'Bell',
  glass: 'Glass',
  chord: 'Chord',
  sonar: 'Sonar',
  doorbell: 'Doorbell',
  jingle: 'Jingle',
  marimba: 'Marimba',
  harp: 'Harp',
  fanfare: 'Fanfare',
  flourish: 'Flourish',
  victory: 'Victory',
  question: 'Question',
  rise: 'Rise',
  bubble: 'Bubble',
  pop: 'Pop',
  coin: 'Coin',
  powerup: 'Power-up',
  warp: 'Warp',
  chirp: 'Chirp',
  boing: 'Boing',
  trill: 'Trill',
  flutter: 'Flutter',
  whistle: 'Whistle',
  tick: 'Tick',
  click: 'Click',
  knock: 'Knock',
  thunk: 'Thunk',
  shaker: 'Shaker',
  swoosh: 'Swoosh',
  shutter: 'Shutter',
  greenhouse: 'Greenhouse',
  bach: 'Bach',
  invention: 'Invention',
  vivaldi: 'Vivaldi',
  mozart: 'Mozart',
  beethoven: 'Beethoven',
  elise: 'Für Elise',
  fifth: 'Fifth',
  surprise: 'Surprise',
  danube: 'Danube',
  waltz: 'Waltz',
  musicbox: 'Music box',
  overture: 'Overture',
  baroque: 'Baroque',
  chorale: 'Chorale',
  gigue: 'Gigue',
  gavotte: 'Gavotte',
  toccata: 'Toccata',
  serenade: 'Serenade',
  rondo: 'Rondo',
  cadence: 'Cadence',
};

// The picker's `<optgroup>`s, and — for anything that doesn't care about the
// grouping (the tests, the demo harness's board) — the same sounds flat.
export const SOUND_GROUPS: { label: string; options: { key: SoundId; label: string }[] }[] =
  FAMILIES.map((f) => ({
    label: f.label,
    options: f.keys.map((key) => ({ key, label: LABELS[key] })),
  }));

export const SOUND_OPTIONS: { key: SoundId; label: string }[] = SOUND_GROUPS.flatMap(
  (g) => g.options,
);

// Everything below this is scaled by MASTER_GAIN, so overall loudness is one
// number rather than fifty-three sets of peaks. ATTACK/SILENT exist because an
// exponential ramp can't touch zero: the envelope runs between near-silence and
// the peak, and the oscillator is stopped once it's back down.
const MASTER_GAIN = 0.35;
const ATTACK = 0.006;
const SILENT = 0.0001;

type SoundSetting =
  | 'soundNewRequest'
  | 'soundNewComment'
  | 'soundReadyForReview'
  | 'soundWidgetScreenshot';
type SoundEnabledSetting =
  | 'soundNewRequestEnabled'
  | 'soundNewCommentEnabled'
  | 'soundReadyForReviewEnabled'
  | 'soundWidgetScreenshotEnabled';

export type SoundActionKey = 'newRequest' | 'newComment' | 'readyForReview' | 'widgetScreenshot';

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
  {
    key: 'widgetScreenshot',
    label: 'Screenshotting a widget',
    hint: "The camera button in a widget's title bar, as the picture goes to your reply.",
    enabledKey: 'soundWidgetScreenshotEnabled',
    soundKey: 'soundWidgetScreenshot',
    fallback: 'shutter',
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
  soundWidgetScreenshot: 'shutter',
  soundWidgetScreenshotEnabled: true,
};

// Settings as stored → the pair each action actually plays with. An unset or
// unknown sound name falls back to that action's default; only an explicit
// `false` counts as off, so settings written before this existed sound.
export function readSoundPrefs(settings: Partial<AppSettings> | undefined): SoundPrefs {
  const prefs = { ...DEFAULT_SOUND_PREFS };
  for (const a of SOUND_ACTIONS) {
    const id = settings?.[a.soundKey];
    if (typeof id === 'string' && (id in RECIPES || isSample(id))) prefs[a.soundKey] = id as SoundId;
    prefs[a.enabledKey] = settings?.[a.enabledKey] !== false;
  }
  return prefs;
}

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noiseSamples: AudioBuffer | null = null;
const decodedSamples: Partial<Record<SampleId, AudioBuffer>> = {};
let samplesLoading: Promise<void> | null = null;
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

// One second of white noise, filled once and shared by every noise voice — they
// each read a short window of it through their own bandpass, so a knock and a
// swoosh cost one buffer between them rather than one apiece.
function noiseBuffer(c: AudioContext): AudioBuffer {
  if (!noiseSamples) {
    noiseSamples = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const data = noiseSamples.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  return noiseSamples;
}

// Decode every recording in SAMPLES, once. Decoding needs a context but not a
// playing one, so this uses an OfflineAudioContext, which opens no audio device
// (the same reason audio() waits for the first sound). An AudioBuffer is not
// tied to the context that decoded it, so the window's real context plays it.
// Resolves either way: a recording that will not decode is a silent sound, not
// an error.
export function loadSamples(): Promise<void> {
  samplesLoading ??= (async () => {
    const Offline = window.OfflineAudioContext;
    if (!Offline) return;
    const decoder = new Offline(1, 1, 44100);
    await Promise.all(
      (Object.keys(SAMPLES) as SampleId[]).map(async (id) => {
        const bytes = await (await fetch(SAMPLES[id].url)).arrayBuffer();
        decodedSamples[id] = await decoder.decodeAudioData(bytes);
      }),
    );
  })().catch(() => {});
  return samplesLoading;
}

// A recording, into the master gain. Played on decode when the first
// request comes before loadSamples has finished, so the returned length is an
// estimate in that one case.
const UNDECODED_MS = 400;
function playSample(c: AudioContext, out: AudioNode, id: SampleId): number {
  const buf = decodedSamples[id];
  if (!buf) {
    void loadSamples().then(() => {
      if (decodedSamples[id]) playSample(c, out, id);
    });
    return UNDECODED_MS;
  }
  const src = c.createBufferSource();
  src.buffer = buf;
  src.connect(out);
  src.start();
  return Math.round(buf.duration * 1000);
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
  if (isSample(id)) return playSample(c, master, id);
  const now = c.currentTime;
  const voices = RECIPES[id] ?? RECIPES.bubble;
  for (const v of voices) {
    const gain = c.createGain();
    const start = now + (v.at ?? 0);
    const end = start + v.dur;
    // The whole envelope, the same for both kinds of source: up over `attack`,
    // then down to silence by `end`.
    gain.gain.setValueAtTime(SILENT, start);
    gain.gain.exponentialRampToValueAtTime(v.peak ?? 0.3, start + (v.attack ?? ATTACK));
    gain.gain.exponentialRampToValueAtTime(SILENT, end);
    // A voice is either a tone or a band of noise; `from`/`to` is the
    // oscillator's pitch in one case and the bandpass's centre in the other.
    let src: AudioScheduledSourceNode;
    if (v.noise) {
      const buf = c.createBufferSource();
      buf.buffer = noiseBuffer(c);
      const band = c.createBiquadFilter();
      band.type = 'bandpass';
      band.Q.value = v.q ?? 1;
      band.frequency.setValueAtTime(v.from, start);
      if (v.to != null && v.to !== v.from) band.frequency.exponentialRampToValueAtTime(v.to, end);
      buf.connect(band).connect(gain).connect(master);
      src = buf;
    } else {
      const osc = c.createOscillator();
      osc.type = v.type ?? 'sine';
      osc.frequency.setValueAtTime(v.from, start);
      if (v.to != null && v.to !== v.from) osc.frequency.exponentialRampToValueAtTime(v.to, end);
      osc.connect(gain).connect(master);
      src = osc;
    }
    src.start(start);
    src.stop(end + 0.02);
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
  void loadSamples();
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
