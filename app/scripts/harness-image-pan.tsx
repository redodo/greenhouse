// React entry for the drag-to-pan harness (harness-image-pan.html /
// screenshot-image-pan.sh). Like harness-image-flip.tsx it mounts the REAL
// Markdown component (src/renderer/src/markdown.tsx) and through it the REAL
// ImageModal (src/renderer/src/ImageModal.tsx) — the wheel-zoom, the drag, the
// clamp and the cursor are all production code, not a port. What differs is the
// image and the two capture affordances below.
//
// The image is a coordinate grid rather than a mock screenshot: panning is only
// legible if you can tell *which part* of the image you ended up over, and a
// grid says that exactly (cell A1 is the top-left corner, E5 the bottom-right).
//
// Rendered inside <React.StrictMode>, matching how the real app mounts
// (main.tsx) — see harness-image-flip.tsx's note on why that's load-bearing for
// the FLIP this harness also plays.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../src/renderer/src/markdown';

const COLS = ['A', 'B', 'C', 'D', 'E'];
const CELL = 192; // 5 x 192 = 960 wide, 3 x 192 = 576 tall

// A 960x576 grid of labelled cells with fine rules and small type — detail that
// only resolves once zoomed, so a pan visibly lands somewhere specific.
function gridDataUrl(): string {
  const w = COLS.length * CELL;
  const h = 3 * CELL;
  const cells = COLS.flatMap((col, x) =>
    [1, 2, 3].map((row) => {
      const cx = x * CELL + CELL / 2;
      const cy = (row - 1) * CELL + CELL / 2;
      const shade = (x + row) % 2 === 0 ? '#eef2f7' : '#dfe6ef';
      return (
        `<rect x="${x * CELL}" y="${(row - 1) * CELL}" width="${CELL}" height="${CELL}" fill="${shade}"/>` +
        `<text x="${cx}" y="${cy}" font-family="sans-serif" font-size="34" fill="#2b3a4a" ` +
        `text-anchor="middle" dominant-baseline="middle">${col}${row}</text>` +
        // ASCII only: btoa() encodes Latin-1 bytes, which the SVG parser then
        // reads back as UTF-8 — anything above 0x7f decodes to a parse error and
        // a broken image.
        `<text x="${cx}" y="${cy + 34}" font-family="sans-serif" font-size="11" fill="#5c6b7a" ` +
        `text-anchor="middle" dominant-baseline="middle">x ${x * CELL} / y ${(row - 1) * CELL}</text>`
      );
    }),
  );
  const rules = [
    ...COLS.map((_, x) => `<line x1="${x * CELL}" y1="0" x2="${x * CELL}" y2="${h}"/>`),
    ...[1, 2, 3].map((row) => `<line x1="0" y1="${row * CELL}" x2="${w}" y2="${row * CELL}"/>`),
  ].join('');
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    cells.join('') +
    `<g stroke="#9fb0c0" stroke-width="1">${rules}</g>` +
    `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" fill="none" stroke="#7d8fa1"/></svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

const source =
  `Attached the grid I was measuring against — enlarge it, scroll to zoom, then drag:\n\n` +
  `![grid](${gridDataUrl()})\n`;

// Chromium's screencast doesn't composite the OS cursor, so a captured drag
// would otherwise be indistinguishable from any other way of moving the image.
// This ring is not a drawn-on mouse: it's this harness echoing the real
// mousemove/mousedown events the capture script dispatches, so it sits wherever
// the pointer actually is and fills while the button is actually down. It exists
// only here — the app itself draws no such thing.
function PointerEcho(): React.ReactElement | null {
  const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
  const [down, setDown] = React.useState(false);
  React.useEffect(() => {
    const move = (e: MouseEvent): void => setAt({ x: e.clientX, y: e.clientY });
    const press = (): void => setDown(true);
    const release = (): void => setDown(false);
    window.addEventListener('mousemove', move);
    window.addEventListener('mousedown', press);
    window.addEventListener('mouseup', release);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mousedown', press);
      window.removeEventListener('mouseup', release);
    };
  }, []);
  if (!at) return null;
  return (
    <div
      style={{
        position: 'fixed',
        left: at.x - 13,
        top: at.y - 13,
        width: 26,
        height: 26,
        borderRadius: '50%',
        border: `2px solid ${down ? '#ffd54f' : 'rgba(255,255,255,0.85)'}`,
        background: down ? 'rgba(255,213,79,0.35)' : 'transparent',
        boxShadow: '0 0 0 1px rgba(0,0,0,0.45)',
        pointerEvents: 'none',
        zIndex: 200, // over .img-modal-backdrop (z-index 60)
      }}
    />
  );
}

function Harness(): React.ReactElement {
  return (
    <div className="harness">
      <div className="msg-card agent">
        <div className="msg-card-head">
          <span className="msg-card-who agent">Agent</span>
          <span className="msg-card-kind">replied</span>
          <span className="msg-card-time">Jul 26 11:04</span>
        </div>
        <div className="msg-card-body msg-md">
          <Markdown source={source} />
        </div>
      </div>
      <PointerEcho />
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <React.StrictMode>
    <Harness />
  </React.StrictMode>,
);
