#!/usr/bin/env bash
# Headless capture of the Live Revision launcher (design/live-revision-spike.md):
# the two places a launch is asked for, and the window it opens — the build it
# waits on and the running revision framed in it — the same Xvfb + Electron + CDP
# way screenshot-terminal.sh captures the Terminal action.
#
# What the frame holds is real: this script builds a little project's
# `.greenhouse/live-revision/` bundle with podman and publishes it on a loopback
# port, exactly as Orchestrator#launchLiveRevision does, and hands that URL to the
# harness. No podman on the machine → the frame is skipped and the other states
# are still captured.
#
# The launch is asked for on the app's page (which records what the press asked
# the main process for, and fails unless it asked for a window) and captured on
# the harness's `?window=1` page, which mounts the real window that press opens.
#
# Output ending in .gif is the launch sequence in that window (needs ffmpeg);
# otherwise a PNG of the running state. Always also writes:
#   <out>-header.png    the header, Live Revision beside Terminal
#   <out>-menu.png      the row's right-click menu, which offers the same launch
#   <out>-building.png  the window, with podman's own build log under the phase
#   <out>-starting.png  the same box, continuing with the container's own output
#   <out>-live.png      the revision running in the window
#   <out>-titlebar.png  that window's strip, which holds its Open in browser
#   <out>-codebase.png  the Codebase tab, where it waits for a revision to be picked
#   <out>-settings.png  Configuration → Containers, holding all four timeouts
#
# Usage: scripts/screenshot-live-revision.sh [output.gif|output.png]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/live-revision.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

# --- a real Live Revision to frame ----------------------------------------
LIVE_PORT=30005
LIVE_URL="http://127.0.0.1:${LIVE_PORT}/"
if command -v podman >/dev/null 2>&1; then
  DEMO="$(mktemp -d)"
  harness_atexit "rm -rf '$DEMO'"
  harness_atexit "podman rm -f -t 1 greenhouse-lr-capture >/dev/null 2>&1"
  mkdir -p "$DEMO/.greenhouse/live-revision"
  cat > "$DEMO/index.html" <<'HTML'
