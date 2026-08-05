#!/usr/bin/env bash
# Headless still of Configuration → Sounds (ConfigSettings.tsx's new section),
# the same Xvfb + Electron + CDP way scripts/screenshot-claude-update.sh grabs
# the version widget. Mounts the real Configuration popout on a stubbed IPC layer
# (scripts/harness-sounds.tsx) and clips the section.
#
# Writes three frames, all at 2x:
#   <out>           every action on, at its default sound.
#   <out>-off.png   one action switched off: its picker and play button dim.
#   <out>-demo.png  the `?demo=1` page scripts/serve-sounds-demo.sh serves — the
#                   settings section, the three action triggers and the board of
#                   every sound. The poster for that live demo, since a still of a
#                   *sound* is only ever an advert for pressing the button.
#
# Usage: scripts/screenshot-sounds.sh [output.png]   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/sounds.png}"
OUTBASE="${OUT%.*}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-sounds 1280x800
harness_bundle scripts/harness-sounds.tsx
# No query string on the launch path — Electron reads argv as an app path and a
# `?…` on it fails the launch. The demo variant is reached by page.navigate below.
harness_start "$(pwd)/scripts/harness-sounds.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" HARNESS="$(pwd)/scripts/harness-sounds.html" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 700, height: 600 });
  await page.setTheme();
  // The harness clicks through to the Sounds tab itself (ConfigWindow opens on
  // Claude login) — wait for the rows rather than assuming that landed. Narration
  // shares .sound-row, hence the :not() — it is a fourth row, not a fourth action.
  await page.waitFor(`document.querySelectorAll('.sound-row:not(.narration-row)').length === 3`, {
    what: 'the three sound rows',
  });
  await page.wait(250); // fonts

  const shoot = async (suffix) => {
    // The whole popout, not just the pane: the nav column showing Sounds
    // selected is half of where the section actually is.
    const clip = await page.clipOf('.config-window', { pad: 8, scale: 2 });
    await page.shot(`${process.env.OUTBASE}${suffix}.png`, { clip });
    console.log('wrote', `${process.env.OUTBASE}${suffix}.png`);
  };

  await shoot('');
  // Uncheck the middle row (the agent's submission) to show the off state: the
  // switch remembers its sound, the picker and play button go inert.
  await page.evalJs(
    `document.querySelectorAll('.sound-row:not(.narration-row)')[1].querySelector('input[type=checkbox]').click(), null`,
  );
  await page.waitFor(`document.querySelectorAll('.sound-row select[disabled]').length === 1`, {
    what: 'the picker to go disabled',
  });
  await page.wait(150);
  await shoot('-off');

  // The live demo's own page, for its poster: same settings section plus the
  // buttons that stand in for the three actions.
  await page.navigate(`file://${process.env.HARNESS}?demo=1`);
  await page.setViewport({ width: 1460, height: 620 });
  await page.setTheme();
  await page.waitFor(`document.querySelectorAll('.harness-chips button').length === 52`, {
    what: 'the demo trigger buttons and the board of every sound',
  });
  await page.wait(250);
  const clip = await page.clipOf('.harness-row', { pad: 0, scale: 2 });
  await page.shot(`${process.env.OUTBASE}-demo.png`, { clip });
  console.log('wrote', `${process.env.OUTBASE}-demo.png`);
});
EOF
echo "wrote $OUT (+ -off.png, -demo.png)"
