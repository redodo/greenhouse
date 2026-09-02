#!/usr/bin/env bash
# Headless capture of the Shortkeys item and the modal behind it
# (Shortkeys.tsx), driven against the REAL built app rather than a harness page —
# the whole point of the change is where the item sits in App.tsx's status bar,
# and only the shipped bar can show that. Same Xvfb + Electron + CDP mechanism as
# scripts/screenshot.sh; the click and the Ctrl+/ chord are real
# Input.dispatch*Event calls, so they run the shipped handlers.
#
# Writes:
#   <out>                the modal open, whole window (the full keyboard map).
#   <out:.png=-bar.png>  the status bar at 3x: the half-height item at the left
#                        end of it, beside the three full-height ones.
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
BAR="${OUT%.*}-bar.png"
GIF="${OUT%.*}.gif"
MACSHOT="${OUT%.*}-mac.png"
mkdir -p "$(dirname "$OUT")"
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup shortkeys 1280x800
harness_start .

CDP_PORT="$PORT" OUT_PATH="$OUT" BAR_PATH="$BAR" MAC_PATH="$MACSHOT" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  for (let i = 0; i < 40 && !(await page.evalJs(`!!document.querySelector('.rail-half')`)); i++) {
    await page.wait(250);
  }

  const open = () => page.evalJs(`!!document.querySelector('.shortkeys-modal')`);
  // Ctrl+/ as a real key event (modifiers bit 2 = Ctrl), so the shipped window
  // keydown/keyup pair drives the peek rather than a poked-at React state.
  const chord = (type) => page.send('Input.dispatchKeyEvent', {
    type, modifiers: 2, key: '/', code: 'Slash', windowsVirtualKeyCode: 191, nativeVirtualKeyCode: 191,
  });

  // 1. The status bar, before anything is open: the half-height item at its left
  //    end, beside the three full-height ones. Framed on the whole card with a
  //    few px of the surfaces it crosses left showing around it.
  // The margin is clamped to the window: the bar sits 6px off the left edge,
  // and a clip starting at a negative x is silently ignored by Chromium, which
  // then hands back the top-left of the page instead of the card.
  const bar = JSON.parse(await page.evalJs(`(() => {
    const r = document.querySelector('.status-bar').getBoundingClientRect();
    const m = 8;
    const x = Math.max(0, r.left - m);
    const y = Math.max(0, r.top - m);
    return JSON.stringify({
      x,
      y,
      width: Math.min(innerWidth, r.right + m) - x,
      height: Math.min(innerHeight, r.bottom + m) - y,
    });
  })()`));
  await page.shot(process.env.BAR_PATH, { clip: { ...bar, scale: 3 } });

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
  await page.clickSel('.rail-half');
  await page.wait(400);
  if (!(await open())) throw new Error('clicking the item did not open the modal');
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
  for (let i = 0; i < 40 && !(await page.evalJs(`!!document.querySelector('.rail-half')`)); i++) {
    await page.wait(250);
  }
  await page.clickSel('.rail-half');
  await page.wait(400);
  if (!(await open())) throw new Error('the item did not reopen the modal after the reload');
  const ctrl = await page.evalJs(`[...document.querySelectorAll('.shortkeys-modal kbd')]
    .map((k) => k.textContent).filter((t) => t.includes('Ctrl')).join(' ')`);
  if (ctrl) throw new Error(`chords still reading Ctrl on a Mac: ${ctrl}`);
  await page.shot(process.env.MAC_PATH);
  console.log('wrote', process.env.OUT_PATH, process.env.BAR_PATH, 'and', process.env.MAC_PATH);
});
EOF

ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/list.txt" \
  -vf "fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=192[p];[b][p]paletteuse=dither=none" \
  -loop 0 "$GIF"
echo "wrote $OUT, $BAR, $MACSHOT and $GIF"
