// The headless driver every scripts/screenshot-*.sh and scripts/bench-*.sh
// shares: find the Electron page target, open a Chrome DevTools Protocol
// WebSocket on it, and expose the handful of gestures the captures are written
// in (click, drag, keypress, screenshot, screencast) plus the two the benches
// are (`waitFor` a harness's ready flag, `measure` Chromium's own counters
// across a phase).
//
// It used to be a ~130-line heredoc copied into each script — the same target
// discovery loop, the same `send()`, the same `evalJs`, the same screencast
// buffer — which meant a fix (rejecting on protocol errors, say) landed in
// whichever copy was in front of you. The scripts now `import` this instead:
//
//   CDP_PORT="$PORT" node --input-type=module <<'EOF'
//   import { run } from './scripts/lib/cdp.mjs';
//   await run(async (page) => { ... });
//   EOF
//
// Relative specifiers in a `--input-type=module` stdin script resolve against
// the cwd, and every script cds to app/ first, so './scripts/lib/cdp.mjs' is
// the right path from all of them. What stays in each script is only what makes
// that capture that capture: which elements it drives and when it grabs a frame.
//
// No dependencies: Node's own http + the global WebSocket (Node >= 22), same as
// the heredocs had. There is deliberately no Playwright here — see
// app/README.md's "Screenshotting the app (headless)" for the 8min → 2s story.
import http from 'node:http';
import fs from 'node:fs';

function getJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve(JSON.parse(data)));
      })
      .on('error', reject);
  });
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// The counters every bench-*.sh diffs across a phase: two style/layout costs in
// seconds, the same two as counts, and the script/task totals that hold whatever
// else the phase did. Named here so all eight report the same columns.
export const BENCH_METRICS = [
  'RecalcStyleDuration',
  'LayoutDuration',
  'RecalcStyleCount',
  'LayoutCount',
  'ScriptDuration',
  'TaskDuration',
];

// Electron is still booting when the script gets here, so poll /json/list until
// a page target shows up. `tries` covers the slowest case (the real app bundle
// under a cold Xvfb); the harness pages are usually ready on the first or second.
//
// `urlIncludes` waits for a *particular* window instead of the first one going:
// an app that spawns a second window (a popout — its route is in the URL hash,
// see main.tsx) has several page targets, and which one is first is whichever
// order Electron happens to list them in.
async function findPage(port, tries, every, urlIncludes) {
  const wanted = (t) => t.type === 'page' && (!urlIncludes || t.url.includes(urlIncludes));
  let targets;
  for (let i = 0; i < tries; i++) {
    try {
      targets = await getJson(`http://127.0.0.1:${port}/json/list`);
      if (targets.some(wanted)) break;
    } catch {}
    await wait(every);
  }
  const page = targets && targets.find(wanted);
  if (!page) throw new Error('no page target found: ' + JSON.stringify(targets));
  return page;
}

// A JS expression that returns `el`'s viewport rect as JSON, or the string
// 'null' — the round-trip is a string because a DOMRect doesn't survive
// returnByValue.
const rectExpr = (elExpr) => `(() => {
  const el = ${elExpr};
  if (!el) return 'null';
  const r = el.getBoundingClientRect();
  return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height });
})()`;

class Page {
  constructor(ws) {
    this.ws = ws;
    this._nextId = 1;
  }

