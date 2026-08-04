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
// switching narration on, into <home>/piper (~/.greenhouse/piper):
//
//   runtime/piper        the CLI plus its espeak-ng and onnxruntime libraries
//   voices/<id>.onnx     the voice model, and its .onnx.json config
//
// ~90 MB of it, which is exactly why narration is off by default and why the
// download is never implicit: the settings section states the size, and
// checking the box is what asks for it. Afterwards it's offline and fast —
// measured 0.09s of inference for 2.4s of speech, so a line is ready well
// within the sound that precedes it.

// The voice. One, deliberately: which of the ~100 piper-voices to offer (and
// how to preview them) is a picker, not a default, and this feature works with
// a default. `base` is a HuggingFace resolve URL — immutable content, so both
// files can be cached forever.
const VOICE = {
  id: 'en_GB-alba-medium',
  label: 'Alba (en_GB, medium)',
  base: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_GB/alba/medium/',
  bytes: 63_201_294 + 4_888, // the model, and the .onnx.json beside it
};

// The last release rhasspy/piper published as a standalone binary (its
// successor, OHF-Voice/piper1-gpl, ships Python wheels instead — a runtime we'd
// have to find an interpreter for). Pinned: it's the artifact this was measured
// against, the voice format hasn't moved, and the download below is a URL we
// hand a human's machine.
const RUNTIME_RELEASE = 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/';
const RUNTIME_BYTES = 26_460_462;

// Only for drawing a progress bar — the two `bytes` above as published, and both
// URLs are immutable, so it's exact rather than an estimate.
const TOTAL_BYTES = RUNTIME_BYTES + VOICE.bytes;

// A title is a request title, not prose: this is generous for one, and the cap
// that keeps a pathological one from becoming a minute of speech.
const MAX_CHARS = 200;
// Synthesis is ~0.1s. A piper that hasn't answered in this long is wedged, not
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
const voiceOnnx = (): string => path.join(dir(), 'voices', `${VOICE.id}.onnx`);
const voiceJson = (): string => `${voiceOnnx()}.json`;

export type NarrationStatus = {
  // ready: everything is on disk and speak() will answer.
  // missing: nothing (or not all of it) is downloaded yet.
  // installing: `received`/`total` are moving.
  // error: the last install attempt failed; `error` says how. Retryable.
  // unsupported: no prebuilt piper for this platform — a dead end, not a retry.
  state: 'ready' | 'missing' | 'installing' | 'error' | 'unsupported';
  voice: string;
  downloadMb: number;
  received: number;
  total: number;
  error?: string;
};

let installing: Promise<NarrationStatus> | null = null;
let received = 0;
let lastError: string | null = null;

function installed(): boolean {
  try {
    return [piperBin(), voiceOnnx(), voiceJson()].every((f) => fs.existsSync(f));
  } catch {
    return false;
  }
}

export function narrationStatus(): NarrationStatus {
  const base = {
    voice: VOICE.label,
    downloadMb: Math.round(TOTAL_BYTES / 1e6),
    received,
    total: TOTAL_BYTES,
  };
  if (installing) return { ...base, state: 'installing' };
  if (installed()) return { ...base, state: 'ready' };
  if (!runtimeAsset(process.platform, process.arch)) {
    return { ...base, state: 'unsupported', error: `no prebuilt piper for ${process.platform}-${process.arch}` };
  }
  if (lastError) return { ...base, state: 'error', error: lastError };
  return { ...base, state: 'missing' };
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

// Download whatever is missing. Idempotent and single-flight: a second call
// while one is running joins it rather than downloading 90 MB twice. `onStatus`
// is called as bytes arrive (throttled by the caller, not here) so the settings
// section can show progress.
export function installNarration(onStatus?: (s: NarrationStatus) => void): Promise<NarrationStatus> {
  if (installing) return installing;
  if (installed()) return Promise.resolve(narrationStatus());
  const asset = runtimeAsset(process.platform, process.arch);
  if (!asset) return Promise.resolve(narrationStatus());

  received = 0;
  lastError = null;
  const tick = (n: number): void => {
    received += n;
    onStatus?.(narrationStatus());
  };
  installing = (async () => {
    const root = dir();
    const tmp = path.join(root, `runtime-${process.pid}.tar.gz`);
    try {
      if (!fs.existsSync(piperBin())) {
        await download(`${RUNTIME_RELEASE}${asset}`, tmp, tick);
        await untar(tmp, path.join(root, 'runtime'));
        fs.rmSync(tmp, { force: true });
      } else {
        tick(RUNTIME_BYTES); // already here from a half-finished install
      }
      if (!fs.existsSync(voiceJson())) {
        await download(`${VOICE.base}${VOICE.id}.onnx.json?download=true`, voiceJson(), tick);
      }
      if (!fs.existsSync(voiceOnnx())) {
        await download(`${VOICE.base}${VOICE.id}.onnx?download=true`, voiceOnnx(), tick);
      } else {
        tick(VOICE.bytes);
      }
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      fs.rmSync(tmp, { force: true });
    } finally {
      installing = null;
    }
    const s = narrationStatus();
    onStatus?.(s);
    return s;
  })();
  return installing;
}

// text -> a 22.05 kHz mono WAV, or null when we can't say it (not installed,
// piper failed, empty text). Never throws: a narration that doesn't play is not
// a failure of whatever happened.
export function speak(text: string): Promise<Uint8Array | null> {
  if (narrationStatus().state !== 'ready') return Promise.resolve(null);
  // One line, one utterance: piper treats a newline as a sentence break and
  // would emit a second WAV header mid-stream.
  const line = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);
  if (!line) return Promise.resolve(null);
  return new Promise((resolve) => {
    const p = spawn(
      piperBin(),
      ['--model', voiceOnnx(), '--config', voiceJson(), '--output_file', '-', '--quiet'],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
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
