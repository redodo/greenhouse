#!/usr/bin/env bash
# Headless side-by-side of what a project drag does to the rest of the page's
# hover states (project-drag.ts's .project-dragging on <html>): the REAL app and
# the real orchestrator, five scratch projects and a handful of draft requests,
# with one project genuinely picked up and the pointer parked over a request row
# on the way past.
#
# Both halves come out of one live gesture on one build. The "before" frame is
# taken with the class stripped off <html> mid-drag, which is exactly the state
# the code was in before this change (the old gesture only wrote a cursor and
# user-select, neither of which suppresses a :hover); the "after" frame puts it
# back. A mousemove is re-dispatched after each toggle because Chromium only
# re-runs its hit test on pointer input.
#
# HOME points at a temp dir, so the projects land in a disposable ~/.greenhouse
# and never touch your real one.
#
# Usage: scripts/screenshot-drag-hover.sh [out.png]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/drag-hover.png}"
SCREEN="${SCREEN:-1280x800}"
# The PNG normally lands in a review, which is read in dark mode; MODE=light
# captures the app's other palette instead.
MODE="${MODE:-dark}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"
SHOTS="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg needed to stack the two halves" >&2; exit 1; }

harness_setup drag-hover "$SCREEN"
harness_atexit "rm -rf '$TMPHOME' '$SHOTS'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" SHOTS="$SHOTS" GITDIR="$REPO_ROOT/.git" MODE="$MODE" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';
import { POINTER_ECHO } from './scripts/lib/pointer-echo.mjs';

await run(async (page) => {
  const sleep = (ms) => page.wait(ms);
  const gitDir = process.env.GITDIR;

  await sleep(1200); // React shell + orchestrator handshake
  for (const name of ['Greenhouse', 'Orchard', 'Beacon', 'Almanac']) {
    await page.evalJs(
      `window.api.createProject({ name: ${JSON.stringify(name)}, hostGitDir: ${JSON.stringify(gitDir)} })`,
    );
    await sleep(350);
  }
  await page.waitFor(`!!document.querySelector('.project-item[title="Almanac"]')`, { what: 'the fourth project' });
  await page.evalJs(`window.api.saveSettings({ mode: ${JSON.stringify(process.env.MODE)} })`);
  await page.clickSel('.project-item[title="Beacon"]');
  await sleep(500);

  // Something to hover: drafts are the one kind of request that costs no
  // container, and they render as ordinary rows in the list.
  const titles = [
    'disable hover on other elements while dragging',
    'improve output style',
    'in-built browser mcp',
    'high-tech sound effects',
  ];
  const projectId = await page.evalJs(
    `window.api.listProjects().then((ps) => ps.find((p) => p.name === 'Beacon').id)`,
  );
  for (const title of titles) {
    const id = await page.evalJs(`window.api.createDraft(${JSON.stringify(projectId)})`);
    await page.evalJs(
      `window.api.updateDraft(${JSON.stringify(id)}, { title: ${JSON.stringify(title)} })`,
    );
    await sleep(250);
  }
  await page.waitFor(
    `[...document.querySelectorAll('.task-item')].some((el) => el.textContent.includes('improve output style'))`,
    { what: 'the draft rows' },
  );
  await sleep(600);
  await page.evalJs(POINTER_ECHO); // the ring standing in for the cursor

  const at = (type, x, y, extra = {}) =>
    page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
  const glide = async (from, to, { steps = 16, every = 20 } = {}) => {
    for (let i = 1; i <= steps; i++) {
      await at('mouseMoved', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, {
        buttons: 1,
      });
      await sleep(every);
    }
  };

  // Pick Greenhouse (first slot) up and carry it down, ending with the pointer
  // out over the request list — the reported situation: the item is tethered to
  // the rail on x, but the pointer is free to wander across the page.
  const start = await page.centerOf('.project-item[title="Greenhouse"]');
  const row = await page.centerOfText('.task-list', 'improve output style');
  await at('mouseMoved', start.x, start.y);
  await at('mousePressed', start.x, start.y);
  await sleep(200);
  await glide(start, { x: row.x, y: row.y });
  await sleep(400);

  const held = await page.evalJs(`document.querySelector('.project-item.dragging')?.title`);
  const shot = async (name) => {
    await at('mouseMoved', row.x, row.y, { buttons: 1 }); // re-run Chromium's hit test
    await sleep(250);
    await page.shot(`${process.env.SHOTS}/${name}.png`);
    return page.evalJs(
      `(() => { const el = document.querySelector('.task-item:hover'); return el ? el.textContent.slice(0, 40) : 'nothing'; })()`,
    );
  };

  // Before: the drag as it behaved without this change.
  await page.evalJs(`document.documentElement.classList.remove('project-dragging'), null`);
  const before = await shot('before');
  // After: with it.
  await page.evalJs(`document.documentElement.classList.add('project-dragging'), null`);
  const after = await shot('after');

  await at('mouseReleased', row.x, row.y);
  await sleep(1000);
  console.log(`carried project: ${held}`);
  console.log(`hovered row without the fix: ${before}`);
  console.log(`hovered row with the fix:    ${after}`);
});
EOF

# Two halves cropped to the rail + request list (the pointer never leaves it),
# captioned and stacked side by side.
FONT="$(fc-match -f '%{file}' 'sans:style=Bold' 2>/dev/null || true)"
label() { # in out text
  ffmpeg -y -loglevel error -i "$1" -vf \
    "crop=372:436:0:20,pad=372:472:0:36:0x14161a,drawtext=fontfile='$FONT':text='$3':x=12:y=8:fontsize=19:fontcolor=0xe6e8ea" \
    "$2"
}
# drawtext reads ':' as its own argument separator, so the captions carry none.
label "$SHOTS/before.png" "$SHOTS/before-l.png" 'before - the row under the pointer lights up'
label "$SHOTS/after.png" "$SHOTS/after-l.png" 'after - nothing but the carried project reacts'
ffmpeg -y -loglevel error -i "$SHOTS/before-l.png" -i "$SHOTS/after-l.png" \
  -filter_complex "[0:v][1:v]hstack=inputs=2,pad=iw+16:ih+16:8:8:0x14161a" "$OUT"
echo "wrote $OUT"
