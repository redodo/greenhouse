#!/usr/bin/env bash
# Before/after benchmark for **opening a request**: how long from the click on a
# row until its conversation is on screen, both ways a request opens — in the
# main window's detail pane, and as its own popout window.
#
# Driven headlessly the same way scripts/bench-startup.sh drives the real app: a
# throwaway Xvfb display + Electron with --remote-debugging-port
# (scripts/lib/harness.sh), talked to over the Chrome DevTools Protocol via
# Node's built-in http/WebSocket (scripts/lib/cdp.mjs), no Playwright. It runs
# the REAL bundle (`out/`, so `bun run build` first) because what's being
# measured is that bundle's own work: the round trips, the Markdown parse of
# every message, the render.
#
# Each run gets a fresh HOME seeded by scripts/bench-open-request-seed.mjs — a
# pair of requests at each of three conversation weights (light, middling,
# heavy), sized off this repo's own install (see that file). Each measured
# request is opened from the other half of its own pair, since switching panes
# costs the request being left as well as the one being opened. No podman
# needed: every seeded request is finished.
#
# Set GH_BENCH_HOME to measure against an existing home instead — point it at a
# *copy* of a real ~/.greenhouse (the app writes to it) — with TASKS and AWAY as
# matching comma-separated lists of request ids from it.
#
# Reported per request, all ms from the click / from the popout being asked for:
#   pane   the request's own header is on screen (its id badge reads this request)
#   convo  the conversation timeline has replaced its loading line — what the
#          human is actually waiting for
#   eval   popout only: navigation start -> DOMContentLoaded (the bundle's own load)
#
# Three further columns — mdCalls / mdChars / mdParse, how many times Markdown
# was parsed, over how many source bytes, and at what cost — appear only when the
# build counts them, which the shipped source deliberately does not. To get them,
# wrap the body of `mdToHtml` in src/renderer/src/markdown.tsx with
#   const w = window as any; w.__md ||= { calls: 0, chars: 0, ms: 0 };
#   w.__md.calls++; w.__md.chars += String(src ?? '').length;
#   const t0 = performance.now(); /* ...parse... */ w.__md.ms += performance.now() - t0;
# and rebuild. They cover the whole open plus the second or so after it, so they
# read higher than what the `convo` milestone waited for.
#
# Usage: scripts/bench-open-request.sh [repeats]     (default 3, plus a discarded warm-up)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

REPEATS="${1:-3}"
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup bench-open-request 1600x1000

if [ -n "${GH_BENCH_HOME:-}" ]; then
  BENCH_HOME="$GH_BENCH_HOME"
  echo "using existing home $BENCH_HOME"
else
  BENCH_HOME="$(mktemp -d /tmp/gh-open-home.XXXXXX)"
  harness_atexit "rm -rf '$BENCH_HOME'"
  node scripts/bench-open-request-seed.mjs "$BENCH_HOME"
fi

harness_xvfb
HARNESS_ENV="HOME=$BENCH_HOME" harness_electron .

CDP_PORT="$PORT" REPEATS="$REPEATS" \
  TASKS="${TASKS:-bench-light-a,bench-medium-a,bench-heavy-a}" \
  AWAY="${AWAY:-bench-light-b,bench-medium-b,bench-heavy-b}" \
  node --input-type=module <<'EOF'
import { connect, wait } from './scripts/lib/cdp.mjs';

const ids = process.env.TASKS.split(',');
// Which request each measured one is opened *from*. Paired by weight in the
// fixture, because the switch costs the outgoing request too (see the seed).
const aways = process.env.AWAY.split(',');
const repeats = Number(process.env.REPEATS);
const med = (a) => [...a].sort((x, y) => x - y)[(a.length - 1) >> 1];
const md = (r) =>
  r.calls ? `  mdCalls=${String(r.calls).padStart(3)} mdChars=${(r.chars / 1024).toFixed(0).padStart(6)}KB mdParse=${r.ms.toFixed(0).padStart(4)}ms` : '';

// An rAF loop on the page recording the first frame at which each milestone
// holds, so no milestone is dated by a CDP round trip. The detail pane is shared
// across requests (it is never unmounted), so every milestone is keyed on its id
// badge actually reading the request being opened.
const WATCH = (id) => `(() => {
  const want = ${JSON.stringify(id)};
  const w = (window.__open = { t0: performance.now(), pane: null, convo: null });
  window.__md = { calls: 0, chars: 0, ms: 0 };
  const mine = () => document.querySelector('.detail-pane code.id')?.textContent === want;
  const tick = () => {
    const now = performance.now();
    if (mine()) {
      if (w.pane == null) w.pane = now;
      if (w.convo == null && !document.querySelector('.convo-loading')) w.convo = now;
    }
    if (w.convo == null) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return true;
})()`;
const READ = 'JSON.stringify({ o: window.__open, md: window.__md })';

