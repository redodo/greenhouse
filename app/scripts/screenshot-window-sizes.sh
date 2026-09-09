#!/usr/bin/env bash
# The size a secondary window opens at, recorded off the REAL app: Configuration
# is popped out at its built-in default, dragged bigger by its own corner,
# closed, and opened again, where it comes back at the size it was left. A New
# request window opened after it is still at the compose form's own default,
# which is what "a size per kind" means (window-state.ts's WindowKind).
#
# Nothing here is simulated. The resize is a real pointer drag on the window
# frame's bottom-right corner, so it goes through the window manager and reaches
# Electron as the same `resize` event a human's drag does. That is why this
# capture needs a WM (openbox) on the Xvfb display, unlike the rest of
# scripts/screenshot-*.sh, where the app's single window has no frame to grab.
#
# The frames come off the X display with ffmpeg rather than over CDP for the
# same reason screenshot-renderer-crash.sh does it: a screencast is per page
# target, and what is being shown here is several OS windows and their sizes
# relative to the screen.
#
# HOME points at a throwaway dir seeded by scripts/bench-startup-seed.mjs, so
# there is a real inbox behind the popouts and your own ~/.greenhouse is
# untouched.
#
# Usage: scripts/screenshot-window-sizes.sh [output.gif]   (needs `bun run build`)
#   MODE=light   capture in light mode instead of dark
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/window-sizes.gif}"
mkdir -p "$(dirname "$OUT")"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg required to grab the display" >&2; exit 1; }
command -v openbox >/dev/null || { echo "openbox required: the drag needs a window manager" >&2; exit 1; }
command -v xdotool >/dev/null || { echo "xdotool required to drive the pointer" >&2; exit 1; }

harness_setup window-sizes 1440x900
TMPHOME="$(mktemp -d /tmp/gh-window-sizes-home.XXXXXX)"
harness_atexit "rm -rf '$TMPHOME'"
node scripts/bench-startup-seed.mjs "$TMPHOME"
printf '{"mode":"%s"}\n' "${MODE:-dark}" > "$TMPHOME/.greenhouse/settings.json"

harness_xvfb
DISPLAY=":$DISPLAY_NUM" openbox --sm-disable >"/tmp/${HARNESS_NAME}-openbox.log" 2>&1 &
OPENBOX_PID=$!
harness_atexit "kill -9 $OPENBOX_PID 2>/dev/null"
sleep 0.8
HARNESS_ENV="HOME=$TMPHOME" harness_electron .

ffmpeg -y -f x11grab -framerate 12 -video_size "$HARNESS_SCREEN" -i ":$DISPLAY_NUM" \
  "$FRAMEDIR/%05d.png" >"/tmp/${HARNESS_NAME}-ffmpeg.log" 2>&1 &
GRAB_PID=$!
harness_atexit "kill -9 $GRAB_PID 2>/dev/null"

CDP_PORT="$PORT" DISPLAY_NUM="$DISPLAY_NUM" TMPHOME="$TMPHOME" node --input-type=module <<'EOF'
import { run, wait } from './scripts/lib/cdp.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const X = { env: { ...process.env, DISPLAY: `:${process.env.DISPLAY_NUM}` }, encoding: 'utf-8' };
const xdo = (...a) => execFileSync('xdotool', a, X).trim();
const winId = (title) => xdo('search', '--name', title).split('\n').pop();
// Client size, which is what Electron was asked for; the frame openbox draws
// around it is a few pixels more.
const size = (id) => {
  const g = Object.fromEntries(xdo('getwindowgeometry', '--shell', id).split('\n').map((l) => l.split('=')));
  return `${g.WIDTH}x${g.HEIGHT}`;
};
// The frame's bottom-right corner in root coordinates, where openbox's resize
// grip is and the only place a press-and-drag resizes rather than moves.
const corner = (id) => {
  const frame = execFileSync('xwininfo', ['-id', id, '-tree'], X).match(/Parent window id: (0x[0-9a-f]+)/)[1];
  const info = execFileSync('xwininfo', ['-id', frame], X);
  const num = (re) => Number(info.match(re)[1]);
  return {
    x: num(/Absolute upper-left X:\s+(-?\d+)/) + num(/Width:\s+(\d+)/) - 3,
    y: num(/Absolute upper-left Y:\s+(-?\d+)/) + num(/Height:\s+(\d+)/) - 3,
  };
};

// The assertions this capture can make for itself, so a regression fails the
// run rather than quietly producing a gif of the old behaviour.
let failed = 0;
const is = (what, got, want) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${got}${ok ? '' : ` (wanted ${want})`}`);
};

await run(async (page) => {
  await page.wait(6000); // the orchestrator spawn and the seeded inbox

  await page.evalJs('window.api.openConfigWindow()');
  await wait(2200);
  const cfg = winId('^Configuration$');
  is('Configuration opens at its default', size(cfg), '600x520');

  // Drag the corner out. Small steps with a pause between them so the recording
  // catches the window growing rather than one jump.
  const from = corner(cfg);
  xdo('mousemove', String(from.x), String(from.y));
  await wait(700);
  xdo('mousedown', '1');
  for (let i = 1; i <= 12; i++) {
    xdo('mousemove', String(from.x + i * 25), String(from.y + i * 15));
    await wait(55);
  }
  xdo('mouseup', '1');
  await wait(1600);
  const dragged = size(cfg);
  console.log('dragged to', dragged);

  xdo('windowclose', cfg);
  await wait(1400);
  await page.evalJs('window.api.openConfigWindow()');
  await wait(2600);
  is('Configuration reopens at the dragged size', size(winId('^Configuration$')), dragged);

  // The request form (a draft in its own window) keeps a size of its own, so it
  // is still at its default.
  const pid = await page.evalJs(`(async () => (await window.api.listProjects())[0].id)()`);
  const draftId = await page.evalJs(`window.api.createDraft(${JSON.stringify(pid)})`);
  await page.evalJs(`window.api.openTaskWindow(${JSON.stringify(draftId)}, { form: true })`);
  await wait(3000);
  // 690 of form plus the 34px title bar strip spawnWindow adds to a content size.
  is('New request keeps its own default', size(winId('^New request$')), '640x724');

  const file = path.join(process.env.TMPHOME, '.config', 'Greenhouse', 'window-state.json');
  console.log('window-state.json:', fs.readFileSync(file, 'utf-8'));
  if (failed) throw new Error(`${failed} check(s) failed`);
});
EOF

kill -9 "$GRAB_PID" 2>/dev/null || true
sleep 0.5
harness_gif "$FRAMEDIR" "$OUT" 12 1000 none
echo "wrote $OUT ($(ls "$FRAMEDIR"/*.png | wc -l) frames)"
