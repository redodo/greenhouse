#!/usr/bin/env bash
# Headless capture of renaming a request from its row (App.tsx's row menu →
# Rename, its RowRenameInput, `.ti-title-edit` in styles.css), driven the same
# Xvfb + Electron + CDP way as scripts/screenshot-request-list.sh and over the
# same harness: the REAL App on a stubbed IPC layer, whose renameTask really
# moves the fixture, so the last frame is the row actually renamed.
#
# It runs in two phases. The first measures the claim the feature makes — that
# the field lands on the same pixels the label did: the label's text box (a
# Range over the text node, which is the ink rather than the flex item around
# it) against the field's own content box and font, and then a pixel diff of the
# row before and during the edit, with the caret, the select-all highlight and
# the field's underline taken away so the only thing left to differ is the text.
# The second replays the whole gesture for the gif.
#
# Output ending in .gif is that gesture (needs ffmpeg); otherwise a PNG of the
# row mid-edit. Always also written:
#   <out>-label.png         the row as it stands, for the diff
#   <out>-menu.png          the row menu, with Rename in it
#   <out>-editing.png       the label replaced by the field, title selected
#   <out>-editing-bare.png  the same with caret/selection/underline suppressed
#   <out>-renamed.png       the row after the edit committed
#
# Usage: scripts/screenshot-row-rename.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/row-rename.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