// The popout's own milestones, polled rather than installed up front for the
// same reason bench-startup-probe.mjs polls: its page only becomes attachable
// once the window exists, by which point it may already be parsing.
const PROBE = (id) => `(() => {
  const w = (window.__pop ||= {});
  const now = performance.now();
  if (w.pane == null && document.querySelector('.detail-pane code.id')?.textContent === ${JSON.stringify(id)}) w.pane = now;
  if (w.convo == null && w.pane != null && !document.querySelector('.convo-loading')) w.convo = now;
  const nav = performance.getEntriesByType('navigation')[0];
  return JSON.stringify({ origin: performance.timeOrigin, dcl: nav ? nav.domContentLoadedEventEnd : null,
    pane: w.pane, convo: w.convo, md: window.__md ?? { calls: 0, chars: 0, ms: 0 } });
})()`;

const main = await connect({ tries: 300, every: 100 });
await main.waitFor("document.querySelectorAll('.task-item').length > 0", {
  tries: 300, every: 100, what: 'the inbox',
});
await wait(2000);

const reveal = async (id) => {
  await main.evalJs(`document.getElementById(${JSON.stringify('task:' + id)})?.scrollIntoView({block:'center'})`);
  await wait(250);
};

console.log('--- in the main window ---');
for (const [n, id] of ids.entries()) {
  const away = aways[n] ?? ids.find((x) => x !== id) ?? id;
  const runs = [];
  // One warm-up open per request, discarded: the first pays for the lazy
  // RequestDetail chunk and the JIT, which says more about the machine.
  for (let i = 0; i <= repeats; i++) {
    if (away !== id) { await reveal(away); await main.clickSel(`[id="task:${away}"]`); await wait(800); }
    await reveal(id);
    await main.evalJs(WATCH(id));
    await main.clickSel(`[id="task:${id}"]`);
    await main.waitFor('window.__open && window.__open.convo != null', {
      tries: 900, every: 10, what: `${id}'s conversation`,
    });
    await wait(1500); // let the renders after it (review meta, request refs) land too
    const r = JSON.parse(await main.evalJs(READ));
    if (i > 0) runs.push({ pane: r.o.pane - r.o.t0, convo: r.o.convo - r.o.t0, ...r.md });
  }
  console.log(
    `  ${id.padEnd(14)} pane=${med(runs.map((r) => r.pane)).toFixed(0).padStart(4)}ms  convo=${med(runs.map((r) => r.convo)).toFixed(0).padStart(4)}ms` +
      md({ calls: med(runs.map((r) => r.calls)), chars: med(runs.map((r) => r.chars)), ms: med(runs.map((r) => r.ms)) }),
  );
}

console.log('--- in a popout window ---');
for (const id of ids) {
  const runs = [];
  for (let i = 0; i <= repeats; i++) {
    const t0 = Date.now();
    await main.evalJs(`window.api.openTaskWindow(${JSON.stringify(id)})`);
    const pop = await connect({ tries: 600, every: 5, urlIncludes: `task=${id}` });
    let last = null;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      try {
        last = JSON.parse(await pop.evalJs(PROBE(id)));
        if (last.convo != null && last.dcl) break;
      } catch {
        /* execution context swapped mid-navigation — try again */
      }
    }
    if (!last?.convo) throw new Error(`${id}'s popout never showed its conversation`);
    await wait(1200);
    last = JSON.parse(await pop.evalJs(PROBE(id)));
    if (i > 0) {
      runs.push({ eval: last.dcl, pane: last.origin + last.pane - t0, convo: last.origin + last.convo - t0, ...last.md });
    }
    await pop.evalJs('window.close()');
    pop.close();
    await wait(1200);
  }
  console.log(
    `  ${id.padEnd(14)} eval=${med(runs.map((r) => r.eval)).toFixed(0).padStart(4)}ms  pane=${med(runs.map((r) => r.pane)).toFixed(0).padStart(4)}ms  convo=${med(runs.map((r) => r.convo)).toFixed(0).padStart(4)}ms` +
      md({ calls: med(runs.map((r) => r.calls)), chars: med(runs.map((r) => r.chars)), ms: med(runs.map((r) => r.ms)) }),
  );
}
main.close();
process.exit(0);
EOF
