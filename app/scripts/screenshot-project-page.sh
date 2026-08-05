#!/usr/bin/env bash
# Headless recording of "which page a project is on" being remembered per
# project — the same Xvfb + Electron + CDP way scripts/screenshot-config-exit.sh
# records the config animations, i.e. driving the REAL app (and the real
# orchestrator behind it) rather than a static harness, because the whole point
# is the round trip through project.last_selected_page.
#
# Two scratch projects are created against this repo's own .git, one is left on
# Codebase and the other on Requests, and the capture then switches between them
# — each landing on its own page. Phase two kills the app and relaunches it
# against the same throwaway HOME, so the still shows the remembered page
# surviving a restart, not just a switch.
#
# HOME points at a temp dir, so the projects land in a disposable ~/.greenhouse
# and never touch your real one.
#
# Usage: scripts/screenshot-project-page.sh [out.gif]
#   (the relaunch still is written beside it as <out>-relaunch.png)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/project-page.gif}"
STILL="${OUT%.gif}-relaunch.png"
SCREEN="${SCREEN:-1280x800}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

harness_setup project-page "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

# The clicks are real CDP mouse input, and Chromium's screencast doesn't
# composite a cursor — so the page echoes the pointer as a ring the same way
# scripts/lib/pointer-echo.tsx does for the harnesses. Injected by the capture,
# not part of the app.
POINTER_ECHO=$(cat <<'JS'
(() => {
  const ring = document.createElement('div');
  ring.style.cssText =
    'position:fixed;z-index:99999;width:22px;height:22px;margin:-11px 0 0 -11px;' +
    'border:2px solid rgba(255,255,255,.9);border-radius:50%;pointer-events:none;' +
    'box-shadow:0 0 0 1px rgba(0,0,0,.5);transition:background .1s;display:none';
  document.body.appendChild(ring);
  addEventListener('mousemove', (e) => {
    ring.style.display = 'block';
    ring.style.left = e.clientX + 'px';
    ring.style.top = e.clientY + 'px';
  });
  addEventListener('mousedown', () => (ring.style.background = 'rgba(255,255,255,.6)'));
  addEventListener('mouseup', () => (ring.style.background = 'transparent'));
})(), null
JS
)

CDP_PORT="$PORT" FRAMEDIR="$FRAMEDIR" GITDIR="$REPO_ROOT/.git" POINTER_ECHO="$POINTER_ECHO" \
  node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  const sleep = (ms) => page.wait(ms);
  const gitDir = process.env.GITDIR;

  await sleep(1200); // React shell + orchestrator handshake
  // Two scratch projects, both against this repo (a disposable ~/.greenhouse).
  for (const name of ['Greenhouse', 'Orchard']) {
    await page.evalJs(
      `window.api.createProject({ name: ${JSON.stringify(name)}, hostGitDir: ${JSON.stringify(gitDir)} })`,
    );
    await sleep(600);
  }
  await page.waitFor(`!!document.querySelector('.project-item[title="Orchard"]')`, { what: 'the second project' });
  // A couple of DRAFT requests per project, so the Requests page is a list
  // rather than an empty state (nothing runs — a draft needs no container).
  await page.evalJs(`(async () => {
    const projects = await window.api.listProjects();
    const titles = { Greenhouse: ['Remember the project page', 'Speed up the diff'], Orchard: ['Prune the west row'] };
    for (const p of projects) {
      for (const title of titles[p.name] || []) {
        const id = await window.api.createDraft(p.id);
        await window.api.updateDraft(id, { title, request_text: title + '.' });
      }
    }
  })()`);
  await sleep(900);
  await page.evalJs(process.env.POINTER_ECHO);

  // Leave Greenhouse on Codebase; Orchard is never taken off Requests.
  await page.clickSel('.project-item[title="Greenhouse"]');
  await sleep(500);
  await page.clickSel('.project-tab[title="Codebase"]');
  await sleep(1400);

  const cast = await page.screencast({ format: 'jpeg', quality: 90 });
  await sleep(700);
  // Orchard: never visited a page other than Requests, so Requests it is —
  // the old global value would have carried Codebase across.
  await page.clickSel('.project-item[title="Orchard"]');
  await sleep(1600);
  // Back to Greenhouse: its own page, restored.
  await page.clickSel('.project-item[title="Greenhouse"]');
  await sleep(1600);
  await page.clickSel('.project-item[title="Orchard"]');
  await sleep(1400);
  await cast.stop();

  const dir = process.env.FRAMEDIR;
  const opts = { prefix: 'f', pad: 4 };
  cast.write(dir, opts);
  // Screencast frames only arrive on damage, so timings are irregular — hand
  // ffmpeg each frame's real on-screen duration via a concat list.
  const names = cast.names(opts);
  const durs = cast.durations();
  const lines = names.flatMap((n, i) => [`file '${n}'`, `duration ${durs[i].toFixed(3)}`]);
  lines.push(`file '${names[names.length - 1]}'`);
  fs.writeFileSync(`${dir}/list.txt`, lines.join('\n') + '\n');
  const span = (cast.last().t - cast.first().t) / 1000;
  console.log(`captured ${cast.frames.length} frames over ${span.toFixed(2)}s`);
});
EOF

ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/list.txt" \
  -vf "fps=20,scale=900:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=3" \
  -loop 0 "$OUT"
echo "wrote $OUT"

# Phase two: same HOME, fresh process. The last project left open was Orchard
# (Requests); Greenhouse is the one whose remembered page has to survive, so it
# is selected first and then the app is restarted.
CDP_PORT="$PORT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';
await run(async (page) => {
  await page.clickSel('.project-item[title="Greenhouse"]');
  await page.wait(1200);
});
EOF
kill -9 -- "-$ELECTRON_PID" 2>/dev/null || true
sleep 1
PORT=$(( PORT + 1 ))
HARNESS_ENV="HOME=$TMPHOME" harness_electron .
CDP_PORT="$PORT" STILL="$STILL" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';
await run(async (page) => {
  await page.waitFor(`!!document.querySelector('.project-tab.active')`, { what: 'the tab strip' });
  await page.wait(2000);
  const on = await page.evalJs(`document.querySelector('.project-tab.active')?.textContent`);
  console.log(`relaunched on: ${on}`);
  await page.shot(process.env.STILL);
});
EOF
echo "wrote $STILL"
