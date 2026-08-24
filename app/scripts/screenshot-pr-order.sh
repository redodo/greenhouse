#!/usr/bin/env bash
# Headless before/after capture of the GitHub PRs list for a repo that merges a
# lot: the same stub `gh` answers both, and the real orchestrator
# (orchestrator/src/github.ts `listPullRequests`) produces the "after" list, so
# what the sidebar paints is a real answer rather than a hand-written one.
#
# "Before" is that same answer cut to the newest `limit` rows across every state,
# which is exactly what one `gh pr list --state all --limit <n>` returned: the
# union's newest n and gh's newest n are the same set. That's the shape the human
# reported — a page of merges with their own months-old draft and open PR pushed
# off the end.
#
# Usage: scripts/screenshot-pr-order.sh [output.png]   (needs `bun install`)
#   writes <out>-before.png, <out>-after.png and, with ffmpeg, <out> side by side.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/pr-order.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-pr-order 900x1000
harness_bundle scripts/harness-github-prs.tsx

FIX="$(mktemp -d)"
harness_atexit "rm -rf '$FIX'"
harness_atexit "rm -f '$(pwd)/scripts/pr-order-before.json' '$(pwd)/scripts/pr-order-after.json'"

# A busy repo: two old open PRs (one of them a draft) under a run of recent
# merges, served by a stub `gh` that answers `--state open` and `--state all`
# separately, the way the real one does.
cat >"$FIX/gh" <<'SH'
#!/usr/bin/env node
const open = [
  { number: 101, title: 'Retry the webhook delivery with backoff', state: 'OPEN', isDraft: false, createdAt: '2026-02-10T09:00:00Z', author: { login: 'you' }, baseRefName: 'main', headRefName: 'you/webhook-retry' },
  { number: 97, title: 'Draft: split the billing worker out', state: 'OPEN', isDraft: true, createdAt: '2026-01-20T09:00:00Z', author: { login: 'you' }, baseRefName: 'main', headRefName: 'you/billing-worker' },
];
const merged = Array.from({ length: 58 }, (_, i) => ({
  number: 360 - i,
  title: `Merged change #${360 - i}`,
  state: i % 11 === 0 ? 'CLOSED' : 'MERGED',
  isDraft: false,
  createdAt: new Date(Date.parse('2026-08-01T09:00:00Z') - i * 43_200_000).toISOString(),
  author: { login: 'teammate' },
  baseRefName: 'main',
  headRefName: `team/change-${360 - i}`,
}));
const args = process.argv.slice(2);
const state = args[args.indexOf('--state') + 1];
const limit = Number(args[args.indexOf('--limit') + 1]) || 50;
const all = [...open, ...merged].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
const rows = state === 'open' ? open : all;
process.stdout.write(JSON.stringify(rows.slice(0, limit)));
SH
chmod +x "$FIX/gh"

PATH="$FIX:$PATH" node --input-type=module <<EOF
import { listPullRequests } from '../orchestrator/src/github.ts';
import fs from 'node:fs';
const repo = { host: 'github.com', owner: 'acme', repo: 'widgets', slug: 'github.com/acme/widgets' };
const { prs, hasMore, error } = await listPullRequests({ repo, limit: 50 });
if (error) throw new Error(error);
if (!hasMore) throw new Error('the recency page should have come back full');
const before = [...prs].sort((a, b) => b.createdAt - a.createdAt).slice(0, 50);
if (before.some((p) => p.state === 'OPEN' || p.state === 'DRAFT')) {
  throw new Error('the fixture is meant to bury its open PRs below the cap');
}
fs.writeFileSync('scripts/pr-order-before.json', JSON.stringify(before));
fs.writeFileSync('scripts/pr-order-after.json', JSON.stringify(prs));
console.log('before:', before.length, 'rows; after:', prs.length, 'rows');
EOF

HTTP_PORT=$(( (RANDOM % 5000) + 8600 ))
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-pr-order-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill $HTTP_PID 2>/dev/null"
sleep 0.4
BASE="http://127.0.0.1:$HTTP_PORT/scripts/harness-github-prs.html?pr=none"
harness_start "$BASE&prs=/scripts/pr-order-before.json"

CDP_PORT="$PORT" OUT_PATH="$OUT" BASE_URL="$BASE" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 980, deviceScaleFactor: 1, mobile: false });

  const shoot = async (fixture, out, expectSections) => {
    await page.send('Page.navigate', { url: `${process.env.BASE_URL}&prs=/scripts/pr-order-${fixture}.json` });
    await page.wait(1200);
    await page.setTheme();
    await page.wait(300);
    const sections = JSON.parse(
      await page.evalJs("JSON.stringify([...document.querySelectorAll('.task-group-header')].map(h => h.textContent.trim()))"),
    );
    if (sections.join() !== expectSections) throw new Error(`${fixture}: sections were ${sections.join()}`);
    await page.shot(out, { clip: await page.clipOf('.sidebar', { scale: 2 }) });
    console.log('wrote', out);
  };

  await shoot('before', process.env.OUT_PATH.replace(/\.png$/, '-before.png'), 'Merged,Closed');
  await shoot('after', process.env.OUT_PATH.replace(/\.png$/, '-after.png'), 'Draft,Open,Merged,Closed');
});
EOF

# Side by side, if ffmpeg is around; the two stills stand on their own if not.
if command -v ffmpeg >/dev/null; then
  ffmpeg -y -i "${OUT%.png}-before.png" -i "${OUT%.png}-after.png" \
    -filter_complex "[0:v][1:v]hstack=inputs=2" "$OUT" >/tmp/screenshot-pr-order-ffmpeg.log 2>&1
  echo "wrote $OUT"
fi
