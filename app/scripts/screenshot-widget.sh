#!/usr/bin/env bash
# Headless capture of a **widget demo** in the conversation
# (design/widget-demos-spike.md) — the real built app, launched against a
# throwaway HOME seeded with one submitted request whose submission carries a
# widget (scripts/screenshot-widget-seed.mjs).
#
# Unlike the harness captures next door, this one has to be the *whole app*: a
# widget is framed over the privileged `widget:` scheme the main process
# registers, so a harness page loaded straight into Electron's default app —
# which registers nothing — would show an empty frame. Needs `bun run build`.
#
# Usage: scripts/screenshot-widget.sh [output.png]
#   GH_WIDGET_HOME=/path       reuse a seeded home instead of making one
#   GH_WIDGET_MODE=clarify     capture the widget under a clarifying question
#                              instead of under a submission
#   GH_WIDGET_THEME=light      capture in light mode (default: dark, which is
#                              where a review artifact usually lands)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/widget-demo.png}"
mkdir -p "$(dirname "$OUT")"
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

if [ -n "${GH_WIDGET_HOME:-}" ]; then
  WIDGET_HOME="$GH_WIDGET_HOME"
else
  WIDGET_HOME="$(mktemp -d /tmp/gh-widget-home.XXXXXX)"
  node scripts/screenshot-widget-seed.mjs "$WIDGET_HOME" "${GH_WIDGET_MODE:-submission}" \
    "${GH_WIDGET_THEME:-dark}" >/dev/null
fi

harness_setup screenshot-widget 1280x900
[ -n "${GH_WIDGET_HOME:-}" ] || harness_atexit "rm -rf '$WIDGET_HOME'"
harness_xvfb
HARNESS_ENV="HOME=$WIDGET_HOME" harness_electron .

CDP_PORT="$PORT" OUT_PATH="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(2500); // app shell + orchestrator server + the seeded request
  // Open the seeded request, then its conversation. The list row is the only
  // thing to click: the seed has exactly one request.
  const opened = await page.evalJs(`(() => {
    const row = document.querySelector('.task-item');
    if (row) row.click();
    return !!row;
  })()`);
  if (!opened) throw new Error('the seeded request is not in the list');
  await page.wait(1500);
  // The widget frame is out-of-process, so give it a beat to paint before the
  // capture — and confirm it actually loaded rather than shipping a blank box.
  const framed = await page.evalJs(`(() => {
    const f = document.querySelector('iframe.widget-frame');
    return f ? f.getAttribute('src') : null;
  })()`);
  if (!framed) throw new Error('no widget frame in the conversation');
  console.log('framed', framed);
  await page.wait(800);
  await page.shot(process.env.OUT_PATH);
  console.log('wrote', process.env.OUT_PATH);
});
EOF