<!doctype html><meta charset="utf-8"><title>Acme Platform — cart</title>
<style>
  :root{color-scheme:light}
  body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#14181f;background:#f6f7f9}
  header{display:flex;align-items:center;gap:16px;padding:14px 22px;background:#fff;border-bottom:1px solid #dfe3e8;position:sticky;top:0}
  header h1{font-size:16px;margin:0;flex:1}
  .total{font-weight:650;background:#eef6ef;border:1px solid #cfe3d2;border-radius:999px;padding:5px 14px}
  main{padding:22px;max-width:720px}
  li{display:flex;justify-content:space-between;padding:12px 14px;background:#fff;border:1px solid #e3e6ea;border-radius:8px;margin:0 0 8px;list-style:none}
  ul{padding:0;margin:0}
  .muted{color:#5b6472;font-size:13px}
</style>
<header><h1>Acme Platform</h1><span class="total">Total &euro;148.50</span></header>
<main>
  <p class="muted">Cart, at the revision under review &mdash; the running total stays in the header while the list scrolls.</p>
  <ul>
    <li><span>Rolling bench, oak</span><span>&euro;89.00</span></li>
    <li><span>Potting mix, 40L</span><span>&euro;24.50</span></li>
    <li><span>Seed trays &times;6</span><span>&euro;18.00</span></li>
    <li><span>Copper labels &times;20</span><span>&euro;17.00</span></li>
  </ul>
</main>
HTML
  cat > "$DEMO/.greenhouse/live-revision/Containerfile" <<'CF'
FROM docker.io/library/python:3.12-alpine
COPY . /src
ENV LIVE_REVISION_PORT=30000
CMD ["sh", "/src/.greenhouse/live-revision/start.sh"]
CF
  cat > "$DEMO/.greenhouse/live-revision/start.sh" <<'SH'
cd /src && exec python3 -m http.server "${LIVE_REVISION_PORT:-30000}" --bind 0.0.0.0
SH
  echo "building the Live Revision to frame…"
  podman build -q --format docker -t greenhouse-live-revision:capture \
    -f "$DEMO/.greenhouse/live-revision/Containerfile" "$DEMO" >/dev/null
  podman rm -f -t 1 greenhouse-lr-capture >/dev/null 2>&1 || true
  podman run -d --name greenhouse-lr-capture --device /dev/fuse \
    -e LIVE_REVISION_PORT=30000 -p "127.0.0.1:${LIVE_PORT}:30000" \
    greenhouse-live-revision:capture >/dev/null
  curl -s -o /dev/null --retry 40 --retry-all-errors --retry-connrefused --retry-delay 0 "$LIVE_URL" \
    && echo "serving on $LIVE_URL"
else
  echo "no podman — capturing without the framed revision" >&2
fi

harness_setup screenshot-live-revision 1280x800
harness_bundle scripts/harness-live-revision.tsx
# a file:// URL, not a bare path — Electron's default app reads a path argument
# as a file to open, and a `?port=` on the end of one is just a missing file.
# Held in a variable because the capture navigates back to it with `&window=1`
# for the window half.
HARNESS_URL="file://$(pwd)/scripts/harness-live-revision.html?port=${LIVE_PORT}"
# …in a window created the way the app creates one, because the window half's
# subject includes the title bar strip: in Electron's default frame the page is
# told no window-controls geometry and the strip's left band falls back to its
# 78px macOS inset (harness_start_titlebar, lib/harness-window.js).
harness_start_titlebar "$HARNESS_URL"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" HARNESS_URL="$HARNESS_URL" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const out = process.env.OUTBASE;

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed listTasks/getTask round trip
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.live-revision-btn')`, {
    what: 'the request header’s Live Revision button',
  });

  // 1. the button, where a request's own header carries it
  await page.shot(`${out}-header.png`);

  // 2. …and the same launch off the row itself, without opening the request:
  //    the first item of its right-click menu, on a request the project can run.
  const row = JSON.parse(
    await page.evalJs(`(() => {
      const r = document.querySelector('.task-list .ti-title').getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    })()`),
  );
  await page.rightClickAt(row.x, row.y);
  await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: 'the row’s menu' });
  await page.wait(300); // the popover-in animation
  // The launch sits directly under Open in new window (§5.3), the other item
  // that opens a window on this request, and that pair is what this shot is of.
  const lead = JSON.parse(
    await page.evalJs(
      `JSON.stringify([...document.querySelectorAll('.ctx-menu-pop .mm-item')]
         .slice(0, 2).map((i) => i.innerText.trim()))`,
    ),
  );
  if (lead[1] !== 'Open Live Revision') {
    throw new Error(`the row menu does not offer the Live Revision under Open in new window: ${JSON.stringify(lead)}`);
  }
  await page.shot(`${out}-menu.png`, { clip: { x: 0, y: 0, width: 720, height: 320, scale: 2 } });
  await page.pressEscape();
  await page.wait(300);

  // 3. pressing it asks the main process for a window, and frames nothing here
  await page.clickSel('.live-revision-btn');
  await page.wait(400);
  const popouts = JSON.parse(await page.evalJs('JSON.stringify(window.popouts || [])'));
  if (popouts.length !== 1 || !popouts[0].includes('a71f0c3d')) {
    throw new Error(`the button did not ask for a window: ${JSON.stringify(popouts)}`);
  }
  const framedHere = await page.evalJs(`document.querySelector('.preview-modal') ? 'yes' : 'no'`);
  if (framedHere === 'yes') throw new Error('the button framed the revision over the request');

  // 4. the Codebase tab: the same button on a revision picker, disabled until
  //    that picker names a revision
  await page.evalJs(
    `[...document.querySelectorAll('.project-tab, .req-tab, button')].find(b => b.textContent.trim() === 'Codebase')?.click(), null`,
  );
  await page.waitFor(`!!document.querySelector('.codebase-revision-row .live-revision-btn')`, {
    what: 'the Codebase tab’s Live Revision button',
  });
  await page.wait(600);
  await page.shot(`${out}-codebase.png`);

  // 5. and the timeouts that reclaim what a launch left behind
  await page.clickSel('.rail-config');
  await page.waitFor(`!!document.querySelector('.config-nav')`, { what: 'the Configuration modal' });
  await page.evalJs(
    `[...document.querySelectorAll('.config-nav-btn')].find(b => b.textContent.includes('Containers'))?.click(), null`,
  );
  await page.waitFor(
    `[...document.querySelectorAll('.field-label')].some(l => l.textContent.includes('Live Revision image retention'))`,
    { what: 'the Containers section' },
  );
  await page.wait(800);
  await page.shot(`${out}-settings.png`);

  // 6. …and the window that press opens, which is where the launch actually
  //    happens: the build, the container's own start, and the revision itself.
  // The launch starts as the window mounts, so everything below is timed off
  // what is on screen rather than off a delay: the loader's three states each
  // run for as long as the real build, start and boot take.
  await page.navigate(`${process.env.HARNESS_URL}&window=1`);
  await page.waitFor(`!!document.querySelector('.live-revision-window')`, {
    what: 'the Live Revision window',
  });
  const cast = await page.screencast();

  await page.waitFor(
    `!!document.querySelector('.live-revision-log') &&
     document.querySelector('.live-revision-phase')?.textContent.includes('Building the image')`,
    { what: 'the build log under the building phase' },
  );
  await page.wait(800); // let a few steps of it land
  await page.shot(`${out}-building.png`);

  await page.waitFor(
    `document.querySelector('.live-revision-log')?.textContent.includes('container output')`,
    { what: 'the container’s own output in the same box' },
  );
  await page.wait(900); // let a few lines of it land
  await page.shot(`${out}-starting.png`);

  await page.waitFor(`!!document.querySelector('.preview-modal-frame')`, {
    what: 'the running revision’s frame',
    timeout: 30000,
  });
  await page.wait(2000); // …and let the framed revision paint
  await page.shot(`${out}-live.png`);

  // 7. The window is all frame: what it is showing is the title, and the one
  //    thing the header bar above the frame used to add is now a button in the
  //    strip (titlebar-action.ts).
  if (await page.evalJs(`document.querySelector('.preview-modal-head') ? 'yes' : 'no'`) === 'yes') {
    throw new Error('the window still draws a header bar above the frame');
  }
  await page.waitFor(`!!document.querySelector('.titlebar-action button')`, {
    what: 'the strip’s Open in browser button',
  });
  // The band begins where the platform's own window controls end: 0 on Windows
  // and Linux, the traffic lights' width on macOS (design/window-chrome.md). The
  // window above reports that geometry, so this is the placement the app gets.
  const band = JSON.parse(
    await page.evalJs(`(() => {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;left:env(titlebar-area-x, 78px)';
      document.body.appendChild(probe);
      const areaX = probe.getBoundingClientRect().x;
      probe.remove();
      const x = document.querySelector('.titlebar-action').getBoundingClientRect().x;
      return JSON.stringify({ areaX, x });
    })()`),
  );
  if (band.x !== band.areaX) {
    throw new Error(`the action band starts at ${band.x}, not at the window controls' edge (${band.areaX})`);
  }
  await page.shot(`${out}-titlebar.png`, { clip: await page.clipOf('.titlebar', { scale: 2 }) });

  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 1000
  echo "wrote $OUT (+ ${OUTBASE}-header/-menu/-building/-starting/-live/-titlebar/-codebase/-settings.png)"
else
  cp "${OUTBASE}-live.png" "$OUT"
  echo "wrote $OUT (+ the other -*.png states)"
fi
