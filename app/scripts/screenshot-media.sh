#!/usr/bin/env bash
# Headless capture *and* verification of audio/video attachments playing in a
# message (mcp-contract.md §7 "Audio & video").
#
# Unlike the component harnesses next to it, this one runs the REAL built app
# (`bun run build` first) against a throwaway HOME seeded by
# scripts/screenshot-media-seed.mjs — a real orchestrator DB plus real ffmpeg-made
# clips in the attachments store. That's deliberate: what's worth proving here is
# the whole path a harness can't reach — the main process serving
# `attachment://media/<uuid>.<ext>` off disk with a media MIME, the renderer's CSP
# letting a `<video>`/`<audio>` load that scheme, and Chromium actually decoding
# it. So the script doesn't just shoot a picture of some controls: it reads
# `readyState`/`duration`/`videoWidth` off each player, plays them, checks
# `currentTime` advanced, and checks a seek lands — a still of a player that
# silently failed to load looks identical to one that works.
#
# No podman and no host clone needed: the seeded request is idle and this only
# ever opens its conversation.
#
# Usage: scripts/screenshot-media.sh [output.png]     (needs `bun run build`, ffmpeg)
#   writes <output>.png and <output>-playing.gif
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/media.png}"
mkdir -p "$(dirname "$OUT")"
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg required to make the fixture clips" >&2; exit 1; }

harness_setup screenshot-media 1400x1600
MEDIA_HOME="$(mktemp -d /tmp/gh-media-home.XXXXXX)"
harness_atexit "rm -rf '$MEDIA_HOME'"
node scripts/screenshot-media-seed.mjs "$MEDIA_HOME"

# The real app, pointed at the seeded home. Autoplay is left at Chromium's
# default policy on purpose — the capture grants user activation with a real
# click, the way a human does, rather than flagging the gate away.
harness_xvfb
HARNESS_ENV="HOME=$MEDIA_HOME" harness_electron .

CDP_PORT="$PORT" OUT="$OUT" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run, wait } from './scripts/lib/cdp.mjs';

// Everything the player knows about the file it was given. `readyState >= 1` is
// HAVE_METADATA: the container was fetched, parsed and accepted — the assertion
// a screenshot alone can't make.
const PROBE = `JSON.stringify([...document.querySelectorAll('.md-media-player')].map((el) => ({
  tag: el.tagName.toLowerCase(),
  src: el.getAttribute('src'),
  readyState: el.readyState,
  duration: Number(el.duration?.toFixed(2)),
  error: el.error && el.error.message,
  size: el.tagName === 'VIDEO' ? [el.videoWidth, el.videoHeight] : null,
  currentTime: Number(el.currentTime.toFixed(2)),
})))`;

await run(async (page) => {
  // Tall viewport (device-metrics emulation, so the Xvfb screen is the only
  // thing that has to be big enough): the message is ~1000px of players, and a
  // clip below the conversation's fold isn't laid out — `captureBeyondViewport`
  // can't recover it from an inner scroll container, it just comes out black.
  await page.setViewport({ width: 1280, height: 1500 });
  await page.waitFor("document.querySelector('.task-item') !== null", {
    what: 'the seeded request row',
  });
  // The row is already selected (the project fixture restores it), so opening it
  // is only a matter of the conversation having loaded.
  await page.waitFor("document.querySelectorAll('.md-media-player').length === 3", {
    what: 'three players in the message',
  });
  await page.waitFor(
    "[...document.querySelectorAll('.md-media-player')].every((el) => el.readyState >= 1)",
    { what: 'every clip to have loaded its metadata' },
  );
  const loaded = JSON.parse(await page.evalJs(PROBE));
  console.log('loaded:', JSON.stringify(loaded, null, 1));
  for (const m of loaded) {
    if (m.error) throw new Error(`${m.src} failed to load: ${m.error}`);
    if (!(m.duration > 0)) throw new Error(`${m.src} has no duration`);
    if (m.tag === 'video' && !(m.size[0] > 0)) throw new Error(`${m.src} decoded no picture`);
  }

  // A real click first (Chromium gates audible playback on user activation, and
  // that's exactly the gesture a human makes), then play everything and watch the
  // clock move.
  await page.clickSel('.md-media-name');
  const cast = await page.screencast({ format: 'png' });
  await page.evalJs(
    "Promise.all([...document.querySelectorAll('.md-media-player')].map((el) => el.play()))",
  );
  await wait(2500);
  const playing = JSON.parse(await page.evalJs(PROBE));
  console.log('after 2.5s of playback:', JSON.stringify(playing.map((m) => m.currentTime)));
  for (const [i, m] of playing.entries()) {
    if (!(m.currentTime > loaded[i].currentTime)) throw new Error(`${m.src} did not advance`);
  }

  // Seeking, which is what the handler's byte-range support buys (parseRange in
  // main/attachment-store.ts) — without it a WAV has no duration to seek within.
  await page.evalJs(
    "[...document.querySelectorAll('.md-media-player')].forEach((el) => { el.currentTime = el.duration / 2; })",
  );
  await wait(600);
  const seeked = JSON.parse(await page.evalJs(PROBE));
  console.log('after seeking to the middle:', JSON.stringify(seeked.map((m) => m.currentTime)));
  for (const [i, m] of seeked.entries()) {
    if (Math.abs(m.currentTime - loaded[i].duration / 2) > 1) {
      throw new Error(`${m.src} did not seek (at ${m.currentTime} of ${loaded[i].duration})`);
    }
  }
  await wait(900); // a little more motion for the gif's tail
  const frames = await cast.stop();
  cast.resample(process.env.FRAMEDIR, 125);
  console.log(`captured ${frames.length} frames of playback`);

  await page.evalJs("document.querySelectorAll('.md-media-player').forEach((el) => el.pause())");
  await page.shot(process.env.OUT, {
    clip: await page.clipOf('.convo-timeline', { pad: 0, scale: 2 }),
  });
  console.log(`wrote ${process.env.OUT}`);
});
EOF

harness_gif "$FRAMEDIR" "${OUT%.png}-playing.gif" 8 900 none
echo "wrote ${OUT%.png}-playing.gif"
