#!/usr/bin/env bash
# Headless capture *and* verification of a **visual image read** in the activity
# feed: the agent looked at a picture, and hovering the path shows it.
#
# Like scripts/screenshot-cast.sh next to it, this runs the REAL built app
# (`bun run build` first) against a throwaway HOME, because the leg worth proving
# is the one no component harness reaches: the orchestrator keeping the bytes
# Claude Code streamed in the request's own workspace, the main process serving
# them back out of it over the `attachment://` scheme, and Chromium decoding them
# into the hover card.
#
# The picture the fixture agent "read" is a real capture of the app itself, taken
# by scripts/screenshot.sh in the first half of this script — the case the
# feature is for (an agent screenshots what it built and reads the PNG back), and
# no baked-in fixture bytes.
#
# It doesn't only shoot a still: it reads the loaded image's natural size back off
# the DOM, so a card that silently failed to decode (or that leaked a `file://`
# path instead of an attachment URL) fails the script rather than looking fine.
#
# No podman and no host clone needed: the seeded request is idle and this only
# ever opens its conversation.
#
# Both stills are captured at 1x. A 2x capture of a box this size (`scale: 2`, or
# a 2x deviceScaleFactor) wedges the renderer where the GL is software —
# a container, this repo's own task sandbox included — and Page.captureScreenshot
# then never answers; the sheet is ~1600px wide at 1x, which is already sharper
# than the column a review shows it in.
#
# Usage: scripts/screenshot-activity-image.sh [output.png]   (needs `bun run build`)
#   writes <output>.png            the feed with the picture up
#         <output>-feed.png        the same feed with nothing hovered
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/activity-image.png}"
mkdir -p "$(dirname "$OUT")"
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup screenshot-activity-image 1700x1050
SEED_HOME="$(mktemp -d /tmp/gh-actimg-home.XXXXXX)"
harness_atexit "rm -rf '$SEED_HOME'"

# 1. The request, with no picture in its feed yet…
node scripts/screenshot-activity-image-seed.mjs "$SEED_HOME"
# 2. …screenshot the app showing it, which is the picture the agent then reads…
PICTURE="$SEED_HOME/agent-screenshot.png"
HARNESS_ENV="HOME=$SEED_HOME" scripts/screenshot.sh "$PICTURE" >/dev/null
echo "captured the picture the agent reads: $(du -h "$PICTURE" | cut -f1)"
# 3. …and re-seed with that read in the feed, through the real distiller.
node scripts/screenshot-activity-image-seed.mjs "$SEED_HOME" "$PICTURE"

harness_xvfb
HARNESS_ENV="HOME=$SEED_HOME" harness_electron .

CDP_PORT="$PORT" OUT="$OUT" node --input-type=module <<'EOF'
import { run, wait } from './scripts/lib/cdp.mjs';
import { POINTER_ECHO } from './scripts/lib/pointer-echo.mjs';

// What the hover card is showing, read off the <img> the tip mounted: the URL it
// was given, the size Chromium actually decoded it to (0x0 = it failed), where
// the card ended up, and the glyph it was placed off.
const CARD = `JSON.stringify((() => {
  const img = document.querySelector('.hover-tip-image img');
  if (!img) return null;
  const r = img.getBoundingClientRect();
  const c = document.querySelector('.hover-tip-image').getBoundingClientRect();
  const g = document.querySelector('.activity-feed .act-image-badge').getBoundingClientRect();
  const box = (b) => [b.left, b.right, b.top, b.bottom].map(Math.round);
  return { src: img.currentSrc || img.src, natural: [img.naturalWidth, img.naturalHeight],
           shown: [Math.round(r.width), Math.round(r.height)], complete: img.complete,
           side: (document.querySelector('.hover-tip-image').className.match(/hover-tip-side-(\\w+)/) || [])[1],
           card: box(c), glyph: box(g), window: [innerWidth, innerHeight] };
})())`;

// The rule the tip claims to follow (hover-tip.tsx's `best-side`), worked out
// here from the glyph and the window alone: the side — never the left one —
// where the picture, kept to its aspect ratio and never blown up, comes out
// biggest. Recomputing it is the check: it is what the placement, the CSS caps
// and the picture's own shape have to agree on.
const MARGIN = 12;
const GAP = 8;
function bestSide({ glyph, window: [w, h], natural: [nw, nh] }) {
  const rooms = {
    right: [w - MARGIN - glyph[1] - GAP, h - 2 * MARGIN],
    above: [w - 2 * MARGIN, glyph[2] - MARGIN - GAP],
    below: [w - 2 * MARGIN, h - MARGIN - glyph[3] - GAP],
  };
  const fit = ([rw, rh]) => {
    const s = Math.min((rw - 10) / nw, (rh - 10) / nh, 1); // less the card's mount
    return [nw * s, nh * s];
  };
  const [side, room] = Object.entries(rooms).reduce((best, entry) =>
    fit(entry[1])[0] * fit(entry[1])[1] > fit(best[1])[0] * fit(best[1])[1] ? entry : best,
  );
  return { side, shows: fit(room).map(Math.round) };
}

