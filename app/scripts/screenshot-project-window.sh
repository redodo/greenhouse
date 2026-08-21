#!/usr/bin/env bash
# Headless capture of a project opened in its own window (main.tsx's
# #project=<id> route → App with `projectId`), the same Xvfb + Electron + CDP way
# scripts/screenshot-project-page.sh drives the REAL app + orchestrator — because
# the point is the gesture in the rail really spawning a second window, which no
# static harness can show.
#
# Two scratch projects are created against this repo's own .git (HOME is a temp
# dir, so they land in a disposable ~/.greenhouse and never touch your real one),
# one is ctrl-clicked in the rail, and the window that opens is screenshotted:
# <out>-rail.png is the main window the gesture happened in (still on its own
# project — a popout is not a navigation), <out> is the project window.
#
# Usage: scripts/screenshot-project-window.sh [out.png]
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode
#   (dark by default, which is what a review is read in).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/project-window.png}"
RAIL="${OUT%.png}-rail.png"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup project-window 1280x800
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

export HARNESS_MODE="${HARNESS_MODE:-dark}"

CDP_PORT="$PORT" OUT_PATH="$OUT" RAIL_PATH="$RAIL" GITDIR="$REPO_ROOT/.git" \
  node --input-type=module <<'EOF'
import { run, connect } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  const gitDir = process.env.GITDIR;
  await page.wait(1200); // React shell + orchestrator handshake
  for (const name of ['Greenhouse', 'Orchard']) {
    await page.evalJs(
      `window.api.createProject({ name: ${JSON.stringify(name)}, hostGitDir: ${JSON.stringify(gitDir)} })`,
    );
    await page.wait(600);
  }
  await page.waitFor(`!!document.querySelector('.project-item[title="Orchard"]')`, { what: 'the second project' });
  // A few DRAFT requests per project, so each sidebar is a list rather than an
  // empty state (nothing runs — a draft needs no container).
  await page.evalJs(`(async () => {
    const projects = await window.api.listProjects();
    const titles = {
      Greenhouse: ['Remember the project page', 'Speed up the diff'],
      Orchard: ['Prune the west row', 'Net the cherry tree', 'Order more twine'],
    };
    for (const p of projects) {
      for (const title of titles[p.name] || []) {
        const id = await window.api.createDraft(p.id);
        await window.api.updateDraft(id, { title, request_text: title + '.' });
      }
    }
  })()`);
  await page.wait(900);
  await page.clickSel('.project-item[title="Greenhouse"]');
  await page.wait(800);
  await page.setTheme();
  await page.wait(300);

  // The gesture: ctrl-click the *other* project in the rail.
  await page.evalJs(`(() => {
    document.querySelector('.project-item[title="Orchard"]')
      .dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    return 'ok';
  })()`);
  await page.wait(1500);
  // It opened a window rather than switching this one.
  const open = await page.evalJs(`document.querySelector('.side-head-title .brand')?.textContent || ''`);
  if (open !== 'Greenhouse') throw new Error('the ctrl-click moved the main window: ' + open);
  await page.shot(process.env.RAIL_PATH);
  console.log('wrote', process.env.RAIL_PATH);

  // …the one at #project=<id>, which is the same app minus the rail.
  const win = await connect({ urlIncludes: '#project=' });
  await win.setTheme();
  await win.wait(1200);
  const shown = await win.evalJs(`document.querySelector('.side-head-title .brand')?.textContent || ''`);
  if (shown !== 'Orchard') throw new Error('the project window is not showing its project: ' + shown);
  const rail = await win.evalJs(`document.querySelector('.nav-rail') ? 'yes' : 'no'`);
  if (rail !== 'no') throw new Error('the project window should have no rail: its project is pinned');
  const sidebar = await win.evalJs(`document.querySelector('.sidebar') ? 'yes' : 'no'`);
  if (sidebar !== 'yes') throw new Error('the project window should have the sidebar');
  console.log('window title:', await win.evalJs('document.title'));
  // Its own project's requests open in it like anywhere else.
  await win.clickSel('.task-item');
  await win.wait(900);
  await win.shot(process.env.OUT_PATH);
  win.close();
  console.log('wrote', process.env.OUT_PATH);
});
EOF
