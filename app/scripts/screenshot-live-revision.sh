#!/usr/bin/env bash
# Headless capture of the Live Revision launcher (design/live-revision-spike.md):
# the button in a request header, the build it waits on, and the running revision
# framed in the modal — the same Xvfb + Electron + CDP way screenshot-terminal.sh
# captures the Terminal action.
#
# What the frame holds is real: this script builds a little project's
# `.greenhouse/live-revision/` bundle with podman and publishes it on a loopback
# port, exactly as Orchestrator#launchLiveRevision does, and hands that URL to the
# harness. No podman on the machine → the frame is skipped and the other states
# are still captured.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a PNG of
# the running state. Always also writes, from the same captured frames:
#   <out>-header.png    the header, Live Revision beside Terminal
#   <out>-building.png  the loader, with podman's own build log under it
#   <out>-starting.png  the same box, continuing with the container's own output
#   <out>-live.png      the revision running in the frame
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
# as a file to open, and a `?port=` on the end of one is just a missing file
harness_start "file://$(pwd)/scripts/harness-live-revision.html?port=${LIVE_PORT}"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed listTasks/getTask round trip
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.live-revision-btn')`, {
    what: 'the request header’s Live Revision button',
  });

  const cast = await page.screencast();
  const tHeader = Date.now();
  await page.wait(700); // idle frames of the default header

  // 1. the build: the long wait, with podman's own output filling it
  await page.clickSel('.live-revision-btn');
  await page.waitFor(`!!document.querySelector('.live-revision-log')`, {
    what: 'the build log in the loader',
  });
  const tBuilding = Date.now();
  await page.wait(1400);

  // 2. the start: the same box continues with what the container says while it
  //    seeds its data, under one separator
  await page.waitFor(
    `document.querySelector('.live-revision-log')?.textContent.includes('container output')`,
    { what: 'the container’s own output in the same box' },
  );
  const tStarting = Date.now();
  await page.wait(1600);

  // 3. …and the revision itself, once the port answers
  const tLive = Date.now();
  await page.waitFor(`!!document.querySelector('.preview-modal-frame')`, {
    what: 'the running revision’s frame',
    timeout: 30000,
  });
  await page.wait(2000);

  // 4. the Codebase tab: the same button on a revision picker, disabled until
  //    that picker names a revision
  await page.pressEscape();
  await page.wait(500);
  const tCodebase = Date.now();
  await page.evalJs(
    `[...document.querySelectorAll('.project-tab, .req-tab, button')].find(b => b.textContent.trim() === 'Codebase')?.click(), null`,
  );
  await page.waitFor(`!!document.querySelector('.codebase-revision-row .live-revision-btn')`, {
    what: 'the Codebase tab’s Live Revision button',
  });
  await page.wait(1200);

  // 5. and the timeouts that reclaim what a launch left behind
  const tSettings = Date.now();
  await page.clickSel('.rail-config');
  await page.waitFor(`!!document.querySelector('.config-nav')`, { what: 'the Configuration modal' });
  await page.evalJs(
    `[...document.querySelectorAll('.config-nav-btn')].find(b => b.textContent.includes('Containers'))?.click(), null`,
  );
  await page.waitFor(
    `[...document.querySelectorAll('.field-label')].some(l => l.textContent.includes('Live Revision image retention'))`,
    { what: 'the Containers section' },
  );
  await page.wait(1400);

  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  // `at`, not a bare instant: these are held states and the screencast only
  // pushes a frame when something recomposites (see cdp.mjs).
  cast.save(`${process.env.OUTBASE}-header.png`, cast.at(tHeader + 500));
  cast.save(`${process.env.OUTBASE}-building.png`, cast.at(tBuilding + 1100));
  cast.save(`${process.env.OUTBASE}-starting.png`, cast.at(tStarting + 1300));
  cast.save(`${process.env.OUTBASE}-live.png`, cast.at(tLive + 1700));
  cast.save(`${process.env.OUTBASE}-codebase.png`, cast.at(tCodebase + 900));
  cast.save(`${process.env.OUTBASE}-settings.png`, cast.at(tSettings + 1100));
  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 1000
  echo "wrote $OUT (+ ${OUTBASE}-header/-building/-starting/-live/-codebase/-settings.png)"
else
  cp "${OUTBASE}-live.png" "$OUT"
  echo "wrote $OUT (+ the other -*.png states)"
fi
