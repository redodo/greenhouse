#!/usr/bin/env bash
# Headless recording of renaming an account and moving the default between two
# of them, in Configuration → Claude login. Same Xvfb + Electron + CDP path as
# scripts/screenshot-config-exit.sh — the REAL app, not a harness — recorded as
# a screencast and cropped to the accounts card, since the rename is an inline
# input and the default is a badge that hops rows.
#
# HOME is a throwaway dir, so the scratch project and the DUMMY sk-ant-oat01-
# tokens this adds (through the real addAccount path, to have rows to drive)
# land in a disposable ~/.greenhouse and never touch your real one.
#
# Usage: scripts/screenshot-account-rename.sh [out.gif]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/account-rename.gif}"
SCREEN="${SCREEN:-1280x800}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"
# One 'login' account seeded straight into the store (there's no host-side
# `claude auth login` to drive here) — it's renamable like any other, but never
# offered the default, since a task can't run under it.
mkdir -p "$TMPHOME/.greenhouse"
cat > "$TMPHOME/.greenhouse/accounts.json" <<JSON
[{ "id": "seeded1", "label": "Usage only", "type": "login", "scopes": ["user:profile"],
   "accessToken": "dummy", "refreshToken": "dummy", "expiresAt": 4102444800000,
   "savedAt": $(date +%s)000 }]
JSON
chmod 600 "$TMPHOME/.greenhouse/accounts.json"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

harness_setup account-rename "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" FRAMEDIR="$FRAMEDIR" GITDIR="$REPO_ROOT/.git" node --input-type=module <<'EOF'
import fs from 'node:fs';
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
  // The button whose title starts with `title` in the account row naming
  // `label`, clicked where it is on screen (the rename input takes focus from a
  // real click, not from el.click()).
  const clickIn = async (label, title) => {
    const point = JSON.parse(
      await evaluate(`(() => {
        const row = [...document.querySelectorAll('.account-row')]
          .find((r) => r.textContent.includes(${JSON.stringify(label)}));
        const el = [...row.querySelectorAll('button')]
          .find((b) => (b.title || '').startsWith(${JSON.stringify(title)}));
        const b = el.getBoundingClientRect();
        return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
      })()`),
    );
    await page.click(point, `${title} on ${label}`);
  };

  await sleep(1200); // React shell + orchestrator handshake
  // The review this is attached to is read in dark mode; a fresh HOME is light.
  await evaluate(`window.api.saveSettings({ mode: 'dark' })`);
  await evaluate(`document.documentElement.dataset.mode = 'dark', null`);
  await evaluate(
    `window.api.createProject({ name: 'Greenhouse', hostGitDir: ${JSON.stringify(process.env.GITDIR)} })`,
  );
  await waitFor('.rail-config');

  // Three dummy accounts: two setup-tokens (the kind a request runs under) and
  // one full login (the kind that can only fetch usage — renamable, never the
  // default).
  await evaluate(`window.api.addAccount('Personal', 'sk-ant-oat01-' + 'x'.repeat(64))`);
  await evaluate(`window.api.addAccount('Wrok', 'sk-ant-oat01-' + 'y'.repeat(64))`);
  await evaluate(`document.querySelector('.rail-config').click(), null`);
  await waitFor('.account-row');
  await sleep(600);

  const cast = await page.screencast({ format: 'jpeg', quality: 90 });
  await sleep(700);

  // 1. Fix the typo in the second account's name.
  await clickIn('Wrok', 'Rename');
  await sleep(500);
  for (let i = 0; i < 'Wrok'.length; i++) {
    await page.press('Backspace', 'Backspace', 8);
    await sleep(90);
  }
  for (const ch of 'Work laptop') {
    await page.insertText(ch);
    await sleep(80);
  }
  await sleep(400);
  await page.press('Enter', 'Enter', 13);
  await sleep(900);

  // 2. Hand it the default the first account holds.
  await clickIn('Work laptop', 'Use this account');
  await sleep(1400);

  await cast.stop();

  const dir = process.env.FRAMEDIR;
  const opts = { prefix: 'f', pad: 4 };
  cast.write(dir, opts);
  const names = cast.names(opts);
  const durs = cast.durations();
  const lines = names.flatMap((n, i) => [`file '${n}'`, `duration ${durs[i].toFixed(3)}`]);
  lines.push(`file '${names[names.length - 1]}'`);
  fs.writeFileSync(`${dir}/list.txt`, lines.join('\n') + '\n');
  // Crop to the accounts card: full-window frames scaled down make an 11px
  // pill unreadable.
  const r = await page.rectOf('.config-content');
  const crop = {
    x: Math.max(0, Math.floor(r.x)),
    y: Math.max(0, Math.floor(r.y) - 8),
    w: Math.ceil(r.w),
    h: 260,
  };
  fs.writeFileSync(`${dir}/crop.txt`, `${crop.w}:${crop.h}:${crop.x}:${crop.y}\n`);
  const span = (cast.last().t - cast.first().t) / 1000;
  console.log(`captured ${cast.frames.length} frames over ${span.toFixed(2)}s`);
});
EOF

CROP="$(cat "$FRAMEDIR/crop.txt")"
ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/list.txt" \
  -vf "fps=20,crop=$CROP,scale=828:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=3" \
  -loop 0 "$OUT"
echo "wrote $OUT"
