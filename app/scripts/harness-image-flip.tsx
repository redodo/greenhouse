// React entry for the click-to-enlarge FLIP transition harness
// (harness-image-flip.html / screenshot-image-flip.sh). Mounts the REAL
// Markdown component (src/renderer/src/markdown.tsx), which mounts the REAL
// ImageModal (src/renderer/src/ImageModal.tsx) — not a reimplementation —
// inside a single sample .msg-card, so the click → FLIP-enlarge interaction
// can be driven and captured without a live orchestrator + task. Bundled
// standalone by screenshot-image-flip.sh via esbuild (this file is never
// wired into the app's own electron-vite build).
//
// Rendered inside <React.StrictMode>, matching how the real app mounts
// (main.tsx). This is load-bearing, not decorative: StrictMode double-invokes
// layout effects in a dev build, and an earlier transition-toggle FLIP relied
// on rAF/paint ordering that survived a single invocation but snapped open
// under the doubled one — so a harness without StrictMode captured a clean
// animation the actual app never played. Keep this wrapper.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../src/renderer/src/markdown';

function svgDataUrl(w: number, h: number, color: string, label: string): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<rect width="${w}" height="${h}" fill="${color}"/>` +
    `<text x="50%" y="50%" font-family="sans-serif" font-size="42" fill="#fff" ` +
    `text-anchor="middle" dominant-baseline="middle">${label}</text></svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

// Three images, so the harness covers both interactions ImageModal has: the
// click-to-enlarge FLIP, and stepping between a message's images with ←/→
// (which needs siblings to step to, and distinguishable ones to see it happen).
const shots = [
  svgDataUrl(960, 540, '#3b6ea5', '1 - empty state'),
  svgDataUrl(960, 540, '#2f7d5f', '2 - one request'),
  svgDataUrl(720, 540, '#8a5a2b', '3 - review view'),
];
const source =
  `Here's the updated empty state, with a request and the review view after it:\n\n` +
  shots.map((img) => `![screenshot](${img})`).join('\n') +
  '\n';

function Harness(): React.ReactElement {
  return (
    <div className="harness">
      <div className="msg-card agent">
        <div className="msg-card-head">
          <span className="msg-card-who agent">Agent</span>
          <span className="msg-card-kind">replied</span>
          <span className="msg-card-time">Jul 21 14:31</span>
        </div>
        <div className="msg-card-body msg-md">
          <Markdown source={source} />
        </div>
      </div>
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
