#!/usr/bin/env bash
# Headless capture of the font setting in Configuration → "Fonts and theme", the
# same Xvfb + Electron + CDP way the other section captures work. Mounts the real
# Configuration popout on a stubbed IPC layer (scripts/harness-font-picker.tsx);
# the font list itself is real, read off the capture machine with
# queryLocalFonts(), so what the dropdown shows is what that machine has.
#
#   <out>                 the gif: the monospace dropdown opened, a font picked,
#                         and the specimen beside it re-set in it. The whole
#                         point being that it applies immediately.
#   <out>-mono.png        the monospace list open, each row in its own face
#                         with a specimen of the glyphs a coding font is chosen for.
#   <out>-main.png        the main-font list open: proportional faces, no
#                         fixed-pitch filter.
#   <out>-typed.png       a font-family list typed in by hand, which is what the
#                         field really stores (VS Code's `editor.fontFamily`).
#
# `MODE=png scripts/screenshot-font-picker.sh` skips the gif when ffmpeg isn't
# around; the stills are captured either way.
#
# Usage: scripts/screenshot-font-picker.sh [output.gif]   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

MODE="${MODE:-gif}"
OUT="${1:-$REPO_ROOT/.agent/attachments/font-picker.gif}"
OUTBASE="${OUT%.*}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-font-picker 1100x700
harness_bundle scripts/harness-font-picker.tsx
harness_start "$(pwd)/scripts/harness-font-picker.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// The face the gif picks. It is on the capture machine (a fixed-pitch font a
// developer would actually install), and the point of naming it here rather
// than taking the first row is that the *specimen* has to visibly change.
const PICK = 'JetBrains Mono';

await run(async (page) => {
  // 1x here, 2x on the clips below: the two multiply, and a 2x viewport under a
  // 2x clip asks swiftshader for a surface big enough to take the renderer down.
  await page.setViewport({ width: 1000, height: 640 });
  // The harness clicks through to the Fonts tab itself (ConfigWindow opens on
  // Claude login), so wait for the fields rather than assuming that landed. This
  // waits out the first document too, which setTheme needs to have a
  // documentElement to write onto.
  await page.waitFor(`document.querySelectorAll('.font-field').length === 2`, {
    what: 'both font fields',
  });
  await page.setTheme({ theme: 'blue', mode: 'dark' });
  await page.wait(400); // let the bundled faces finish loading

  // Both fields are plain `.font-field` divs among many sibling divs, so address
  // them by the accessible name of the input inside, which is the label the
  // section shows, and needs no capture-only hook in the component.
  const field = (label) => `.font-field:has(input[aria-label="${label}"])`;
  const monoField = field('Monospace font');
  const mainField = field('Main font');
  // Both fields sit below the fold of a section taller than the popout, so read
  // down to them first: a click at an off-screen coordinate lands nowhere.
  const scrollTo = async (f) => {
    await page.evalJs(
      `document.querySelector('${f}').scrollIntoView({ block: 'center' })`,
    );
    await page.wait(200);
  };
  const openList = async (f) => {
    await scrollTo(f);
    await page.clickSel(`${f} .font-pick`);
    await page.waitFor(`!!document.querySelector('${f} .font-menu .font-row:nth-child(3)')`, {
      what: `the font list under ${f}`,
    });
    await page.wait(350); // the faces in the list itself
  };
  const closeList = async () => {
    await page.pressEscape();
    await page.wait(250);
  };

  // 1. the monospace list: this machine's fixed-pitch faces, each in its own face
  await openList(monoField);
  await page.shot(`${process.env.OUTBASE}-mono.png`, {
    clip: await page.clipOf('.config-window', { pad: 8, scale: 2 }),
  });
  console.log('wrote', `${process.env.OUTBASE}-mono.png`);
  await closeList();

  // 2. the main-font list, which filters nothing out
  await openList(mainField);
  await page.shot(`${process.env.OUTBASE}-main.png`, {
    clip: await page.clipOf('.config-window', { pad: 8, scale: 2 }),
  });
  console.log('wrote', `${process.env.OUTBASE}-main.png`);
  await closeList();

  // 3. a stack typed by hand: the field is free text, list or no list
  const typeInto = async (f, text) => {
    await scrollTo(f);
    await page.clickSel(`${f} input`);
    await page.evalJs(`(() => {
      const el = document.querySelector('${f} input');
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(el, ${JSON.stringify(text)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await page.press('Enter');
    await page.wait(400);
  };
  await typeInto(monoField, "'Cascadia Code', 'CaskaydiaCove Nerd Font', monospace");
  await page.shot(`${process.env.OUTBASE}-typed.png`, {
    clip: await page.clipOfAll(['.config-window', '.harness-specimen'], { pad: 12, scale: 2 }),
  });
  console.log('wrote', `${process.env.OUTBASE}-typed.png`);

  // 4. the gif: back to the default, then open the list and pick a face. The
  //    specimen beside it re-renders on the same frame the setting is saved.
  await typeInto(monoField, '');
  await page.wait(600);

  const cast = await page.screencast();
  await page.wait(700);
  await openList(monoField);
  await page.wait(500);
  const row = await page.centerOfText(`${monoField} .font-menu`, PICK);
  if (!row) throw new Error(`${PICK} is not installed on this machine`);
  await page.click(row, PICK);
  await page.wait(1600);
  await cast.stop();

  const applied = await page.evalJs(`document.querySelector('${monoField} input').value`);
  if (!applied.includes(PICK)) throw new Error(`picking ${PICK} did not reach the field: ${applied}`);
  console.log('field now holds', JSON.stringify(applied));

  const written = cast.resample(process.env.FRAMEDIR, 100); // 10fps, real time
  console.log('captured', cast.frames.length, 'screencast frames ->', written, 'gif frames');
});
EOF

if [ "$MODE" = gif ]; then
  # dither=none: flat dark panels, no gradient for error diffusion to smooth.
  harness_gif "$FRAMEDIR" "$OUT" 10 1000 none
  echo "wrote $OUT (+ ${OUTBASE}-mono.png / -main.png / -typed.png)"
else
  echo "wrote ${OUTBASE}-mono.png / -main.png / -typed.png"
fi