await run(async (page) => {
  await page.setViewport({ width: 1600, height: 1000 });
  await page.waitFor("document.querySelector('.task-item') !== null", { what: 'the seeded request' });

  // The finished turn's activity card in the conversation, opened into the feed.
  await page.waitFor("document.querySelector('.activity-live .activity-action') !== null", {
    what: "the finished turn's activity row",
  });
  await page.clickSel('.activity-live .activity-action');
  await page.waitFor("document.querySelectorAll('.activity-feed .act').length > 3", {
    what: 'the feed to open',
  });
  await wait(700); // past the open morph

  const steps = JSON.parse(
    await page.evalJs(`JSON.stringify([...document.querySelectorAll('.activity-feed .act')]
      .map((el) => el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 72)))`),
  );
  steps.forEach((s) => console.log('  ·', s));
  const badges = Number(await page.evalJs(`document.querySelectorAll('.activity-feed .act-image').length`));
  console.log(`paths carrying a picture: ${badges}`);
  if (badges !== 1) throw new Error(`expected exactly one path with a picture, found ${badges}`);
  await page.shot(`${process.env.OUT.replace(/\.png$/, '')}-feed.png`, {
    clip: await page.clipOf('.activity-sheet', { pad: 8 }),
  });

  // The pointer ring, so the hovered still says *where* the picture came up rather
  // than leaving it floating: it echoes the real mousemove dispatched below (and
  // is injected after the still above, which is of nothing being hovered).
  await page.evalJs(POINTER_ECHO);

  // Hover the path. Nothing is fetched until now — the <img> doesn't exist yet.
  if (await page.evalJs(`!!document.querySelector('.hover-tip-image')`))
    throw new Error('the picture was up before anything was hovered');
  const at = JSON.parse(
    await page.evalJs(`JSON.stringify((() => {
      const r = document.querySelector('.activity-feed .act-image').getBoundingClientRect();
      return { x: Math.round(r.left + 40), y: Math.round(r.top + r.height / 2) };
    })())`),
  );
  // Arrive the way a pointer does — a couple of moves ending on the path — so the
  // ring lands on it rather than teleporting there.
  for (const step of [0.5, 0.8, 1]) {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(at.x * step), y: at.y });
    await wait(60);
  }
  await page.waitFor(`!!document.querySelector('.hover-tip-image img')`, { what: 'the picture' });
  await page.waitFor(`document.querySelector('.hover-tip-image img').naturalWidth > 0`, {
    what: 'the picture to decode',
  });
  await wait(300); // the tip's own 120ms fade

  const card = JSON.parse(await page.evalJs(CARD));
  console.log('hover card:', JSON.stringify(card));
  if (!card.src.startsWith('attachment://act/')) {
    throw new Error(`the card loaded ${card.src}, not an attachment:// URL`);
  }
  if (card.natural[0] < 100) throw new Error('the picture decoded to nothing');
  check(card);

  // The whole window, not a clip of the card and the sheet: what the picture is
  // sized and placed against is the window and the glyph, so the room it took
  // (and the feed left uncovered beside it) is the thing to see.
  await page.shot(process.env.OUT);
  console.log(`wrote ${process.env.OUT}`);

  // The same hover in a window shaped the other way round — wide and short, so
  // the room beside the glyph beats the room above it — which is the placement
  // rule doing its job rather than a fixed side.
  await page.setViewport({ width: 2000, height: 700 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
  await wait(400); // the sheet re-lays out around the new window
  const now = JSON.parse(
    await page.evalJs(`JSON.stringify((() => {
      const el = document.querySelector('.activity-feed .act-image');
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + 40), y: Math.round(r.top + r.height / 2) };
    })())`),
  );
  await wait(200);
  console.log('hovering again at', JSON.stringify(now));
  for (const step of [0.6, 0.85, 1]) {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(now.x * step), y: now.y });
    await wait(60);
  }
  await page.waitFor(`!!document.querySelector('.hover-tip-image img')`, { what: 'the picture again' });
  await wait(300);
  const beside = JSON.parse(await page.evalJs(CARD));
  console.log('hover card:', JSON.stringify(beside));
  check(beside);
  const out2 = `${process.env.OUT.replace(/\.png$/, '')}-beside.png`;
  await page.shot(out2);
  console.log(`wrote ${out2}`);
});

// Everything the placement promises, checked against the card that is actually
// up: inside the window, never on its left, on the side the rule picks, at the
// size that side has room for, and centred on the glyph unless the window's edge
// got in the way.
function check(card) {
  const [w, h] = card.window;
  const [left, right, top, bottom] = card.card;
  const want = bestSide(card);
  if (left < 0 || top < 0 || right > w || bottom > h) throw new Error('the card overflows the window');
  // Beside the glyph always means to its right; above and below it the card is
  // centred on it, so reaching left of it there is the point, not a fault.
  if (card.side === 'right' && left < card.glyph[1]) throw new Error('the card covers the glyph it belongs to');
  if (card.side !== want.side) throw new Error(`the card went ${card.side}, but ${want.side} has more room`);
  if (card.shown[0] < want.shows[0] - 1)
    throw new Error(`the picture is shown at ${card.shown[0]}px, smaller than the ${want.shows[0]}px it has room for`);
  // Centred on the glyph along the free axis, give or take the nudge that keeps
  // the card off the window's edge.
  const mid = card.side === 'right' ? [(top + bottom) / 2, (card.glyph[2] + card.glyph[3]) / 2, h, bottom - top]
                                    : [(left + right) / 2, (card.glyph[0] + card.glyph[1]) / 2, w, right - left];
  const slack = Math.max(0, Math.abs(mid[0] - mid[1]) - Math.max(0, mid[3] / 2 + MARGIN - Math.min(mid[1], mid[2] - mid[1])));
  if (slack > 2) throw new Error(`the card is ${Math.round(slack)}px off centre of the glyph`);
}
EOF
