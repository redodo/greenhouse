// CDP half of scripts/bench-startup.sh: attaches to the launching app's page as
// early as the debugging port allows and polls (no delay between round trips, so
// ~2 ms resolution) for the first moment each startup milestone is true, then
// appends one JSON line of phase timings to $RESULTS.
//
// Polling rather than a MutationObserver injected up front on purpose: the page
// target only becomes attachable once the window exists, by which point the
// document may already be parsing — a first-render that beat us would have no
// timestamp at all. `performance.timeOrigin` anchors every renderer-relative
// number to wall clock so it can be compared against the exec timestamp $T0.
//
// This one keeps its own file rather than living in a heredoc like the other
// bench-*.sh: it is spawned once per run inside bench-startup.sh's loop, and the
// point of the measurement is how early it can attach — `connect()`'s retry
// budget is tightened to 200 × 10ms accordingly.
import fs from 'node:fs';
import { run } from './lib/cdp.mjs';

const T0 = Number(process.env.T0);

// Records the first poll at which each milestone holds, on the page itself, so a
// value survives the next poll and no round trip can double-count.
const PROBE = `(() => {
  const t = (window.__bench ||= {});
  const now = performance.now();
  if (t.rows == null && document.querySelector('.task-item')) t.rows = now;
  const nav = performance.getEntriesByType('navigation')[0];
  const fcp = performance.getEntriesByName('first-contentful-paint')[0];
  return JSON.stringify({
    origin: performance.timeOrigin,
    dcl: nav ? nav.domContentLoadedEventEnd : null,
    fcp: fcp ? fcp.startTime : null,
    rows: t.rows ?? null,
  });
})()`;

await run(
  async (page) => {
    let last = null;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      try {
        const value = await page.evalJs(PROBE);
        if (value) {
          last = JSON.parse(value);
          if (last.rows != null && last.fcp != null && last.dcl) break;
        }
      } catch {
        /* execution context swapped mid-navigation — try again */
      }
    }
    if (!last || last.rows == null) throw new Error('never saw a request row: ' + JSON.stringify(last));

    const row = {
      run: process.env.RUN,
      boot: last.origin - T0,
      eval: last.dcl,
      fcp: last.fcp,
      rows: last.rows,
      total: last.origin + last.rows - T0,
    };
    if (process.env.WARMUP !== '1') fs.appendFileSync(process.env.RESULTS, JSON.stringify(row) + '\n');
    console.error(
      `run ${row.run}${process.env.WARMUP === '1' ? ' (warm-up, discarded)' : ''}: ` +
        Object.entries(row)
          .filter(([k]) => k !== 'run')
          .map(([k, v]) => `${k}=${v.toFixed(0)}ms`)
          .join(' '),
    );
  },
  { tries: 200, every: 10 },
);
