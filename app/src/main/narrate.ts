import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { resolveHomeDir } from './home-dir';

// Spoken narration of the moments an agent hands a turn back — synthesized on
// the host by Piper TTS (https://github.com/rhasspy/piper), a small offline
// neural TTS. This file is the whole host side of it: where the runtime and the
// voice come from, and turning a line of text into a WAV. Which lines get said,
// and when, is the renderer's business (app/src/renderer/src/narration.ts),
// which also plays the WAV — through the same AudioContext the UI sounds use,
// since a renderer is the only part of us with an audio output.
//
// Nothing is bundled. Both halves are downloaded once, on the explicit act of
// switching narration on (or of picking another voice), into <home>/piper
// (~/.greenhouse/piper):
//
//   runtime/piper        the CLI plus its espeak-ng and onnxruntime libraries
//   voices/<id>.onnx     the voice model, and its .onnx.json config
//
// ~90 MB for the first one — a further voice is only its own ~63 MB, since the
// runtime is shared — which is exactly why narration is off by default and why
// the download is never implicit: the settings section states the size, and
// checking the box (or choosing a voice while it's checked) is what asks for it.
// Afterwards it's offline and fast — measured 0.3s of inference for 3s of
// speech, so a line is ready well within the sound that precedes it.

// The voices offered. A curated handful rather than the whole piper-voices
// catalogue: it holds ~100 across ~40 languages, and a hundred entries in a
// <select> is a search problem rather than a choice. All single-speaker (a
// multi-speaker model would need a --speaker id to mean anything) and all
// English, since the lines themselves are English — an accent is what varies.
// `bytes` is the model plus the .onnx.json beside it, as published, so the
// progress bar is exact rather than an estimate. The label carries the quality
// only where it isn't the usual 'medium' — a picker has one line's room, and the
// id below it is the whole truth anyway.
const VOICES: { id: string; label: string; bytes: number }[] = [
  { id: 'en_GB-alba-medium', label: 'Alba (en_GB)', bytes: 63_201_294 + 4_888 },
  { id: 'en_GB-alan-medium', label: 'Alan (en_GB)', bytes: 63_201_294 + 4_888 },
  { id: 'en_GB-jenny_dioco-medium', label: 'Jenny (en_GB)', bytes: 63_201_294 + 4_895 },
  {
    id: 'en_GB-northern_english_male-medium',
    label: 'Northern English male (en_GB)',
    bytes: 63_201_294 + 4_847,
  },
  { id: 'en_GB-cori-high', label: 'Cori (en_GB, high)', bytes: 114_219_352 + 4_963 },
  { id: 'en_US-amy-medium', label: 'Amy (en_US)', bytes: 63_201_294 + 4_882 },
  { id: 'en_US-ryan-medium', label: 'Ryan (en_US)', bytes: 63_201_294 + 4_883 },
  { id: 'en_US-lessac-medium', label: 'Lessac (en_US)', bytes: 63_201_294 + 4_885 },
  { id: 'en_US-hfc_female-medium', label: 'HFC female (en_US)', bytes: 63_201_294 + 5_033 },
];

// What an unset (or no longer offered) `narrationVoice` setting resolves to —
// the voice this shipped with before there was a choice.
const DEFAULT_VOICE = VOICES[0];

// Where a voice's two files live: <family>/<language>/<name>/<quality>/ under a
// HuggingFace resolve URL — immutable content, so both can be cached forever.
// Derived from the id rather than listed per voice, which is how the catalogue
// itself is laid out (voices.json's file paths).
const VOICE_HOST = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/';
function voiceBase(id: string): string {
  const parts = id.split('-'); // en_GB-northern_english_male-medium
  const language = parts[0];
  const quality = parts[parts.length - 1];
  const name = parts.slice(1, -1).join('-');
  return `${VOICE_HOST}${language.split('_')[0]}/${language}/${name}/${quality}/`;
}

