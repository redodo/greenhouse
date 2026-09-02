#!/usr/bin/env bash
# Headless capture of the sidebar list's scroll shadows (scroll-shadow.ts +
# styles.css's `.task-list, .tree` rule), the same Xvfb + Electron + CDP way
# scripts/screenshot-request-list.sh captures the list itself: bundle
# harness-request-list.tsx (the REAL App on a stubbed IPC layer) and photograph
# the list's top-left corner — where the scrollbar sits, and where the old
# pure-CSS version left a permanent gradient stub.
#
# Two pictures, both clipped to the top of the sidebar at 3x, because the whole
# question is a 9px band:
#   <out>-rest.png      list at scrollTop 0 — the top edge must be clean
#   <out>-scrolled.png  list scrolled down — the shadow, full width, even
#
# Usage: scripts/screenshot-scroll-shadow.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/scroll-shadow.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"

harness_setup screenshot-scroll-shadow 1280x800
harness_bundle scripts/harness-request-list.tsx

harness_start "$(pwd)/scripts/harness-request-list.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed listTasks/getTask round trip
  // Short window on purpose: the fixture's inbox has to overflow its list for
  // there to be a shadow at either edge at all.
  await page.setViewport({ width: 1180, height: 340 });
  await page.setTheme({ theme: 'gruvbox', mode: 'light' });
  await page.waitFor(`document.querySelectorAll('.task-item').length >= 8`, {
    what: 'the stubbed inbox to render its rows',
  });

  // The list has to actually overflow, or there is no shadow either way.
  await page.waitFor(`(() => { const l = document.querySelector('.task-list');
    return l.scrollHeight > l.clientHeight + 80; })()`, { what: 'the list to overflow' });

  // scroll-shadow.ts writes the two attributes from a requestAnimationFrame, so
  // they trail the layout the waits above read directly: poll for them rather
  // than reading once and failing on a frame that hasn't run yet.
  const shadowed = (edges) =>
    page.waitFor(
      `(() => { const l = document.querySelector('.task-list');
        return l.dataset.shadowTop + '/' + l.dataset.shadowBottom === '${edges}'; })()`,
      { what: `the list's edges to read ${edges}` },
    );

  // Clip the top strip of the list: the band is 9px, so anything taller just
  // shrinks it in the picture.
  const strip = async () => {
    const r = await page.rectOf('.task-list');
    return { x: r.x - 6, y: r.y - 6, width: r.w + 12, height: 78, scale: 3 };
  };

  await shadowed('off/on'); // at rest the top edge is clean and the bottom one is not
  await page.shot(`${process.env.OUTBASE}-rest.png`, { clip: await strip() });

  await page.evalJs(`document.querySelector('.task-list').scrollTop = 90`);
  await page.wait(400); // the scroll listener's frame + the 120ms grow
  await shadowed('on/on'); // scrolled, both edges have content past them
  await page.shot(`${process.env.OUTBASE}-scrolled.png`, { clip: await strip() });

  console.log('wrote', `${process.env.OUTBASE}-{rest,scrolled}.png`);
});
EOF