# A window narrow enough that the sidebar is most of the gif, so the row text is
# legible at 1:1 instead of scaled down from a 1280px frame.
harness_setup screenshot-row-rename "${SCREEN:-960x600}"
harness_bundle scripts/harness-request-list.tsx
harness_start "$(pwd)/scripts/harness-request-list.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const out = process.env.OUTBASE;
// The row being renamed: an ordinary one, neither selected nor unread.
const NEEDLE = 'fold a thread’s reply box away';
const RENAMED = 'fold a thread’s reply box away when it is answered';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed listTasks/getTask round trip
  await page.setTheme({ theme: 'charcoal', mode: 'dark' });
  await page.waitFor(`document.querySelectorAll('.task-item').length >= 8`, {
    what: 'the stubbed inbox to render its rows',
  });

  const rowJs = `[...document.querySelectorAll('.task-item')].find((n) =>
    n.querySelector('.ti-title')?.textContent.includes(${JSON.stringify(NEEDLE)}))`;
  const center = JSON.parse(
    await page.evalJs(`(() => {
      const r = ${rowJs}.getBoundingClientRect();
      return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
    })()`),
  );
  // Just the row, at 2x: this is a 1px-scale comparison.
  const clip = JSON.parse(
    await page.evalJs(`(() => {
      const r = ${rowJs}.getBoundingClientRect();
      return JSON.stringify({ x: Math.floor(r.x), y: Math.floor(r.y),
        width: Math.ceil(r.width), height: Math.ceil(r.height), scale: 2 });
    })()`),
  );
  const openMenu = async () => {
    await page.rightClickAt(center.x, center.y);
    await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: 'the row menu' });
    await page.wait(300); // the popover's enter animation
  };
  const pickRename = async () => {
    await page.evalJs(`[...document.querySelectorAll('.ctx-menu-pop .mm-item')]
      .find((b) => b.innerText.startsWith('Rename')).click()`);
    await page.waitFor(`!!document.querySelector('.ti-title-edit')`, { what: 'the rename field' });
  };

  // ---- phase 1: does the field stand where the label stood? ---------------

  // Where the label's ink sits, and in what font. A Range over the text node
  // rather than the element's own rect, which is the whole flex item and so
  // says nothing about where the text starts.
  const labelBox = JSON.parse(
    await page.evalJs(`(() => {
      const el = ${rowJs}.querySelector('.ti-title');
      const range = document.createRange();
      range.selectNodeContents(el);
      const r = range.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return JSON.stringify({ textLeft: r.left, textTop: r.top, textHeight: r.height,
        boxLeft: box.left, boxRight: box.right, boxHeight: box.height,
        font: cs.font, weight: cs.fontWeight, lineHeight: cs.lineHeight, color: cs.color });
    })()`),
  );

  // The label as it stands — under the pointer, because the pointer is over the
  // row for the whole of the edit and its hover fill would otherwise be the one
  // thing the diff found.
  await page.hover(center.x, center.y);
  await page.wait(250);
  await page.shot(`${out}-label.png`, { clip });

  await openMenu();
  console.log('menu:', await page.evalJs(`document.querySelector('.ctx-menu-pop').innerText`));
  await page.shot(`${out}-menu.png`, { clip: await page.clipOf('.ctx-menu-pop', { pad: 8, scale: 2 }) });
  await pickRename();
  await page.wait(200);
  await page.shot(`${out}-editing.png`, { clip });

  const fieldBox = JSON.parse(
    await page.evalJs(`(() => {
      const el = document.querySelector('.ti-title-edit');
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const pad = (v) => parseFloat(v) || 0;
      return JSON.stringify({
        textLeft: r.left + pad(cs.borderLeftWidth) + pad(cs.paddingLeft),
        boxLeft: r.left, boxRight: r.right, boxHeight: r.height,
        font: cs.font, weight: cs.fontWeight, lineHeight: cs.lineHeight, color: cs.color,
        selected: el.selectionStart === 0 && el.selectionEnd === el.value.length,
        value: el.value });
    })()`),
  );
  console.log('label:', JSON.stringify(labelBox));
  console.log('field:', JSON.stringify(fieldBox));

  // The same row again, with the three things the field has that a label cannot
  // — the caret, the select-all highlight and its own underline — taken away,
  // so the diff against the label frame is only about where the text is drawn.
  // At the field's own specificity, or the rule in styles.css outranks it.
  await page.evalJs(`(() => {
    const s = document.createElement('style');
    s.id = 'rename-bare';
    s.textContent = '.task-item .ti-title-edit:focus { caret-color: transparent; box-shadow: none }';
    document.head.append(s);
    const el = document.querySelector('.ti-title-edit');
    el.setSelectionRange(el.value.length, el.value.length);
  })()`);
  await page.wait(150);
  await page.shot(`${out}-editing-bare.png`, { clip });
  await page.pressEscape();
  await page.waitFor(`!document.querySelector('.ti-title-edit')`, { what: 'the field to close' });
  await page.evalJs(`document.getElementById('rename-bare').remove()`);

  // ---- phase 2: the gesture, at the speed a human does it -----------------

  const cast = process.env.MODE === 'gif' ? await page.screencast() : null;
  await page.wait(500);
  await openMenu();
  await page.wait(900); // long enough to read the menu
  await pickRename();
  await page.wait(700); // the title, selected, waiting to be typed over
  // Typed in chunks rather than inserted whole, so the gif shows typing.
  for (const chunk of ['fold a thread’s reply box away ', 'when it is ', 'answered']) {
    await page.insertText(chunk);
    await page.wait(320);
  }
  await page.wait(400);
  await page.press('Enter', 'Enter', 13);
  await page.waitFor(`!document.querySelector('.ti-title-edit')`, { what: 'the field to close' });
  await page.wait(1200); // hold on the renamed row
  await page.shot(`${out}-renamed.png`, { clip });
  const title = await page.evalJs(`${rowJs}.querySelector('.ti-title').textContent`);
  console.log('row now:', title, title === RENAMED ? '(renamed)' : '(UNCHANGED)');

  if (cast) {
    await cast.stop();
    const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
    console.log('captured', cast.frames.length, 'frames →', written, 'in', process.env.FRAMEDIR);
  }
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 940
else
  cp "${OUTBASE}-editing.png" "$OUT"
fi
echo "wrote $OUT (+ ${OUTBASE}-{label,menu,editing,editing-bare,renamed}.png)"

python3 - "${OUTBASE}-label.png" "${OUTBASE}-editing-bare.png" <<'EOF'
# What the row's own pixels do when the label becomes a field.
import sys
from PIL import Image, ImageChops

a, b = (Image.open(p).convert('RGB') for p in sys.argv[1:3])
if a.size != b.size:
    print(f'sizes differ: {a.size} vs {b.size}')
    raise SystemExit(1)
diff = ImageChops.difference(a, b)
px = diff.load()
w, h = diff.size
changed = [d for d in (max(px[x, y]) for y in range(h) for x in range(w)) if d]
print(f'pixel diff (label vs field, 2x): {len(changed)} of {w * h} pixels differ, '
      f'worst channel delta {max(changed, default=0)}/255, bbox={diff.getbbox()}')
EOF
