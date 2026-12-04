// Renders one of the app's sounds to a WAV, through the REAL sounds.ts rather
// than a re-implementation of it — for scripts/render-sounds.sh, which is how a
// sound gets attached to a review (a screenshot can't carry one, and a live demo
// needs launching).
//
// The trick is the patch below: sounds.ts builds its AudioContext lazily on the
// first sound and then keeps it, so handing it an OfflineAudioContext *before*
// that happens means the voices it schedules are rendered into a buffer instead
// of played. Exactly one render per page load — startRendering can only be
// called once and the module won't let go of its context — so the driver
// reloads the page per sound.
import { loadSamples, playSound, type SoundId } from '../src/renderer/src/sounds';

const RATE = 44100;
const SECONDS = 6; // longer than the longest sound; the tail is trimmed below

const offline = new OfflineAudioContext(1, RATE * SECONDS, RATE);
(window as unknown as { AudioContext: unknown }).AudioContext = function AudioContextStub() {
  return offline;
};

// 16-bit mono PCM, base64 — the CDP channel is JSON, so the bytes ride as a
// string. Everything after the last audible sample is dropped (plus 50ms of
// room), which is what keeps a 2s sound from being a 6s file.
function wav(samples: Float32Array, rate: number): string {
  let end = samples.length;
  while (end > 1 && Math.abs(samples[end - 1]) < 1e-4) end--;
  const n = Math.min(samples.length, end + Math.floor(rate * 0.05));
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const tag = (off: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  tag(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, 'data');
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  let bin = '';
  const u8 = new Uint8Array(buf);
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin);
}

declare global {
  interface Window {
    __renderSound?: (id: string) => Promise<{ wav: string; peak: number; ms: number }>;
  }
}

window.__renderSound = async (id) => {
  // A recorded sound (SAMPLES in sounds.ts) is decoded asynchronously; until it
  // is, playSound schedules nothing and the render would come back silent.
  await loadSamples();
  const ms = playSound(id as SoundId);
  const rendered = await offline.startRendering();
  const samples = rendered.getChannelData(0);
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  // The peak goes back with it so the driver can refuse to write silence — a
  // recipe that scheduled nothing would otherwise produce a perfectly valid,
  // perfectly empty file.
  return { wav: wav(samples, RATE), peak, ms };
};
