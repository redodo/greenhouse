#!/usr/bin/env bash
# Headless capture of the request header's Terminal action (RequestDetail.tsx's
# TerminalButton) and the emulator setting it reads — the same Xvfb + Electron + CDP way
# scripts/screenshot-abandon.sh captures Abandon: esbuild-bundle
# harness-terminal.tsx (the REAL App on a stubbed IPC layer), then drive the
# sequence a human would while Chromium's own screencast streams frames.
#
# The sequence: the header with Terminal sitting left of Abandon → click it (the
# harness reports the `podman exec` the main process was handed) → Configuration →
# Code review, at the Terminal emulator field → the header of an integrated
# request, which has no Terminal button because its container is gone.
#
# Output ending in .gif is that whole sequence (needs ffmpeg); otherwise a PNG of
# the launched state. Always also writes, from the same captured frames:
#   <out>-header.png     the header, Terminal left of Abandon
#   <out>-launched.png   after the click, naming what would be spawned
#   <out>-setting.png    Configuration → Code review → Terminal emulator
#   <out>-integrated.png a merged request: no container, so no Terminal
#
# Usage: scripts/screenshot-terminal.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/terminal.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-terminal 1280x800
harness_bundle scripts/harness-terminal.tsx

harness_start "$(pwd)/scripts/harness-terminal.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed listTasks/getTask round trip
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.terminal-btn')`, {
    what: 'the request header’s Terminal button',
  });

  const cast = await page.screencast();
  const tHeader = Date.now();
  await page.wait(600); // idle frames of the default header

  // 1. launch: the harness reports the podman exec the main process was handed
  const tLaunched = Date.now();
  await page.clickSel('.terminal-btn');
  await page.waitFor(`document.querySelector('#launched')?.classList.contains('shown')`, {
    what: 'the harness reporting what would be spawned',
  });
  console.log('launched:', await page.evalJs(`document.querySelector('#launched').textContent`));
  await page.wait(1200);

  // 2. the setting behind it: Configuration → Code review
  const tSetting = Date.now();
  await page.clickSel('.rail-config');
  await page.waitFor(`!!document.querySelector('.config-nav')`, { what: 'the Configuration modal' });
  await page.evalJs(
    `[...document.querySelectorAll('.config-nav-btn')].find(b => b.textContent.includes('Code review'))?.click(), null`,
  );
  await page.waitFor(
    `[...document.querySelectorAll('.field-label')].some(l => l.textContent.includes('Terminal emulator'))`,
    { what: 'the Terminal emulator field' },
  );
  await page.wait(1400);
  await page.pressEscape();
  await page.wait(500);

  // 3. an integrated request: container gone, so neither action is offered
  const tIntegrated = Date.now();
  await page.evalJs(
    `[...document.querySelectorAll('.task-item')].find(r => r.textContent.includes('co-author'))?.click(), null`,
  );
  await page.waitFor(
    `!document.querySelector('.terminal-btn') && !!document.querySelector('.delete-btn')`,
    { what: 'the merged request’s header, with no Terminal button' },
  );
  await page.wait(1200);

  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  // `at`, not a bare instant: these are all *held* states and the screencast only
  // pushes a frame when something recomposites, so a moment late in a hold can
  // land on the next state's first frame (see cdp.mjs).
  cast.save(`${process.env.OUTBASE}-header.png`, cast.at(tHeader + 400));
  cast.save(`${process.env.OUTBASE}-launched.png`, cast.at(tLaunched + 900));
  cast.save(`${process.env.OUTBASE}-setting.png`, cast.at(tSetting + 1100));
  cast.save(`${process.env.OUTBASE}-integrated.png`, cast.at(tIntegrated + 900));
  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 1000
  echo "wrote $OUT (+ ${OUTBASE}-header/-launched/-setting/-integrated.png)"
else
  cp "${OUTBASE}-launched.png" "$OUT"
  echo "wrote $OUT (+ the other -*.png states)"
fi
