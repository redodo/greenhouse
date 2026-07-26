// React entry for the side-sheet resize benchmark (bench-sheet-resize.html /
// bench-sheet-resize.sh). Mounts the REAL sheet stack (src/renderer/src/
// sheet-stack.tsx → FileSheet.tsx → CodeView.tsx) with a file sheet open on a
// ~2000-line file, over a synthetic review-sized diff built from the real
// `.lines` markup — so dragging the sheet's left edge runs the production drag
// handler (sheets.tsx's useSheetWidth) against production CSS, not a port of it.
//
// window.__runPhase(name) drives the same drag sweep two ways:
//   old — the pre-fix pattern, reimplemented here: write --sheet-w on <html>
//         per mousemove. A custom property is inherited, so writing it on the
//         root marks every node in the document dirty — the whole diff behind
//         the scrim included — and all of it is recalculated to resize one
//         fixed-position panel.
//   new — the production path: real mouse events on the real handle, so
//         sheets.tsx decides what to write where (an inline width on the
//         panels, which nothing inherits).
//   scrim-var — the middle option, kept because it's the one worth ruling out:
//         the property on the scrim instead of the root still dirties the
//         sheets' own subtrees, and a sheet holding a whole file is most of the
//         nodes that matter.
import React from 'react';
import { createRoot } from 'react-dom/client';
import SheetStack from '../src/renderer/src/sheet-stack';

const PROJECT_ID = 'greenhouse';
const FILE_PATH = 'src/renderer/src/ReviewView.tsx';

// A file the size of this repo's biggest renderer module, generated rather than
// read (the harness is a static page with no fs) — same shape of content, so the
// real highlighter and the real `.lines` table do a realistic amount of work.
function bigFile(lines: number): string {
  const out: string[] = ['import React from "react";', ''];
  for (let i = 0; out.length < lines; i++) {
    out.push(
      `// section ${i}: what this part of the review view is responsible for`,
      `export function useThing${i}(taskId: string, opts: { deep?: boolean } = {}): string {`,
      `  const [state, setState] = React.useState<string | null>(null);`,
      `  React.useEffect(() => {`,
      `    let live = true;`,
      `    void window.api.getTask(taskId).then((t) => live && setState(t?.title ?? "untitled ${i}"));`,
      `    return () => { live = false; };`,
      `  }, [taskId, opts.deep]);`,
      `  return state ?? "loading section ${i} of the review view";`,
      `}`,
      '',
    );
  }
  return out.slice(0, lines).join('\n');
}

const FILE = bigFile(2000);

(
  window as unknown as {
    api: Record<string, unknown>;
  }
).api = {
  readCodebaseFile: async (_projectId: string, path: string) => ({
    path,
    size: FILE.length,
    truncated: false,
    binary: false,
    content: FILE,
  }),
  listCodebaseRevisions: async () => ({ branches: ['main'], currentBranch: 'main' }),
  getTask: async () => null,
};

// The diff the reviewer had open behind the sheet: real `.lines` markup (the
// same tables ReviewView renders), sized like a genuinely large review.
function buildBackdrop(files: number, linesPerFile: number): void {
  const body = document.getElementById('backdrop');
  if (!body) return;
  const parts: string[] = [];
  for (let f = 0; f < files; f++) {
    parts.push(`<div class="file"><div class="file-head">src/renderer/src/file_${f}.tsx</div>`);
    parts.push('<table class="lines"><tbody>');
    for (let l = 1; l <= linesPerFile; l++) {
      const cls = l % 7 === 0 ? 'row add' : l % 11 === 0 ? 'row del' : 'row';
      parts.push(
        `<tr class="${cls}" data-ln="${l}"><td class="ln">${l}</td><td class="code"><div class="cell">` +
          `<span class="sign">${l % 7 === 0 ? '+' : ' '}</span>` +
          `<span class="linetext"><span class="hljs-keyword">const</span> ` +
          `<span class="hljs-title">value${l}</span> = <span class="hljs-string">"row ${l}"</span>;` +
          `</span></div></td></tr>`,
      );
    }
    parts.push('</tbody></table></div>');
  }
  body.innerHTML = parts.join('');
}

buildBackdrop(30, 140);
(window as unknown as { __domCount: number }).__domCount = document.querySelectorAll('*').length;

const renderMarkdown = (text: string): React.ReactNode => text;

function Harness(): React.ReactElement {
  return (
    <SheetStack
      initial={{ kind: 'file', target: { kind: 'repo', projectId: PROJECT_ID, path: FILE_PATH, revision: null } }}
      renderMarkdown={renderMarkdown}
      onClose={() => {}}
    />
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(<Harness />);

// ---- the drag ---------------------------------------------------------------

type Timing = { wallMs: number; frames: number; avgFrameMs: number; maxFrameMs: number };

const STEPS = 32;
// px of travel, as a *narrowing* sweep and back: the width is clamped to
// window.innerWidth - 120, so dragging the other way would spend the sweep
// pinned at the clamp and measure nothing.
const SPAN = 340;
const offsetAt = (i: number): number => Math.round(Math.sin((i / STEPS) * Math.PI) * SPAN);

// One drag, driven frame by frame (a mouse moving at ~60Hz over ~0.5s) by
// `move`, which is what each phase varies. Returns per-frame timings, since
// "the drag is slow" is exactly a frame-interval problem.
async function sweep(move: (i: number) => void): Promise<Timing> {
  const frameTimes: number[] = [];
  let last = performance.now();
  const t0 = last;
  for (let i = 1; i <= STEPS; i++) {
    move(i);
    await new Promise((res) => requestAnimationFrame(() => res(null)));
    const now = performance.now();
    frameTimes.push(now - last);
    last = now;
  }
  await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res(null))));
  return {
    wallMs: +(performance.now() - t0).toFixed(1),
    frames: frameTimes.length,
    avgFrameMs: +(frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length).toFixed(2),
    maxFrameMs: +Math.max(...frameTimes).toFixed(2),
  };
}

