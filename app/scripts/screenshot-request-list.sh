#!/usr/bin/env bash
# Headless capture of the sidebar request list (App.tsx's grouped list +
# list-row.tsx), the same Xvfb + Electron + CDP way scripts/screenshot-abandon.sh
# captures the abandon flow: esbuild-bundle harness-request-list.tsx (the REAL
# App on a stubbed IPC layer), park the pointer on a row so its highlight is up,
# and clip the sidebar out at 2x.
#
# What it is for: the row's left gutter (selection bar, fill inset, the padding
# before the status dot) and the divider lines a highlight shares with the rows
# around it are all 1px-scale decisions — this is the picture that shows whether
# they landed.
#
# Usage: scripts/screenshot-request-list.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/request-list.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-request-list 1280x800
harness_bundle scripts/harness-request-list.tsx

harness_start "$(pwd)/scripts/harness-request-list.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed listTasks/getTask round trip
  await page.setTheme({ theme: 'charcoal', mode: 'dark' });
  await page.waitFor(`document.querySelectorAll('.task-item').length >= 8`, {
    what: 'the stubbed inbox to render its rows',
  });

  // Collapse the two tail sections: a section header only draws its line while
  // collapsed, and that line lining up with the row lines is half of what this
  // picture is for.
  for (const name of ['Done', 'Abandoned']) {
    await page.click(await page.centerOfText('.task-list', name), name);
    await page.wait(350);
  }

  // Hover an UNselected row that has a plain row above AND below it, so the
  // capture shows both lines the highlight takes over at once — and, one row
  // down, a selected row doing the same thing.
  const target = JSON.parse(
    await page.evalJs(`(() => {
      const el = [...document.querySelectorAll('.task-item')].find(
        (n) => !n.classList.contains('active') &&
               n.previousElementSibling?.classList.contains('task-item') &&
               n.nextElementSibling?.classList.contains('task-item'));
      const r = el.getBoundingClientRect();
      return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
    })()`),
  );
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y });
  await page.wait(300);

  await page.shot(process.env.OUT_PATH, { clip: await page.clipOf('.sidebar', { scale: 2 }) });
  console.log('wrote', process.env.OUT_PATH);
});
EOF