function voiceById(id: string | undefined): { id: string; label: string; bytes: number } {
  return VOICES.find((v) => v.id === id) ?? DEFAULT_VOICE;
}

// The last release rhasspy/piper published as a standalone binary (its
// successor, OHF-Voice/piper1-gpl, ships Python wheels instead — a runtime we'd
// have to find an interpreter for). Pinned: it's the artifact this was measured
// against, the voice format hasn't moved, and the download below is a URL we
// hand a human's machine.
const RUNTIME_RELEASE = 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/';
const RUNTIME_BYTES = 26_460_462;

// A title is a request title, not prose: this is generous for one, and the cap
// that keeps a pathological one from becoming a minute of speech.
const MAX_CHARS = 200;
// Speaking rate as a multiplier, which piper takes as its inverse: --length_scale
// is phoneme duration, so 1.3× fast is a length scale of 0.77. Clamped to the
// range either end of which is still speech — measured 3.01s of audio for the
// sample line at 1.0 and 2.52s at 1.3×.
const MIN_SPEED = 0.5;
const MAX_SPEED = 2;
// Synthesis is ~0.3s. A piper that hasn't answered in this long is wedged, not
// slow, and the narration it was for is stale anyway.
const SPEAK_TIMEOUT_MS = 15_000;

// Which prebuilt archive this platform takes. Windows' release is a .zip and
// nothing here unpacks one, so it reports itself unsupported rather than
// half-installing.
function runtimeAsset(platform: string, arch: string): string | null {
  if (platform === 'linux') {
    if (arch === 'x64') return 'piper_linux_x86_64.tar.gz';
    if (arch === 'arm64') return 'piper_linux_aarch64.tar.gz';
    if (arch === 'arm') return 'piper_linux_armv7l.tar.gz';
    return null;
  }
  if (platform === 'darwin') {
    if (arch === 'x64') return 'piper_macos_x64.tar.gz';
    if (arch === 'arm64') return 'piper_macos_aarch64.tar.gz';
    return null;
  }
  return null;
}

const dir = (): string => path.join(resolveHomeDir(), 'piper');
const piperBin = (): string => path.join(dir(), 'runtime', 'piper');
const voiceOnnx = (id: string): string => path.join(dir(), 'voices', `${id}.onnx`);
const voiceJson = (id: string): string => `${voiceOnnx(id)}.json`;

export type NarrationVoice = {
  id: string;
  label: string;
  bytes: number; // the download, for a picker that says what an entry costs
  installed: boolean;
};

export type NarrationStatus = {
  // Every state is about ONE voice — `voiceId`, the one that was asked about:
  // ready: the runtime and that voice are on disk and speak() will answer.
  // missing: nothing (or not all of it) is downloaded yet.
  // installing: `received`/`total` are moving.
  // error: the last install attempt failed; `error` says how. Retryable.
  // unsupported: no prebuilt piper for this platform — a dead end, not a retry.
  state: 'ready' | 'missing' | 'installing' | 'error' | 'unsupported';
  voiceId: string;
  voice: string; // that voice's label
  voices: NarrationVoice[]; // the whole curated list, so a picker can be drawn
  downloadMb: number; // what reaching 'ready' from here still costs
  received: number;
  total: number;
  error?: string;
};

// The one download in flight, if any. Per voice: which one it's for decides
// whose status is 'installing', so choosing a second voice while the first is
// still coming down doesn't make both look busy.
let job: { voiceId: string; total: number; promise: Promise<NarrationStatus> } | null = null;
let received = 0;
let lastError: { voiceId: string; message: string } | null = null;

const exists = (f: string): boolean => {
  try {
    return fs.existsSync(f);
  } catch {
    return false;
  }
};

const runtimeInstalled = (): boolean => exists(piperBin());
const voiceInstalled = (id: string): boolean => exists(voiceOnnx(id)) && exists(voiceJson(id));

