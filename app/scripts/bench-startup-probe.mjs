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
import fs from 'node:fs';
import http from 'node:http';

const port = process.env.CDP_PORT;
const T0 = Number(process.env.T0);

const get = (url) =>
  new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve(JSON.parse(data)));
      })
      .on('error', reject);
  });

let targets;
for (let i = 0; i < 200; i++) {
  try {
    targets = await get(`http://127.0.0.1:${port}/json/list`);
    if (targets.some((t) => t.type === 'page')) break;
  } catch {
    /* port not up yet */
  }
  await new Promise((r) => setTimeout(r, 10));
}
const page = targets && targets.find((t) => t.type === 'page');
if (!page) throw new Error('no page target found: ' + JSON.stringify(targets));

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let nextId = 1;
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    const handler = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== id) return;
      ws.removeEventListener('message', handler);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });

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

let last = null;
const deadline = Date.now() + 30_000;
while (Date.now() < deadline) {
  try {
    const r = await send('Runtime.evaluate', { expression: PROBE, returnByValue: true });
    if (r.result?.value) {
      last = JSON.parse(r.result.value);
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
ws.close();
