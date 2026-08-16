#!/usr/bin/env bash
# Does closing the Configuration modal leave the nav rail's tooltip hanging over
# the app? Drives the REAL app headlessly (same Xvfb + Electron + CDP way as
# scripts/screenshot.sh) and reports the answer for each of the three ways to
# close it, plus a still of the moment after the ✕.
#
# Usage: scripts/screenshot-config-tip.sh [out.png]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/config-tip.png}"
SCREEN="${SCREEN:-1280x800}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup config-tip "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" OUT="$OUT" GITDIR="$REPO_ROOT/.git" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  const sleep = (ms) => page.wait(ms);
  const evaluate = (expression) => page.evalJs(expression);
  async function waitFor(sel, timeout = 8000) {
    for (let i = 0; i < timeout / 100; i++) {
      if (await evaluate(`!!document.querySelector(${JSON.stringify(sel)})`)) return;
      await sleep(100);
    }
    throw new Error('timed out waiting for ' + sel);
  }
  async function gone(sel, timeout = 8000) {
    for (let i = 0; i < timeout / 100; i++) {
      if (!(await evaluate(`!!document.querySelector(${JSON.stringify(sel)})`))) return;
      await sleep(100);
    }
    throw new Error('timed out waiting for ' + sel + ' to go');
  }
  const tipText = () =>
    evaluate(`document.querySelector('.hover-tip')?.textContent ?? null`);

  await sleep(1500); // React shell + orchestrator handshake
  // Dark mode, since that's the mode the still is looked at in.
  await evaluate(`window.api.saveSettings({ mode: 'dark' })`);
  await evaluate(`document.documentElement.dataset.mode = 'dark', null`);
  await evaluate(
    `window.api.createProject({ name: 'Greenhouse', hostGitDir: ${JSON.stringify(process.env.GITDIR)} })`,
  );
  await waitFor('.rail-config');
  await sleep(400);

  const results = {};
  // Each close path: the pointer ends up wherever the human's would, which for
  // ✕ and the scrim is far from the rail button that opened it.
  const paths = {
    'close button': async () => page.clickSel('.config-modal .modal-head button'),
    scrim: async () => page.clickAt(960, 700),
    // The pointer moves off the rail first: a human still hovering the button
    // they clicked should see the tip, so what this asks about is the focus the
    // close hands back, not the hover.
    Escape: async () => {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 960, y: 700 });
      await page.pressEscape();
    },
  };

  for (const [name, close] of Object.entries(paths)) {
    await page.clickSel('.rail-config');
    await waitFor('.modal.config-modal');
    await sleep(600);
    const shot = name === 'close button';
    await close();
    await gone('.modal.config-modal');
    await sleep(700); // past the exit animation and any tooltip delay
    results[name] = await tipText();
    if (shot && process.env.OUT) await page.shot(process.env.OUT);
    // Park the pointer somewhere neutral before the next round.
    await page.clickAt(960, 700);
    await sleep(300);
  }

  for (const [name, tip] of Object.entries(results)) {
    console.log(`closed by ${name.padEnd(13)} → tooltip ${tip === null ? 'gone' : `SHOWN: ${tip}`}`);
  }
});
EOF
echo "wrote $OUT"
