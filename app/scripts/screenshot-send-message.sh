#!/usr/bin/env bash
# Headless capture of the busy-agent composer (RequestDetail.tsx +
# ConversationComposer.tsx 'update' mode), the same Xvfb + Electron + CDP way
# scripts/screenshot-composer-draft.sh captures the draft store: esbuild-bundle
# harness-send-message.tsx (the REAL RequestDetail on a stubbed IPC layer),
# type a message, and shoot the two states the feature adds:
#
#   <out>-working.png  a turn is running: "Send" queues for when it ends,
#                      "Interrupt & send" ends it now
#   <out>-paused.png   the same request paused: the hint says sending resumes it
#
# <out> itself is a copy of the working state.
#
# Usage: scripts/screenshot-send-message.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/send-message.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"

harness_setup screenshot-send-message 1080x780
harness_bundle scripts/harness-send-message.tsx

harness_start "$(pwd)/scripts/harness-send-message.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed getConversation round trip
  await page.setTheme();

  const ready = async () => {
    await page.waitFor(`!!document.querySelector('.convo-composer .rich-input')`, {
      what: 'the busy-agent composer',
    });
    await page.evalJs(
      `(() => { document.querySelector('.convo-composer').scrollIntoView({ block: 'end' }); return true })()`,
    );
  };
  await ready();

  // A message in the box, so the two buttons shoot enabled instead of grey.
  await page.clickSel('.convo-composer .rich-input');
  await page.insertText('Also stream the log of the LSP container build, not just the task image.');
  await page.wait(600);
  await page.shot(`${process.env.OUTBASE}-working.png`);

  // The paused variant of the same request: both buttons stay, the hint says
  // sending resumes the agent.
  await page.evalJs(`(() => { window.__pick('paused'); return true })()`);
  await ready();
  await page.clickSel('.convo-composer .rich-input');
  await page.insertText('Also stream the log of the LSP container build, not just the task image.');
  await page.wait(600);
  await page.shot(`${process.env.OUTBASE}-paused.png`);
});
EOF

cp "${OUTBASE}-working.png" "$OUT"
echo "wrote $OUT (+ ${OUTBASE}-working.png / ${OUTBASE}-paused.png)"
