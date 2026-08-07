#!/usr/bin/env bash
# Per-keystroke cost of the conversation composer (RequestDetail.tsx's reply box
# + composer-draft.ts) — what "typing got slower once the draft was stored"
# is actually worth, in milliseconds.
#
# It drives the REAL RequestDetail (the same harness the composer-draft
# screenshot uses, scripts/harness-composer-draft.tsx, padded out to a realistic
# thread with ?messages=) and types into the real rich editor with
# document.execCommand('insertText'), so every keystroke goes through the actual
# onInput → editorToMarkdown → setAnswer → save path a human's does, one
# keystroke per frame, and reports the main-thread time (Chromium's own
# TaskDuration) each keystroke costs — React renders after the input event
# returns, so timing the event alone misses most of it.
#
# Two phases, back to back in one process rather than across two builds:
#   eager      a localStorage write per keystroke — the shape the draft was
#              first stored in (an input listener reproduces it here)
#   debounced  the code as it stands, where a keystroke only touches an
#              in-memory map and the store is written on a timer
#
# Usage: scripts/bench-composer-typing.sh [keystrokes]   (needs `bun install`;
# MESSAGES=<n> sets the thread length, default 60)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

KEYS="${1:-300}"

harness_setup bench-composer-typing 1000x700
harness_bundle scripts/harness-composer-draft.tsx
harness_start "$(pwd)/scripts/harness-composer-draft.html"

CDP_PORT="$PORT" KEYS="$KEYS" MESSAGES="${MESSAGES:-60}" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const KEYS = Number(process.env.KEYS);

await run(async (page) => {
  await page.navigate(
    `file://${process.cwd()}/scripts/harness-composer-draft.html?messages=${process.env.MESSAGES}`,
  );
  await page.wait(900);
  await page.waitFor(`!!document.querySelector('.convo-composer .rich-input')`, {
    what: 'the conversation composer',
  });
  await page.evalJs(`(() => { localStorage.clear(); return true })()`);
  await page.clickSel('.convo-composer .rich-input');
  console.log('thread:', await page.evalJs(
    `document.querySelectorAll('.convo-timeline *').length + ' nodes'`));

  // The eager write, added and removed around a phase: the same setItem per
  // keystroke the first version of composer-draft.ts did from onChange.
  await page.evalJs(`(() => {
    const el = document.querySelector('.convo-composer .rich-input');
    const write = () => localStorage.setItem('composerDraft:t1', el.textContent);
    window.__eager = (on) =>
      on ? el.addEventListener('input', write) : el.removeEventListener('input', write);
    return true })()`);

  const phase = async (eager, n) => {
    await page.evalJs(`(() => { window.__eager(${eager}); return true })()`);
    const { value, delta } = await page.measure(() => page.evalJs(`(async () => {
      const el = document.querySelector('.convo-composer .rich-input');
      el.focus();
      const sel = window.getSelection();
      const r = document.createRange();
      r.selectNodeContents(el); r.collapse(false);
      sel.removeAllRanges(); sel.addRange(r);
      // A frame between keystrokes: a human types into frames, and a tight loop
      // would let React coalesce the renders that are the cost being measured.
      const frame = () => new Promise((res) => requestAnimationFrame(() => res()));
      let busy = 0;
      for (let i = 0; i < ${n}; i++) {
        const t0 = performance.now();
        document.execCommand('insertText', false, 'x');
        busy += performance.now() - t0;
        await frame();
      }
      return busy / ${n};
    })()`));
    await page.evalJs(`(() => { window.__eager(false); return true })()`);
    // TaskDuration is the honest headline: React 18 renders the update after
    // the input event returns, so the time inside execCommand (msInEvent) is
    // only the part of a keystroke the editor itself costs.
    return {
      msPerKeystroke: +((delta.TaskDuration * 1000) / n).toFixed(3),
      msInEvent: +Number(value).toFixed(3),
      ...delta,
    };
  };

  const clear = () => page.evalJs(`(() => {
    const el = document.querySelector('.convo-composer .rich-input');
    el.innerHTML = ''; el.dispatchEvent(new InputEvent('input', {bubbles: true})); return true })()`);

  await phase(true, 50); // warm-up: JIT and the first layout, thrown away
  await clear();
  await page.wait(300);

  const eager = await phase(true, KEYS);
  await clear();
  await page.wait(300);
  const debounced = await phase(false, KEYS);

  console.log(JSON.stringify({ keystrokes: KEYS, eager, debounced }, null, 2));
});
EOF
