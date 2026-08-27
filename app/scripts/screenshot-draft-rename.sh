#!/usr/bin/env bash
# Headless capture of renaming a DRAFT from its row (App.tsx's row menu →
# Rename over a draft, and DraftDetail.tsx taking the new title into the compose
# form it already had open), driven the same Xvfb + Electron + CDP way as
# scripts/screenshot-row-rename.sh but over its own harness, whose selected row
# is an untitled draft: harness-draft-rename.tsx is the REAL App on a stubbed
# IPC layer whose renameTask really patches the fixture row.
#
# What it checks, beyond photographing the gesture: that the menu offers Rename
# at all on a draft, and that when the edit commits the pane's Title field reads
# the new title rather than the empty one the form was mounted on — the write-
# back the earlier version of this feature avoided by leaving drafts out.
#
# Output ending in .gif is the whole gesture (needs ffmpeg); otherwise a PNG of
# the committed state. Always also written:
#   <out>-menu.png      the draft's row menu, with Rename in it
#   <out>-editing.png   the row's "untitled draft" replaced by the field
#   <out>-renamed.png   the row and the pane's Title field, both renamed
#
# Usage: scripts/screenshot-draft-rename.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/draft-rename.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-draft-rename "${SCREEN:-1100x680}"
harness_bundle scripts/harness-draft-rename.tsx
harness_start "$(pwd)/scripts/harness-draft-rename.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const out = process.env.OUTBASE;
const NEW_TITLE = 'rename a draft from its row';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed listTasks/getTask round trip
  await page.setTheme({ theme: 'charcoal', mode: 'dark' });
  await page.waitFor(`!!document.querySelector('.draft-detail')`, {
    what: 'the compose form the draft opens in the pane',
  });

  // The draft's row: the one the list draws with the untitled-draft placeholder.
  const rowJs = `[...document.querySelectorAll('.task-item')].find((n) =>
    n.querySelector('.ti-title .ti-placeholder'))`;
  const center = JSON.parse(
    await page.evalJs(`(() => {
      const r = ${rowJs}.getBoundingClientRect();
      return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
    })()`),
  );
  // The sidebar and the pane's title row together — the two surfaces that have
  // to agree — rather than the whole window, most of which is the empty form.
  const clip = JSON.parse(
    await page.evalJs(`(() => {
      const grid = document.querySelector('.draft-detail .grid-title').getBoundingClientRect();
      return JSON.stringify({ x: 0, y: 0, width: Math.ceil(grid.right + 16),
        height: Math.ceil(grid.bottom + 16), scale: 2 });
    })()`),
  );
  const titleField = () =>
    page.evalJs(`document.querySelector('.draft-detail .grid-title input').value`);

  const cast = process.env.MODE === 'gif' ? await page.screencast() : null;
  await page.hover(center.x, center.y);
  await page.wait(500);

  // 1. the menu, which on a draft used to have no Rename in it
  await page.rightClickAt(center.x, center.y);
  await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: 'the row menu' });
  await page.wait(900); // long enough to read the menu
  console.log('menu:', (await page.evalJs(`document.querySelector('.ctx-menu-pop').innerText`)).replace(/\n/g, ' | '));
  await page.shot(`${out}-menu.png`, { clip: await page.clipOf('.ctx-menu-pop', { pad: 8, scale: 2 }) });

  // 2. the field, standing where the "untitled draft" placeholder stood
  await page.evalJs(`[...document.querySelectorAll('.ctx-menu-pop .mm-item')]
    .find((b) => b.innerText.startsWith('Rename')).click()`);
  await page.waitFor(`!!document.querySelector('.ti-title-edit')`, { what: 'the rename field' });
  await page.wait(600);
  await page.shot(`${out}-editing.png`, { clip });
  console.log('field placeholder:', await page.evalJs(`document.querySelector('.ti-title-edit').placeholder`));

  // 3. type the name and commit it
  for (const chunk of ['rename a draft ', 'from its row']) {
    await page.insertText(chunk);
    await page.wait(340);
  }
  await page.wait(400);
  await page.press('Enter', 'Enter', 13);
  await page.waitFor(`!document.querySelector('.ti-title-edit')`, { what: 'the field to close' });
  await page.wait(1400); // hold on the row and the form, both renamed
  await page.shot(`${out}-renamed.png`, { clip });

  const rowTitle = await page.evalJs(`[...document.querySelectorAll('.task-item')]
    .map((n) => n.querySelector('.ti-title').textContent)
    .find((t) => t === ${JSON.stringify(NEW_TITLE)}) || '(NOT RENAMED)'`);
  const formTitle = await titleField();
  console.log('row now:', rowTitle);
  console.log('compose form’s Title field now:', JSON.stringify(formTitle),
    formTitle === NEW_TITLE ? '(adopted)' : '(STALE — the form kept its own title)');
  if (formTitle !== NEW_TITLE) throw new Error('the compose form did not take the new title');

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
  cp "${OUTBASE}-renamed.png" "$OUT"
fi
echo "wrote $OUT (+ ${OUTBASE}-{menu,editing,renamed}.png)"
