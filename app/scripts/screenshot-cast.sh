#!/usr/bin/env bash
# Headless capture *and* verification of a terminal recording replaying in a
# message (mcp-contract.md §7 "Terminal recordings").
#
# Like scripts/screenshot-media.sh next to it, this runs the REAL built app
# (`bun run build` first) against a throwaway HOME seeded by
# scripts/screenshot-cast-seed.mjs — a real orchestrator DB plus a real
# `asciinema rec` recording in the attachments store. That is deliberate: what is
# worth proving is the path a component harness can't reach — the main process
# handing the `.cast` back over `read-attachment-text` and asciinema-player
# replaying it, WASM VT and all, which needs a real browser. So the script
# doesn't only shoot a picture: it reads the drawn screen back, plays it and
# checks the clock advanced, seeks and checks an earlier frame came up, and drags
# over the text to check it selects — a still of a player that silently failed
# looks identical to one that works.
#
# No podman and no host clone needed: the seeded request is idle and this only
# ever opens its conversation.
#
# Usage: scripts/screenshot-cast.sh [output.png]     (needs `bun run build`, asciinema)
#   writes <output>.png and <output>-playing.gif
#
# CAST_FILE=/path/to/x.cast shoots that recording instead of making one (see
# lib/demo-cast.mjs). The assertions about *what* the screen says then relax to
# "it drew something", since only the fixture session's own output is known here.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/cast.png}"
mkdir -p "$(dirname "$OUT")"
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v asciinema >/dev/null || { echo "asciinema required to record the fixture" >&2; exit 1; }

harness_setup screenshot-cast 1400x1200
CAST_HOME="$(mktemp -d /tmp/gh-cast-home.XXXXXX)"
harness_atexit "rm -rf '$CAST_HOME'"
node scripts/screenshot-cast-seed.mjs "$CAST_HOME"

harness_xvfb
HARNESS_ENV="HOME=$CAST_HOME" harness_electron .

CDP_PORT="$PORT" OUT="$OUT" FRAMEDIR="$FRAMEDIR" CAST_FILE="${CAST_FILE:-}" node --input-type=module <<'EOF'
import { run, wait } from './scripts/lib/cdp.mjs';

// What the player is showing, read off asciinema-player's own DOM: the rows it
// drew, the clock in its control bar, and how wide the screen came out against
// the box it was fitted to.
const ROWS = '.ap-term .ap-line';
const PROBE = `(() => {
  const p = document.querySelector('.md-cast');
  const lines = [...p.querySelectorAll('${ROWS}')].map((l) => l.textContent.trimEnd());
  return JSON.stringify({
    time: p.querySelector('.ap-time-elapsed')?.textContent,
    drawn: Math.round(p.querySelector('.ap-term').getBoundingClientRect().width),
    box: Math.round(p.querySelector('.md-cast-box').getBoundingClientRect().width),
    rows: lines.length,
    filled: lines.filter((l) => l.trim()).length,
    text: lines.join('\\n'),
  });
})()`;

