#!/usr/bin/env bash
# The New request button choosing its own label, recorded off the REAL app
# (Xvfb + Electron + CDP, the same way scripts/screenshot-project-page.sh drives
# it) rather than a harness page, because what is being shown is a measurement
# of a real layout: the head row's width, minus what the project's name wants of
# it, decides whether the button says "New request", "Request" or nothing at all.
#
# A project with a long name is created against this repo's own .git, which is
# the crowded case, where the title and the button are really competing. The
# capture drags the sidebar's resizer wide, then narrow, then wide again, ending
# on the icon-only button with its tooltip up.
#
# HOME points at a temp dir, so the project lands in a disposable ~/.greenhouse
# and never touches your real one.
#
# Usage: scripts/screenshot-new-request-fit.sh [out.gif]
#   (the tooltip still is written beside it as <out>-tooltip.png)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/new-request-fit.gif}"
STILL="${OUT%.gif}-tooltip.png"
SCREEN="${SCREEN:-1280x800}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

harness_setup new-request-fit "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" FRAMEDIR="$FRAMEDIR" STILL="$STILL" GITDIR="$REPO_ROOT/.git" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';
import { POINTER_ECHO } from './scripts/lib/pointer-echo.mjs';

await run(async (page) => {
  const sleep = (ms) => page.wait(ms);
  // `button.new-btn`, not `.new-btn`: the button's hidden measuring copies wear
  // the same class (NewRequestButton.tsx) and come first in the DOM.
  const label = () => page.evalJs(`document.querySelector('button.new-btn')?.textContent ?? ''`);

  // Twice the pixels for a gif that is cropped to a corner of the window and
  // then blown back up: the sidebar head is small, and its 12px label is the
  // whole subject.
  await page.setViewport({ width: 900, height: 460, deviceScaleFactor: 2 });
  await sleep(1200); // React shell + orchestrator handshake
  // Light, which is the mode this is being reviewed in.
  await page.evalJs(`window.api.saveSettings({ mode: 'light' })`);
  await page.evalJs(`document.documentElement.dataset.mode = 'light', null`);
  await page.evalJs(
    `window.api.createProject({ name: 'Acme Clients Portal', hostGitDir: ${JSON.stringify(process.env.GITDIR)} })`,
  );
  await page.waitFor(`!!document.querySelector('button.new-btn:not(:disabled)')`, { what: 'the project' });
  // A couple of DRAFT requests, so the sidebar under the head is a list rather
  // than an empty state (nothing runs, since a draft needs no container).
  await page.evalJs(`(async () => {
    const [p] = await window.api.listProjects();
    for (const title of ['Speed up the diff', 'Remember the sidebar width']) {
      const id = await window.api.createDraft(p.id);
      await window.api.updateDraft(id, { title, request_text: title + '.' });
    }
  })()`);
  await sleep(900);
  await page.evalJs(POINTER_ECHO); // the ring standing in for the cursor

  // The resizer sits on the sidebar's right edge; dragging it is how the human
  // changes the space the head has to divide up. A drag moves the width by
  // exactly how far the pointer went, so the target is stated as the width to
  // end on and turned into a distance here.
  const dragToWidth = async (wanted, steps) => {
    const side = await page.rectOf('.sidebar');
    const grip = await page.rectOf('.resizer');
    const from = { x: grip.x + grip.w / 2, y: 300 };
    await page.drag(from, { x: from.x + (wanted - side.w), y: 300 }, { steps, every: 28 });
  };
  const at = async (what) =>
    console.log(`${what.padEnd(7)}→ sidebar ${JSON.stringify(await page.evalJs(
      `Math.round(document.querySelector('.sidebar').getBoundingClientRect().width)`))}px, label ${JSON.stringify(await label())}`);

  const cast = await page.screencast({ format: 'png' });
  await sleep(600);

  // Wide: the title has room for most of its name and the button spells itself
  // out in full.
  await dragToWidth(420, 14);
  await sleep(1200);
  await at('wide');

  // Narrow, in one slow drag through both steps: "New request" → "Request" →
  // just the icon.
  await dragToWidth(320, 10);
  await sleep(900);
  await at('middle');
  await dragToWidth(250, 8);
  await sleep(1400);
  await at('narrow');

  // On the icon-only button: the tooltip is what names it now.
  const hoverButton = async () => {
    const btn = await page.centerOf('button.new-btn');
    await page.hover(btn.x, btn.y);
    await sleep(1200);
    return page.evalJs(`document.querySelector('.hover-tip')?.textContent ?? null`);
  };
  console.log(`tooltip → ${JSON.stringify(await hoverButton())}`);
  await sleep(600);

  // ...and all the way back out, to show it is reversible rather than a
  // one-way collapse.
  await dragToWidth(420, 16);
  await sleep(1300);
  await at('back');

  await cast.stop();

  // The still is taken after the recording, back on the narrow sidebar and with
  // the pointer ring gone: the gif needs something standing in for the cursor,
  // a still of a tooltip doesn't.
  await dragToWidth(250, 6);
  await sleep(400);
  await page.evalJs(`([...document.body.children].find((el) => el.style.zIndex === '99999')?.remove(), null)`);
  await hoverButton();
  await page.shot(process.env.STILL);

  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps: real gesture speed
  // Chromium screencasts at CSS pixels whatever the viewport override says
  // about the device scale, and the crop below is in those pixels, so this is
  // the line to read when the crop starts cutting off the wrong thing.
  const head = cast.first().buf;
  console.log(`frames are ${head.readUInt32BE(16)}x${head.readUInt32BE(20)}`);
  console.log('captured', cast.frames.length, 'frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

# Cropped to the rail + sidebar corner the whole thing happens in, and left at
# that size: the frames come back at CSS pixels (the frame-size line the capture
# prints), so scaling the gif up would only soften the 12px label that is the
# whole subject.
ffmpeg -y -loglevel error -framerate 8 -i "$FRAMEDIR/%05d.png" \
  -vf "crop=560:300:0:0,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse=dither=none" \
  -loop 0 "$OUT"
echo "wrote $OUT (+ $STILL)"
