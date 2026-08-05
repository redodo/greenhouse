#!/usr/bin/env bash
# Render sounds from src/renderer/src/sounds.ts to audio files, so a review can
# carry the sound itself instead of a description of it (an mp3 plays inline in
# the conversation; a screenshot of a waveform tells nobody anything).
#
# It is the app's own synthesis, not a re-implementation: the same Xvfb +
# Electron + CDP harness as screenshot-sounds.sh loads the real module and hands
# it an OfflineAudioContext (scripts/harness-sound-render.tsx). One page load per
# sound, because the module keeps the first context it builds.
#
# Usage: scripts/render-sounds.sh OUTDIR ID...        (needs `bun install`)
#   scripts/render-sounds.sh /tmp/clips greenhouse1 greenhouse2
#   scripts/render-sounds.sh /tmp/clips $(scripts/render-sounds.sh --ids)
#
# Writes OUTDIR/<id>.mp3 (and .wav when ffmpeg is missing). Refuses to write a
# silent file — a sound that scheduled nothing is a bug, not a quiet clip.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

if [ "${1:-}" = --ids ]; then
  # Every sound id, for rendering the lot. Read out of the module itself so this
  # can't drift from the palette.
  node_modules/.bin/esbuild src/renderer/src/sounds.ts --bundle --format=esm \
    --conditions=production --outfile=/tmp/sound-ids.mjs >/dev/null 2>&1
  node --input-type=module -e "
    globalThis.window = {};
    const { SOUND_OPTIONS } = await import('/tmp/sound-ids.mjs');
    console.log(SOUND_OPTIONS.map((o) => o.key).join(' '));
  "
  exit 0
fi

OUT="${1:?usage: render-sounds.sh OUTDIR ID...}"
shift
[ "$#" -gt 0 ] || { echo "no sound ids given" >&2; exit 1; }
mkdir -p "$OUT"

harness_setup render-sounds 400x300
harness_bundle scripts/harness-sound-render.tsx
harness_start "$(pwd)/scripts/harness-sound-render.html"

CDP_PORT="$PORT" OUT="$OUT" IDS="$*" HARNESS="$(pwd)/scripts/harness-sound-render.html" \
  node --input-type=module <<'EOF'
import fs from 'node:fs';
import path from 'node:path';
import { run } from './scripts/lib/cdp.mjs';

const ids = process.env.IDS.split(/\s+/).filter(Boolean);

await run(async (page) => {
  for (const [i, id] of ids.entries()) {
    // A fresh document per sound: the module caches the OfflineAudioContext it
    // was handed, and startRendering() only works once. The counter is what
    // makes the navigation actually reload the same file.
    await page.navigate(`file://${process.env.HARNESS}?n=${i}`);
    await page.waitFor(`typeof window.__renderSound === 'function'`, {
      what: `the render harness for ${id}`,
    });
    const out = await page.evalJs(`window.__renderSound(${JSON.stringify(id)})`);
    if (!out || out.peak < 0.001) throw new Error(`${id} rendered silence (peak ${out?.peak})`);
    const file = path.join(process.env.OUT, `${id}.wav`);
    fs.writeFileSync(file, Buffer.from(out.wav, 'base64'));
    console.log(`${id}\t${out.ms} ms\tpeak ${out.peak.toFixed(3)}\t${file}`);
  }
});
EOF

# mp3 if it's available: a tenth of the size for something nobody is going to
# master, and it plays in more places. GAIN is one factor applied to every clip
# rather than per-file normalisation: the app's own peaks sit around 0.1 (a
# notification is meant to be quiet under a UI, not loud in a media player), and
# levelling each clip separately would erase exactly the loudness differences
# between two candidates that you're trying to compare.
GAIN="${GAIN:-4}"
if command -v ffmpeg >/dev/null; then
  for id in "$@"; do
    ffmpeg -loglevel error -y -i "$OUT/$id.wav" -filter:a "volume=$GAIN" \
      -codec:a libmp3lame -qscale:a 5 "$OUT/$id.mp3"
    rm -f "$OUT/$id.wav"
  done
  echo "wrote $# mp3(s) to $OUT"
else
  echo "wrote $# wav(s) to $OUT (no ffmpeg, so no mp3)"
fi