  // One CDP request. Rejects on a protocol error rather than resolving
  // undefined, so a typo'd selector or a bad param fails where it happens
  // instead of two steps later.
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this._nextId++;
      const handler = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id !== id) return;
        this.ws.removeEventListener('message', handler);
        if (msg.error) reject(new Error(`${method}: ${JSON.stringify(msg.error)}`));
        else resolve(msg.result);
      };
      this.ws.addEventListener('message', handler);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) {
      throw new Error(`${exceptionDetails.text} ${JSON.stringify(exceptionDetails.exception?.description ?? '')}`);
    }
    return result.value;
  }

  wait(ms) {
    return wait(ms);
  }

  // Poll a JS expression until it's truthy — how every bench harness announces
  // it has finished building its synthetic DOM (`window.__ready === true`).
  // Throws rather than falling through on timeout: a phase driven against a
  // half-built harness measures nothing, and used to surface as a confusing
  // "window.__runPhase is not a function" a step later.
  async waitFor(expression, { tries = 40, every = 250, what = expression } = {}) {
    for (let i = 0; i < tries; i++) {
      if (await this.evalJs(expression)) return;
      await wait(every);
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  // Electron's default-app window is 800x600, narrower than several of the
  // layouts being captured; pin the viewport so everything is on screen and
  // clicks below the fold hit-test.
  setViewport({ width, height, deviceScaleFactor = 1 }) {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
  }

  // Theme/mode live on <html> as data attributes, exactly as the app sets them
  // (themes.ts), so an override is just a dataset write before capturing.
  // Called with the HARNESS_THEME/HARNESS_MODE env vars; blank/absent = leave
  // the harness page's own defaults alone.
  async setTheme({ theme = process.env.HARNESS_THEME, mode = process.env.HARNESS_MODE } = {}) {
    if (theme) await this.evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
    if (mode) await this.evalJs(`document.documentElement.dataset.mode = ${JSON.stringify(mode)}`);
    // ...and again on every later document, because a page.reload() brings the
    // harness html's own data-theme/-mode back with it — several capture
    // scripts setTheme() and then reload to clear localStorage, which silently
    // dropped the override and captured them in the harness's default blue.
    // Re-applied on DOMContentLoaded, not at document-start: at that point the
    // parser hasn't read <html>'s attributes yet and would overwrite ours.
    if (theme || mode) {
      const set = [
        theme && `el.dataset.theme = ${JSON.stringify(theme)};`,
        mode && `el.dataset.mode = ${JSON.stringify(mode)};`,
      ]
        .filter(Boolean)
        .join(' ');
      await this.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `document.addEventListener('DOMContentLoaded', () => { const el = document.documentElement; ${set} });`,
      });
    }
  }

  // ---- measuring -----------------------------------------------------------

  // `{x, y, w, h}` of the first match, or null.
  async rectOf(sel) {
    return JSON.parse(await this.evalJs(rectExpr(`document.querySelector(${JSON.stringify(sel)})`)));
  }

  // Same, but scoped to the nth element matching `outerSel` — for lists whose
  // members aren't same-type siblings, which :nth-of-type can't address (the
  // review's `.file` blocks).
  async rectIn(outerSel, n, sel) {
    return JSON.parse(
      await this.evalJs(
        rectExpr(`(document.querySelectorAll(${JSON.stringify(outerSel)})[${n}] || document)
          .querySelector(${JSON.stringify(sel)})`),
      ),
    );
  }

  async centerOf(sel) {
    const r = await this.rectOf(sel);
    return r && { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  }

  async centerIn(outerSel, n, sel) {
    const r = await this.rectIn(outerSel, n, sel);
    return r && { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  }

  // Centre of a piece of *text* rather than of an element: a Range, so an
  // identifier inside a syntax-highlighted line can be clicked exactly where it
  // is rather than by guessing at columns.
  async centerOfText(rootSel, needle) {
    return JSON.parse(
      await this.evalJs(`(() => {
        const root = document.querySelector(${JSON.stringify(rootSel)});
        if (!root) return 'null';
        const needle = ${JSON.stringify(needle)};
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const i = n.textContent.indexOf(needle);
          if (i < 0) continue;
          const range = document.createRange();
          range.setStart(n, i); range.setEnd(n, i + needle.length);
          const r = range.getBoundingClientRect();
          if (!r.width) continue;
          return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
        }
        return 'null';
      })()`),
    );
  }

  // Where a text caret at column `col` of `sel` sits on screen — `col: null`
  // means end-of-text. Measured as a collapsed Range *inside* a text node, not
  // on the element's own boundary: the latter measures as an empty rect at
  // (0, 0), which would aim a drag at the corner of the window. The line is
  // syntax-highlighted, so a column can sit in any of its text nodes.
  async caretAt(sel, col) {
    return JSON.parse(
      await this.evalJs(`(() => {
        const el = document.querySelector(${JSON.stringify(sel)});
        if (!el) return 'null';
        const col = ${col == null ? 'null' : col};
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let acc = 0, node, last = null;
        while ((node = walk.nextNode())) {
          const len = node.textContent.length;
          if (col != null && col <= acc + len) break;
          acc += len;
          last = node;
        }
        const target = node || last;
        if (!target) return 'null';
        const offset = col == null ? target.textContent.length : col - acc;
        const r = document.createRange();
        r.setStart(target, offset); r.setEnd(target, offset);
        const b = r.getBoundingClientRect();
        return JSON.stringify({ x: b.left, y: b.top + b.height / 2 });
      })()`),
    );
  }

  // ---- counting ------------------------------------------------------------

  // Chromium's own instrumentation counters as a name → value map. Enabled on
  // first use rather than at connect(): the agent only accumulates
  // Recalc/Layout/Script durations *while it is enabled*, and instrumenting a
  // capture that never reads them would make the screenshots pay for it.
  // Enabling late costs nothing here because every reading is a difference.
  async metrics() {
    if (!this._perfEnabled) {
      await this.send('Performance.enable');
      this._perfEnabled = true;
    }
    const { metrics } = await this.send('Performance.getMetrics');
    return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
  }

  // Run `body` and report what it cost: its own return value, plus how far each
  // of `keys` moved while it ran. The counters are cumulative, so a phase is
  // only ever a difference across it — which is what every bench-*.sh reports
  // for its old/new pair.
  async measure(body, keys = BENCH_METRICS) {
    const before = await this.metrics();
    const value = await body();
    const after = await this.metrics();
    const delta = {};
    for (const k of keys) delta[k] = +((after[k] ?? 0) - (before[k] ?? 0)).toFixed(4);
    return { value, delta };
  }

  // ---- driving -------------------------------------------------------------

  async clickAt(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  // A point from centerOf/centerOfText/caretAt. `what` names it in the error a
  // missing element raises, so a capture that silently drifted says which
  // gesture lost its target.
  async click(point, what = 'a point') {
    if (!point) throw new Error(`nothing to click for ${what}`);
    await this.clickAt(point.x, point.y);
  }

  async clickSel(sel) {
    await this.click(await this.centerOf(sel), sel);
  }

  // Park the pointer somewhere without clicking, for a capture whose subject is
  // a :hover state. A bare mouseMoved rather than evalJs-ing a mouseover event,
  // for the same reason rightClickAt dispatches real buttons: only the browser's
  // own hit-testing puts an element into :hover.
  async hover(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  }

  // The same press/release pair with the right button, which is what makes
  // Chromium synthesize the `contextmenu` event a custom menu opens on — a
  // dispatchEvent from evalJs would open the menu too, but not through the
  // browser's own hit-testing.
  async rightClickAt(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', clickCount: 1 });
  }

  async rightClickSel(sel) {
    const point = await this.centerOf(sel);
    if (!point) throw new Error(`nothing to right-click for ${sel}`);
    await this.rightClickAt(point.x, point.y);
  }

  // press → n intermediate moves → release, as a human's pointer does it:
  // a scripted `Selection` call or a single jump wouldn't produce the mousemove
  // stream a drag-select or a resize handle listens to.
  async drag(from, to, { steps = 12, every = 16 } = {}) {
    if (!from || !to) throw new Error('drag needs both endpoints');
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1,
    });
    for (let i = 1; i <= steps; i++) {
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: from.x + ((to.x - from.x) * i) / steps,
        y: from.y + ((to.y - from.y) * i) / steps,
        button: 'left',
        buttons: 1,
      });
      await wait(every);
    }
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1,
    });
  }

  // `modifiers` is CDP's bitmask (1 alt, 2 ctrl, 4 meta, 8 shift). Without it a
  // chord arrives as the bare key, and a handler testing `e.ctrlKey` never runs.
  async press(key, code = key, windowsVirtualKeyCode = 0, modifiers = 0) {
    const base = { key, code, windowsVirtualKeyCode, modifiers };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  /** Ctrl+Enter (⌘+Enter is the same chord to every handler in the app). */
  pressModEnter() {
    return this.press('Enter', 'Enter', 13, 2);
  }

  pressEscape() {
    return this.press('Escape', 'Escape', 27);
  }

  insertText(text) {
    return this.send('Input.insertText', { text });
  }

  reload() {
    return this.send('Page.reload');
  }

  navigate(url) {
    return this.send('Page.navigate', { url });
  }

  // ---- capturing -----------------------------------------------------------

  // One frame, straight to disk. Stills are grabbed this way rather than fished
  // out of a screencast by timestamp: Chromium only emits a screencast frame
  // when something changed, so the nearest frame to a given moment can be
  // seconds off the state it is meant to show.
  async shot(file, { clip, beyondViewport = false } = {}) {
    const { data } = await this.send('Page.captureScreenshot', {
      format: 'png',
      ...(clip ? { clip, captureBeyondViewport: beyondViewport } : {}),
    });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }

  // Clip rect for captureScreenshot covering `sel` (with optional padding),
  // rounded out to whole pixels.
  async clipOf(sel, { pad = 0, scale = 1 } = {}) {
    const r = await this.rectOf(sel);
    if (!r) throw new Error(`no element to clip to: ${sel}`);
    return {
      x: Math.max(0, Math.floor(r.x - pad)),
      y: Math.max(0, Math.floor(r.y - pad)),
      width: Math.ceil(r.w + pad * 2),
      height: Math.ceil(r.h + pad * 2),
      scale,
    };
  }

  // Clip covering *all* of `selectors` at once, padded — for a widget and the
  // popover it portals somewhere else in the DOM, which have to end up in one
  // frame (and, for a gif, in the same frame every time).
  async clipOfAll(selectors, { pad = 12, scale = 1 } = {}) {
    const box = JSON.parse(
      await this.evalJs(`(() => {
        const rs = [...document.querySelectorAll(${JSON.stringify(selectors.join(', '))})]
          .map((el) => el.getBoundingClientRect());
        if (!rs.length) return 'null';
        const pad = ${pad};
        const x = Math.min(...rs.map((r) => r.left)) - pad;
        const y = Math.min(...rs.map((r) => r.top)) - pad;
        return JSON.stringify({ x: Math.max(0, x), y: Math.max(0, y),
          width: Math.max(...rs.map((r) => r.right)) - x + pad,
          height: Math.max(...rs.map((r) => r.bottom)) - y + pad });
      })()`),
    );
    if (!box) throw new Error(`nothing to clip to: ${selectors.join(', ')}`);
    return { ...box, scale };
  }

  // Clip from the page origin down to `sel`'s bottom-right corner (plus
  // `bottomPad`) — how the static harness pages frame themselves, where the
  // element is at the top-left and only its extent is in question. Pair with
  // `beyondViewport` so a harness taller than the window still comes out whole.
  async clipFromOrigin(sel, { bottomPad = 0, scale = 1 } = {}) {
    const r = await this.rectOf(sel);
    if (!r) throw new Error(`no element to clip to: ${sel}`);
    return { x: 0, y: 0, width: Math.ceil(r.x + r.w), height: Math.ceil(r.y + r.h + bottomPad), scale };
  }

  // Start Chromium's own screencast and buffer every frame in memory (all disk
  // I/O happens after the capture window closes, so writing doesn't perturb
  // what's being timed). Dense enough to resolve a ~200ms transition, which a
  // captureScreenshot loop is not.
  async screencast({ format = 'png', quality, everyNthFrame = 1 } = {}) {
    return Screencast.start(this, { format, quality, everyNthFrame });
  }

  close() {
    this.ws.close();
  }
}