// What is still to be fetched before this voice can speak — so the second voice
// asks for its own 63 MB rather than the 90 MB the first one cost.
function pendingBytes(voice: { id: string; bytes: number }): number {
  return (runtimeInstalled() ? 0 : RUNTIME_BYTES) + (voiceInstalled(voice.id) ? 0 : voice.bytes);
}

export function narrationStatus(voiceId?: string): NarrationStatus {
  const voice = voiceById(voiceId);
  const mine = job?.voiceId === voice.id;
  const base = {
    voiceId: voice.id,
    voice: voice.label,
    voices: VOICES.map((v) => ({ ...v, installed: voiceInstalled(v.id) })),
    downloadMb: Math.round(pendingBytes(voice) / 1e6),
    received: mine ? received : 0,
    total: mine ? job!.total : pendingBytes(voice),
  };
  if (mine) return { ...base, state: 'installing' };
  if (runtimeInstalled() && voiceInstalled(voice.id)) return { ...base, state: 'ready' };
  if (!runtimeAsset(process.platform, process.arch)) {
    return { ...base, state: 'unsupported', error: `no prebuilt piper for ${process.platform}-${process.arch}` };
  }
  if (lastError?.voiceId === voice.id) return { ...base, state: 'error', error: lastError.message };
  return { ...base, state: 'missing' };
}

// Both files of a voice, off the disk again — the way a human reclaims the 63 MB
// of one they auditioned and didn't keep. The runtime stays: it's shared, and the
// voices are what the space goes on.
export function removeNarrationVoice(voiceId: string): NarrationStatus {
  const voice = voiceById(voiceId);
  if (job?.voiceId !== voice.id) {
    for (const f of [voiceOnnx(voice.id), voiceJson(voice.id)]) fs.rmSync(f, { force: true });
    if (lastError?.voiceId === voice.id) lastError = null;
  }
  return narrationStatus(voice.id);
}

// Stream a URL to `dest` via a `.part` file, so an interrupted download is never
// mistaken for an installed one. Backpressure is the pipeline's job; the
// generator in the middle is only there to count bytes for the progress bar.
async function download(url: string, dest: string, onBytes: (n: number) => void): Promise<void> {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`${res.status} ${res.statusText || 'failed'}`);
  const part = `${dest}.part`;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await pipeline(
    Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
    async function* (source: AsyncIterable<Buffer>) {
      for await (const chunk of source) {
        onBytes(chunk.length);
        yield chunk;
      }
    },
    fs.createWriteStream(part),
  );
  fs.renameSync(part, dest);
}

