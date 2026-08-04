// React entry for the mouse-navigation harness (harness-image-nav.html /
// screenshot-image-nav.sh): the two arrow buttons flanking the enlarged image's
// "X / N" counter. Mounts the REAL Markdown component
// (src/renderer/src/markdown.tsx) and through it the REAL ImageModal
// (src/renderer/src/ImageModal.tsx) — the buttons, their disabled ends and the
// stepping are production code, not a reproduction.
//
// Three images, like harness-image-flip.tsx: enough to show the middle state
// where both buttons are live, and both ends where one is disabled. Adds the
// shared PointerEcho ring (lib/pointer-echo.tsx) because this interaction *is*
// the pointer — a capture with no visible cursor wouldn't show which button was
// clicked.
//
// Rendered inside <React.StrictMode>, matching how the real app mounts
// (main.tsx) — see harness-image-flip.tsx's note on why that's load-bearing for
// the FLIP this harness also plays.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../src/renderer/src/markdown';
import { PointerEcho } from './lib/pointer-echo';

function svgDataUrl(w: number, h: number, color: string, label: string): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<rect width="${w}" height="${h}" fill="${color}"/>` +
    `<text x="50%" y="50%" font-family="sans-serif" font-size="42" fill="#fff" ` +
    `text-anchor="middle" dominant-baseline="middle">${label}</text></svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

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
          <span className="msg-card-time">Aug 4 12:18</span>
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