await run(async (page) => {
  await page.setViewport({ width: 1280, height: 1100 });
  await page.waitFor("document.querySelector('.task-item') !== null", {
    what: 'the seeded request row',
  });
  // The player loads and paints on its own schedule (its VT is WASM, compiled
  // when the first bytes arrive), so every read below waits for the screen to
  // say what it is being read for.
  const OWN_FIXTURE = !process.env.CAST_FILE;
  const DRAWN = `[...document.querySelectorAll('${ROWS}')].map((l) => l.textContent).join('\\n')`;
  const DREW_THE_END = OWN_FIXTURE
    ? `/Test Files\\s+1 passed/.test(${DRAWN})`
    : `${DRAWN}.trim().length > 120`;
  await page.waitFor(DREW_THE_END, { what: 'the recording to be loaded and drawn' });
  const idle = JSON.parse(await page.evalJs(PROBE));
  console.log('idle frame:', JSON.stringify({ ...idle, text: undefined }, null, 1));
  console.log(idle.text);
  // The idle frame is the END of the recording (the poster), so the message
  // shows what the session achieved before anyone presses play.
  if (OWN_FIXTURE && idle.rows !== 18) {
    throw new Error(`drew ${idle.rows} rows, expected the recorded 18`);
  }
  // The screen fills the conversation column: `fit: 'width'`, so the terminal is
  // the width of its box rather than a fraction of it.
  // A couple of pixels of slack: the player scales its font to the container, so
  // the fitted width lands on the box rather than exactly in it.
  if (idle.drawn > idle.box + 4) throw new Error(`the screen (${idle.drawn}px) overflows its box (${idle.box}px)`);
  if (idle.drawn < idle.box * 0.9) throw new Error(`the screen (${idle.drawn}px) is not fitted to its box (${idle.box}px)`);

  // Replay it, and watch the clock move.
  const cast = await page.screencast({ format: 'png' });
  await page.clickSel('.ap-playback-button');
  await wait(400);
  const playing = JSON.parse(await page.evalJs(PROBE));
  console.log('playing:', playing.time);
  await wait(2600);
  const after = JSON.parse(await page.evalJs(PROBE));
  console.log('after playback:', after.time);
  if (after.time === playing.time) throw new Error('the clock did not advance');

  // Seeking backwards, which is the part a replay has to redo from the start:
  // the player takes a click on its progress bar as a seek to that fraction.
  const FILLED = `[...document.querySelectorAll('${ROWS}')].filter((l) => l.textContent.trim()).length`;
  const seekTo = async (fraction, what) => {
    const bar = JSON.parse(
      await page.evalJs(`JSON.stringify((() => {
        const r = document.querySelector('.ap-progressbar').getBoundingClientRect();
        return { x: Math.round(r.left + r.width * ${fraction}), y: Math.round(r.top + r.height / 2) };
      })())`),
    );
    await page.clickAt(bar.x, bar.y);
    await page.waitFor(what, { what: 'the seek to land' });
  };
  await seekTo(0.04, `${FILLED} < ${idle.filled}`);
  const seeked = JSON.parse(await page.evalJs(PROBE));
  console.log('after seeking back to the start:', seeked.time, `${seeked.filled} rows with text`);
  if (seeked.filled >= idle.filled) throw new Error('seeking back did not replay an earlier frame');
  const frames = await cast.stop();
  cast.resample(process.env.FRAMEDIR, 125);
  console.log(`captured ${frames.length} frames of playback`);

  // Back to the finished screen for the still.
  await seekTo(1, `${FILLED} === ${idle.filled}`);

  // A replay is text, and a reader gets to take it: drag across a row and read
  // the selection back. This is what the DOM-drawn terminal is for, so it is
  // worth holding.
  const at = JSON.parse(
    await page.evalJs(`JSON.stringify((() => {
      const rows = [...document.querySelectorAll('${ROWS}')].filter((r) => r.textContent.trim().length > 20);
      const r = rows[rows.length - 1].getBoundingClientRect();
      return { x: Math.round(r.left + 4), y: Math.round(r.top + r.height / 2), right: Math.round(r.left + 200) };
    })())`),
  );
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  // Stepped, with a beat between moves: a drag synthesized in one jump leaves
  // the selection collapsed.
  for (let x = at.x; x <= at.right; x += 20) {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: at.y, button: 'left', buttons: 1 });
    await wait(40);
  }
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.right, y: at.y, button: 'left', clickCount: 1 });
  await wait(200);
  const selected = await page.evalJs(`getSelection().toString().trim()`);
  console.log('selected from the replay:', JSON.stringify(selected.slice(0, 60)));
  if (selected.length < 10) throw new Error('dragging over the replay selected nothing');
  await page.evalJs(`getSelection().removeAllRanges()`);

  const finished = JSON.parse(await page.evalJs(PROBE));
  console.log('back at the end:', finished.time, `${finished.filled} rows with text`);
  if (finished.filled !== idle.filled) throw new Error('seeking to the end did not restore the finished screen');
  await page.shot(process.env.OUT, {
    clip: await page.clipOf('.convo-timeline', { pad: 0, scale: 2 }),
  });
  console.log(`wrote ${process.env.OUT}`);
});
EOF

harness_gif "$FRAMEDIR" "${OUT%.png}-playing.gif" 8 900 none
echo "wrote ${OUT%.png}-playing.gif"