function handleEl(): HTMLElement {
  const handle = document.querySelector<HTMLElement>('.sheet-resizer');
  if (!handle) throw new Error('no .sheet-resizer — is a sheet open?');
  return handle;
}

// The production path: real mousedown/mousemove/mouseup on the real handle, so
// sheets.tsx's own handler decides what gets written where.
async function realDrag(): Promise<Timing> {
  const handle = handleEl();
  const r = handle.getBoundingClientRect();
  const x0 = Math.round(r.left + r.width / 2);
  const y = Math.round(r.top + 200);
  const ev = (type: string, x: number): MouseEvent =>
    new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true });
  handle.dispatchEvent(ev('mousedown', x0));
  const widths: number[] = [];
  const panel = document.querySelector<HTMLElement>('.sheet-panel')!;
  const t = await sweep((i) => {
    window.dispatchEvent(ev('mousemove', x0 + offsetAt(i)));
    widths.push(Math.round(panel.getBoundingClientRect().width));
  });
  window.dispatchEvent(ev('mouseup', x0));
  (window as unknown as { __widths: number[] }).__widths = widths;
  return t;
}

// The pre-fix pattern: the width written as an inherited custom property on the
// document root, once per mousemove.
async function rootVarDrag(): Promise<Timing> {
  const panel = document.querySelector<HTMLElement>('.sheet-panel')!;
  const start = panel.getBoundingClientRect().width;
  const widths: number[] = [];
  const t = await sweep((i) => {
    document.documentElement.style.setProperty('--sheet-w', `${Math.round(start - offsetAt(i))}px`);
    widths.push(Math.round(panel.getBoundingClientRect().width));
  });
  (window as unknown as { __widths: number[] }).__widths = widths;
  document.documentElement.style.removeProperty('--sheet-w');
  return t;
}

// The middle option: the width written as a custom property on the scrim —
// dirties only the sheets' own subtrees, not the document.
async function scrimVarDrag(): Promise<Timing> {
  const panel = document.querySelector<HTMLElement>('.sheet-panel')!;
  const scrim = document.querySelector<HTMLElement>('.sheet-scrim')!;
  const start = panel.getBoundingClientRect().width;
  const widths: number[] = [];
  const t = await sweep((i) => {
    scrim.style.setProperty('--sheet-w', `${Math.round(start - offsetAt(i))}px`);
    widths.push(Math.round(panel.getBoundingClientRect().width));
  });
  (window as unknown as { __widths: number[] }).__widths = widths;
  scrim.style.removeProperty('--sheet-w');
  return t;
}

// ---- the live demo ----------------------------------------------------------

// Served by `bench-sheet-resize.sh --serve`, where the point is to feel the drag
// rather than count it. The checkbox puts the width back the way it used to be
// written: the panel reads it from --sheet-w again (the stylesheet rule in the
// html), and the production handler's inline write is mirrored onto the document
// root per move — same geometry, same handler, the old invalidation.
const oldMechanism = document.getElementById('old-mechanism') as HTMLInputElement | null;
if (oldMechanism) {
  const sync = (): void => {
    document.body.classList.toggle('bench-var-width', oldMechanism.checked);
    const panel = document.querySelector<HTMLElement>('.sheet-panel');
    if (oldMechanism.checked && panel) {
      document.documentElement.style.setProperty('--sheet-w', panel.style.width || '800px');
    } else {
      document.documentElement.style.removeProperty('--sheet-w');
    }
  };
  oldMechanism.addEventListener('change', sync);
  window.addEventListener('mousemove', () => {
    if (!oldMechanism.checked) return;
    const panel = document.querySelector<HTMLElement>('.sheet-panel');
    if (panel?.style.width) document.documentElement.style.setProperty('--sheet-w', panel.style.width);
  });
}

// ---- the measured phases ----------------------------------------------------

(window as unknown as { __runPhase: (which: string) => Promise<unknown> }).__runPhase = async (which) => {
  // Leave nothing behind from the previous phase — the two custom-property
  // phases would otherwise keep overriding the inline width the real one writes.
  document.documentElement.style.removeProperty('--sheet-w');
  document.querySelector<HTMLElement>('.sheet-scrim')?.style.removeProperty('--sheet-w');
  // The two custom-property phases need the panel to read its width from that
  // property again, which production no longer does.
  document.body.classList.toggle('bench-var-width', which === 'old' || which === 'scrim-var');
  await new Promise((res) => requestAnimationFrame(() => res(null)));
  if (which === 'old') return rootVarDrag();
  if (which === 'scrim-var') return scrimVarDrag();
  return realDrag();
};
(window as unknown as { __ready: boolean }).__ready = true;
