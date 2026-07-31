#!/usr/bin/env bash
# Headless capture of a request reference in an agent's reply and of the
# per-project setting behind it (design/mcp-contract.md §4.7), the same
# Xvfb + Electron + CDP way scripts/screenshot-codebase-loc.sh captures its
# tooltips: esbuild-bundle harness-request-ref.tsx, open the static harness once
# per fixture, drive a real pointer onto the reference for the hover peek.
#
# Writes three PNGs:
#   <out>              the reply, with the cited commit linked
#   <out>-peek.png     the same, hovering it — title, lifecycle, ask, branches
#   <out>-setting.png  Project settings, where the lookup is turned on/off
#
# The reference is resolved by the REAL code path, not stubbed: the orchestrator's
# own resolveRequestRefs runs against a COPY of the live database (never the
# database itself — the app may be running) and its answer is handed to the
# harness. With no database around, the harness falls back to its own fixture and
# says so on stderr.
#
# Usage: scripts/screenshot-request-ref.sh [output.png]   (needs `bun install`)
#   ADOPTION_DB=/path/to/orchestrator.db    read a database somewhere else
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/request-ref.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"

# Resolve the cited commit the way the app does. The copy is what keeps this
# read-only: openDb() would migrate and WAL-checkpoint whatever it opens.
REPO_ROOT="$REPO_ROOT" node --input-type=module <<'EOF' > scripts/harness-request-ref.data.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../orchestrator/src/config.js';
import { Orchestrator } from '../orchestrator/src/orchestrator.js';

const CITED = '218f64a';
let refs = null;
if (fs.existsSync(config.dbPath)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-refshot-'));
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(config.dbPath + suffix)) {
      fs.copyFileSync(config.dbPath + suffix, path.join(dir, 'db.sqlite' + suffix));
    }
  }
  const orch = new Orchestrator({ dbPath: path.join(dir, 'db.sqlite'), tasksRoot: path.join(dir, 'tasks') });
  orch.watcher.watch = () => {};
  const found = orch.resolveRequestRefs([CITED]);
  fs.rmSync(dir, { recursive: true, force: true });
  if (found[CITED]) refs = found;
}
if (!refs) process.stderr.write(`[screenshot-request-ref] no ${CITED} in ${config.dbPath} — using the harness fixture\n`);
process.stdout.write(`window.__REQUEST_REFS__ = ${JSON.stringify(refs)};\n`);
EOF
harness_atexit "rm -f scripts/harness-request-ref.data.js"

harness_setup screenshot-request-ref 1000x900
harness_bundle scripts/harness-request-ref.tsx --css
HARNESS_URL="file://$(pwd)/scripts/harness-request-ref.html"
harness_start "$HARNESS_URL?fixture=message"

CDP_PORT="$PORT" OUT="$OUT" OUTBASE="$OUTBASE" HARNESS_URL="$HARNESS_URL" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // deviceScaleFactor stays 1 so Input events hit-test in the same coordinates
  // the capture is taken in — at 2 the hover lands somewhere else and the
  // portaled peek never makes it into the frame (see screenshot-codebase-loc.sh).
  await page.setViewport({ width: 900, height: 900 });
  await page.wait(900); // React mount + the reference resolving
  await page.setTheme();

  const ref = '.md-request-ref';
  await page.waitFor(`document.querySelector(${JSON.stringify(ref)}) !== null`, {
    what: 'the cited commit to render as a reference',
  });
  await page.shot(process.env.OUT, {
    clip: await page.clipFromOrigin('.harness', { bottomPad: 8, scale: 2 }),
    beyondViewport: true,
  });

  // Onto the link from just above it, so the enter is the movement a pointer
  // makes; then assert the peek actually opened rather than shooting nothing.
  const p = await page.centerOf(ref);
  if (!p) throw new Error('no request reference to hover');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y - 24 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await page.wait(400);
  if (!(await page.evalJs('document.querySelectorAll(".request-peek").length'))) {
    throw new Error('the hover peek did not open');
  }
  await page.shot(`${process.env.OUTBASE}-peek.png`, {
    clip: await page.clipOfAll(['.harness', '.request-peek'], { pad: 12, scale: 2 }),
  });

  // Same page, other fixture: the setting that turns the lookup on and off.
  await page.navigate(`${process.env.HARNESS_URL}?fixture=settings`);
  await page.wait(900);
  await page.setTheme();
  await page.waitFor('document.querySelector(".modal") !== null', { what: 'the settings modal' });
  await page.shot(`${process.env.OUTBASE}-setting.png`, {
    clip: await page.clipOf('.modal', { pad: 16, scale: 2 }),
  });
  console.log(`wrote ${process.env.OUT} (+ -peek.png / -setting.png)`);
});
EOF
