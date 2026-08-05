#!/usr/bin/env bash
# Headless stills of the narration row in Configuration → Sounds, the same
# Xvfb + Electron + CDP way scripts/screenshot-sounds.sh grabs the section it
# sits in. Mounts the real Configuration popout on a stubbed IPC layer
# (scripts/harness-narration.tsx) and clips the window.
#
# Writes four frames, all at 2x — one per state of the chosen voice, since what
# the row says is mostly about which of these it's in:
#   <out>                 installed: the voice named, the sample playable, and the
#                         other voice on disk offered for deletion.
#   <out>-missing.png     nothing downloaded yet: what switching it on will cost.
#   <out>-installing.png  a second voice mid-download, with the megabytes and the bar.
#   <out>-error.png       a download that failed, and the Retry that follows it.
#   <out>-demo.png        the `?demo=1` page scripts/serve-narration-demo.sh
#                         serves — the poster for that live demo, since a still of
#                         a *voice* is only ever an advert for pressing the button.
#
# Usage: scripts/screenshot-narration.sh [output.png]   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/narration.png}"
OUTBASE="${OUT%.*}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-narration 1280x800
harness_bundle scripts/harness-narration.tsx
# No query string on the launch path — Electron reads argv as an app path and a
# `?…` on it fails the launch. The variants are reached by page.navigate below.
harness_start "$(pwd)/scripts/harness-narration.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" HARNESS="$(pwd)/scripts/harness-narration.html" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  const harness = `file://${process.env.HARNESS}`;

  // One state of the voice download per shot: the harness takes it from
  // `?fixture=`, since a machine with the voice installed can't show the other
  // three.
  const shootState = async (fixture, suffix) => {
    if (suffix) await page.navigate(`${harness}?fixture=${fixture}`);
    await page.setViewport({ width: 700, height: 600 });
    await page.setTheme();
    // The harness clicks through to the Sounds tab itself (ConfigWindow opens on
    // Claude login) — wait for the row rather than assuming that landed.
    await page.waitFor(`!!document.querySelector('.narration-row')`, { what: 'the narration row' });
    await page.waitFor(`!!document.querySelector('.narration-state.is-${fixture}')`, {
      what: `the ${fixture} state`,
    });
    // The row is the last thing in a section taller than the popout, so scroll
    // to it — same as opening this section and reading down it.
    await page.evalJs(
      `(() => { const c = document.querySelector('.config-content'); c.scrollTop = c.scrollHeight; })()`,
    );
    await page.wait(250); // fonts
    // The whole popout, not just the pane: the nav column showing Sounds
    // selected is half of where the section actually is.
    const clip = await page.clipOf('.config-window', { pad: 8, scale: 2 });
    await page.shot(`${process.env.OUTBASE}${suffix}.png`, { clip });
    console.log('wrote', `${process.env.OUTBASE}${suffix}.png`);
  };

  await shootState('ready', '');
  await shootState('missing', '-missing');
  await shootState('installing', '-installing');
  await shootState('error', '-error');

  // The live demo's own page, for its poster: the same row plus the buttons that
  // stand in for the three moments.
  await page.navigate(`${harness}?demo=1`);
  await page.setViewport({ width: 960, height: 570 });
  await page.setTheme();
  await page.waitFor(`document.querySelectorAll('.harness-triggers button').length === 3`, {
    what: 'the demo trigger buttons',
  });
  await page.wait(250);
  const clip = await page.clipOf('.harness-row', { pad: 0, scale: 2 });
  await page.shot(`${process.env.OUTBASE}-demo.png`, { clip });
  console.log('wrote', `${process.env.OUTBASE}-demo.png`);
});
EOF
echo "wrote $OUT (+ -missing.png, -installing.png, -error.png, -demo.png)"