function untar(archive: string, into: string): Promise<void> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(into, { recursive: true });
    // The archive holds a single `piper/` directory; strip it so the binary
    // lands at runtime/piper with its libraries beside it (which is how it
    // finds them — it has no LD_LIBRARY_PATH to set).
    const p = spawn('tar', ['-xzf', archive, '-C', into, '--strip-components=1'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += String(d)));
    p.on('error', (e) => reject(new Error(`tar: ${e.message}`)));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exited ${code}: ${err.trim()}`))));
  });
}

// Download whatever `voiceId` still needs — the runtime the first time, that
// voice's two files, and nothing that is already on disk. Idempotent and
// single-flight: a second call for the same voice joins it rather than
// downloading 63 MB twice, and one for a different voice queues behind it rather
// than racing it for the line. `onStatus` is called as bytes arrive (throttled by
// the caller, not here) so the settings section can show progress.
export function installNarration(
  voiceId?: string,
  onStatus?: (s: NarrationStatus) => void,
): Promise<NarrationStatus> {
  const voice = voiceById(voiceId);
  if (job) {
    return job.voiceId === voice.id
      ? job.promise
      : job.promise.then(() => installNarration(voice.id, onStatus));
  }
  if (runtimeInstalled() && voiceInstalled(voice.id)) return Promise.resolve(narrationStatus(voice.id));
  const asset = runtimeAsset(process.platform, process.arch);
  if (!asset) return Promise.resolve(narrationStatus(voice.id));

  received = 0;
  lastError = null;
  const total = pendingBytes(voice);
  const tick = (n: number): void => {
    received += n;
    onStatus?.(narrationStatus(voice.id));
  };
  // Deferred by a microtask so `job` below is already set when the body starts —
  // it's what its own `tick` reports progress against, and what clears it.
  const run = async (): Promise<NarrationStatus> => {
    const root = dir();
    const tmp = path.join(root, `runtime-${process.pid}.tar.gz`);
    try {
      if (!runtimeInstalled()) {
        await download(`${RUNTIME_RELEASE}${asset}`, tmp, tick);
        await untar(tmp, path.join(root, 'runtime'));
        fs.rmSync(tmp, { force: true });
      }
      const base = voiceBase(voice.id);
      if (!exists(voiceJson(voice.id))) {
        await download(`${base}${voice.id}.onnx.json?download=true`, voiceJson(voice.id), tick);
      }
      if (!exists(voiceOnnx(voice.id))) {
        await download(`${base}${voice.id}.onnx?download=true`, voiceOnnx(voice.id), tick);
      }
    } catch (e) {
      lastError = { voiceId: voice.id, message: e instanceof Error ? e.message : String(e) };
      fs.rmSync(tmp, { force: true });
    } finally {
      job = null;
    }
    const s = narrationStatus(voice.id);
    onStatus?.(s);
    return s;
  };
  job = { voiceId: voice.id, total, promise: Promise.resolve().then(run) };
  return job.promise;
}

// A speaking rate as piper's --length_scale. Unset/nonsense is 1× rather than a
// refusal: a setting is not worth failing a narration over.
function lengthScale(speed: number | undefined): number {
  const rate = Number(speed);
  if (!Number.isFinite(rate) || rate <= 0) return 1;
  return Math.round((1 / Math.min(MAX_SPEED, Math.max(MIN_SPEED, rate))) * 1000) / 1000;
}

// text -> a 22.05 kHz mono WAV, or null when we can't say it (that voice isn't
// installed, piper failed, empty text). Never throws: a narration that doesn't
// play is not a failure of whatever happened. `voice` is an id from the curated
// list — anything else (a setting from a newer build, a hand-edited one) falls
// back to the default voice rather than to silence.
export function speak(
  text: string,
  opts: { voice?: string; speed?: number } = {},
): Promise<Uint8Array | null> {
  const voice = voiceById(opts.voice);
  if (narrationStatus(voice.id).state !== 'ready') return Promise.resolve(null);
  // One line, one utterance: piper treats a newline as a sentence break and
  // would emit a second WAV header mid-stream.
  const line = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);
  if (!line) return Promise.resolve(null);
  const args = ['--model', voiceOnnx(voice.id), '--config', voiceJson(voice.id), '--output_file', '-', '--quiet'];
  // Only when it isn't 1×: passing the flag at all overrides whatever pacing the
  // voice's own .onnx.json asked for, and at the default speed we want that.
  const scale = lengthScale(opts.speed);
  if (scale !== 1) args.push('--length_scale', String(scale));
  return new Promise((resolve) => {
    const p = spawn(piperBin(), args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), SPEAK_TIMEOUT_MS);
    const done = (out: Uint8Array | null): void => {
      clearTimeout(timer);
      resolve(out);
    };
    p.stdout.on('data', (d: Buffer) => chunks.push(d));
    p.stderr.on('data', (d) => (err += String(d)));
    p.on('error', (e) => {
      console.error('[narrate] piper failed to start:', e.message);
      done(null);
    });
    p.on('close', (code) => {
      if (code !== 0 || !chunks.length) {
        console.error(`[narrate] piper exited ${code}: ${err.trim()}`);
        done(null);
        return;
      }
      done(new Uint8Array(Buffer.concat(chunks)));
    });
    p.stdin.on('error', () => {}); // piper died first; the close handler reports it
    p.stdin.end(`${line}\n`);
  });
}
