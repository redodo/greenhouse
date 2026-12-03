#!/usr/bin/env bash
# Headless capture of the Shortkeys button and the modal behind it
# (Shortkeys.tsx), driven against the REAL built app rather than a harness page —
# the whole point of the change is where the button sits in the window's own
# title bar strip, and only the shipped strip can show that: where the platform
# draws its window controls is what decides how far in from the right edge the
# button lands. Same Xvfb + Electron + CDP mechanism as
# scripts/screenshot.sh; the click and the Ctrl+/ chord are real
# Input.dispatch*Event calls, so they run the shipped handlers.
#
# Writes:
#   <out>                the modal open, whole window (the full keyboard map).
#   <out:.png=-strip.png>  the title bar's right-hand end at 3x: the button
#                        inside the gap Electron's window controls hold there.
#   <out:.png=.gif>      idle → hold Ctrl+/ → release, one loop.
#   <out:.png=-mac.png>  the same modal with navigator.platform faked to a Mac's,
#                        so the ⌘ spelling of every `Mod` chord (shortkey-list.ts's
#                        chordLabel) is reviewable from a Linux box. Still the
#                        shipped component reading the shipped data — only the
#                        platform it asks about is overridden.
#
# Usage: scripts/screenshot-shortkeys.sh [output.png]   (needs `bun run build`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/shortkeys.png}"
STRIP="${OUT%.*}-strip.png"
GIF="${OUT%.*}.gif"
MACSHOT="${OUT%.*}-mac.png"
mkdir -p "$(dirname "$OUT")"
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup shortkeys 1280x800
harness_start .

CDP_PORT="$PORT" OUT_PATH="$OUT" STRIP_PATH="$STRIP" MAC_PATH="$MACSHOT" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

// The button, in the title bar strip's right-hand band (TitleBar.tsx). Defined
// once: the wait, the two clicks and the strip's clip all name it.
const BTN = '.titlebar-tools button[aria-label="Shortkeys"]';
const SEL = JSON.stringify(BTN);

// The strip's button, once the window has painted and its chunk has arrived.
const ready = (page) =>
  page.waitFor(`!!document.querySelector(${SEL})`, { what: 'the Shortkeys button in the title bar' });

await run(async (page) => {
  await ready(page);

  const open = () => page.evalJs(`!!document.querySelector('.shortkeys-modal')`);
  // Ctrl+/ as a real key event (modifiers bit 2 = Ctrl), so the shipped window
  // keydown/keyup pair drives the peek rather than a poked-at React state.
  const chord = (type) => page.send('Input.dispatchKeyEvent', {
    type, modifiers: 2, key: '/', code: 'Slash', windowsVirtualKeyCode: 191, nativeVirtualKeyCode: 191,
  });

  // 1. The title bar's right-hand end, before anything is open: the button, the
  //    gap the platform's window controls hold to the right of it, and enough
  //    of the strip to its left to show it sitting clear of the title. A clip of
  //    the whole strip would be 1100px of mostly empty chrome, so this starts a
  //    fixed distance left of the button and runs to the window's right edge.
  const strip = JSON.parse(await page.evalJs(`(() => {
    const r = document.querySelector(${SEL}).getBoundingClientRect();
    const bar = document.querySelector('.titlebar').getBoundingClientRect();
    const x = Math.max(0, r.left - 240);
    return JSON.stringify({ x, y: 0, width: innerWidth - x, height: Math.ceil(bar.height) + 6 });
  })()`));
  await page.shot(process.env.STRIP_PATH, { clip: { ...strip, scale: 3 } });

  // 2. Held Ctrl+/ → the modal shows; released → it's gone again. The gif's three
  //    frames are shot in this order, before anything is clicked: a click leaves
  //    a focus ring on the item, which would make the "idle" bookends of the
  //    loop disagree with each other.
  const dir = process.env.FRAMEDIR;
  await page.shot(`${dir}/f0.png`);
  await chord('keyDown');
  await page.wait(300);
  if (!(await open())) throw new Error('holding Ctrl+/ did not show the shortkeys');
  await page.shot(`${dir}/f1.png`);
  await chord('keyUp');
  await page.wait(300);
  if (await open()) throw new Error('releasing Ctrl+/ did not hide the shortkeys');
  await page.shot(`${dir}/f2.png`);
  fs.writeFileSync(`${dir}/list.txt`,
    ["file 'f0.png'", 'duration 0.9', "file 'f1.png'", 'duration 2.2', "file 'f2.png'", 'duration 0.9', "file 'f2.png'"].join('\n') + '\n');

  // 3. Clicked open, it stays — and that's the still worth keeping.
  await page.clickSel(BTN);
  await page.wait(400);
  if (!(await open())) throw new Error('clicking the button did not open the modal');
  await page.shot(process.env.OUT_PATH);
  // The map is meant to fit whole — print the numbers so a row added later shows
  // up as an overflow here rather than as a silently clipped last section.
  console.log('modal fit:', await page.evalJs(`(() => {
    const m = document.querySelector('.shortkeys-modal');
    return \`\${m.scrollHeight} of \${m.clientHeight}px in \${getComputedStyle(m.querySelector('.sk-cols')).columnCount} column(s), window \${innerWidth}x\${innerHeight}\`;
  })()`));
  await page.pressEscape();
  await page.wait(300);
  if (await open()) throw new Error('Escape did not close the modal');

  // 4. The same map as a Mac renders it. shortkey-list.ts reads navigator.platform
  //    once at module load, so the override has to go in before the page is
  //    re-evaluated — hence the reload. Every modified chord has to read ⌘
  //    here: a Ctrl surviving means a handler still rejects ⌘.
  const ua = await page.evalJs('navigator.userAgent');
  await page.send('Emulation.setUserAgentOverride', { userAgent: ua, platform: 'MacIntel' });
  await page.reload();
  // The strip loads the button as a chunk of its own, so the reloaded page has
  // it a moment after the reload resolves. Give the old execution context time
  // to go first: asked immediately, the page still answers as the pre-reload
  // one and says the button is already there.
  await page.wait(500);
  await ready(page);
  await page.clickSel(BTN);
  await page.wait(400);
  if (!(await open())) throw new Error('the button did not reopen the modal after the reload');
  const ctrl = await page.evalJs(`[...document.querySelectorAll('.shortkeys-modal kbd')]
    .map((k) => k.textContent).filter((t) => t.includes('Ctrl')).join(' ')`);
  if (ctrl) throw new Error(`chords still reading Ctrl on a Mac: ${ctrl}`);
  await page.shot(process.env.MAC_PATH);
  console.log('wrote', process.env.OUT_PATH, process.env.STRIP_PATH, 'and', process.env.MAC_PATH);
});
EOF

ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/list.txt" \
  -vf "fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=192[p];[b][p]paletteuse=dither=none" \
  -loop 0 "$GIF"
echo "wrote $OUT, $STRIP, $MACSHOT and $GIF"