class Screencast {
  constructor(page) {
    this.page = page;
    this.frames = []; // { t: ms on the Date.now() clock, buf: PNG }
  }

  static async start(page, { format, quality, everyNthFrame }) {
    const cast = new Screencast(page);
    cast.ext = format === 'jpeg' ? 'jpg' : 'png';
    cast._onMessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method !== 'Page.screencastFrame') return;
      const { data, sessionId, metadata } = msg.params;
      // metadata.timestamp is seconds on the same clock as Date.now(), so frame
      // times are directly comparable to a `Date.now()` taken at a click.
      cast.frames.push({ t: metadata.timestamp * 1000, buf: Buffer.from(data, 'base64') });
      page.send('Page.screencastFrameAck', { sessionId });
    };
    page.ws.addEventListener('message', cast._onMessage);
    await page.send('Page.startScreencast', {
      format,
      everyNthFrame,
      ...(quality == null ? {} : { quality }),
    });
    return cast;
  }

  async stop({ drain = 150 } = {}) {
    await this.page.send('Page.stopScreencast');
    this.page.ws.removeEventListener('message', this._onMessage);
    await wait(drain); // let any in-flight frame events land
    if (this.frames.length === 0) throw new Error('screencast produced no frames');
    return this.frames;
  }

  // The buffered frame closest to a wall-clock instant. Right for a moment
  // *inside* a transition, where frames are dense on both sides of it.
  nearest(t) {
    return this.frames.reduce((best, f) => (Math.abs(f.t - t) < Math.abs(best.t - t) ? f : best));
  }

  // The last frame at or before an instant — what was actually on screen then.
  // Right for a *held* state: the screencast only pushes a frame when something
  // is recomposited, so a state that is merely being held contributes one frame
  // and then nothing, and `nearest` to a moment late in the hold can land on
  // the *next* state's first frame instead.
  at(t) {
    return this.frames.filter((f) => f.t <= t).pop() ?? this.first();
  }

  first() {
    return this.frames[0];
  }

  last() {
    return this.frames[this.frames.length - 1];
  }

  // Write one buffered frame out as a still. `pick` is 'first', 'last', a
  // wall-clock instant (the nearest frame to it), or a frame chosen by the
  // caller — `cast.save(f, cast.at(t))` for a held state, per `at` above.
  save(file, pick) {
    const frame =
      pick === 'first' ? this.first()
      : pick === 'last' ? this.last()
      : typeof pick === 'number' ? this.nearest(pick)
      : pick;
    fs.writeFileSync(file, frame.buf);
    return file;
  }

  // Write every buffered frame to `dir` as 00000.png…, for ffmpeg to encode at
  // a fixed framerate. One-frame-per-capture: right when the frames arrived at
  // a steady rate over a short animation.
  write(dir, { prefix = '', pad = 5 } = {}) {
    this.frames.forEach((f, i) =>
      fs.writeFileSync(`${dir}/${prefix}${String(i).padStart(pad, '0')}.${this.ext}`, f.buf));
    return this.frames.length;
  }

  // The names `write()` gave the frames, in order — for handing ffmpeg a concat
  // list when the frames' real on-screen durations matter (they only arrive on
  // damage, so a fixed framerate would misrepresent the timing).
  names({ prefix = '', pad = 5 } = {}) {
    return this.frames.map((_, i) => `${prefix}${String(i).padStart(pad, '0')}.${this.ext}`);
  }

  // Seconds each frame was actually on screen; the last one gets `tail`.
  durations(tail = 0.6) {
    return this.frames.map((f, i) =>
      i + 1 < this.frames.length ? Math.max(0.016, (this.frames[i + 1].t - f.t) / 1000) : tail);
  }

  // Write frames resampled onto a fixed real-time axis (each tick takes the
  // latest frame at or before it). Chromium only emits a frame when something
  // changed, so writing them one-per-gif-frame would replay a 20-second
  // sequence in three; this makes the gif run at the speed the gestures
  // actually happened. `stepMs` is the gif's frame interval (125 = 8fps).
  resample(dir, stepMs) {
    const t0 = this.frames[0].t;
    const end = this.frames[this.frames.length - 1].t;
    let cursor = 0;
    let i = 0;
    for (let t = t0; t <= end; t += stepMs, i++) {
      while (cursor + 1 < this.frames.length && this.frames[cursor + 1].t <= t) cursor++;
      fs.writeFileSync(`${dir}/${String(i).padStart(5, '0')}.png`, this.frames[cursor].buf);
    }
    return i;
  }
}

// Connect to the Electron instance the calling script launched.
export async function connect({ port = process.env.CDP_PORT, tries = 40, every = 250, urlIncludes } = {}) {
  const target = await findPage(port, tries, every, urlIncludes);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const page = new Page(ws);
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  return page;
}

// connect → run the capture → close, with the failure handling every script had
// at its bottom (`main().catch(...)`, non-zero exit) in one place. Returns
// whatever the body returns.
export async function run(body, opts = {}) {
  let page;
  try {
    page = await connect(opts);
    const out = await body(page);
    page.close();
    return out;
  } catch (e) {
    console.error('ERR', e);
    page?.close();
    process.exit(1);
  }
}
