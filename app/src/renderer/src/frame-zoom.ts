import { useEffect, useState } from 'react';

// The zoom of a page the window *frames*, which is a Live Revision's running
// application (LiveRevisionWindow.tsx), as a level of its own, separate from the
// zoom Greenhouse's own windows are at.
//
// The gesture arrives from the main process rather than from this document: the
// revision is a cross-origin iframe, so once the pointer and the focus are
// inside it neither ctrl+wheel nor Ctrl+=/- reaches the page around it. Main
// hears both and sends the step (framedZoom in src/main/index.ts).
//
// It is applied as a CSS scale on the frame, with the frame's box widened by the
// inverse (preview-modal.tsx), so the framed page lays out against the viewport
// that scale implies and reflows the way it would under a browser's zoom instead
// of being magnified as a picture. The level curve is Chromium's own, a factor of
// 1.2 per level, so a step here moves as far as the same step does anywhere else
// in the app.

/** How far the framed page may be zoomed, mirroring the window clamp in main. */
const MIN_LEVEL = -8;
const MAX_LEVEL = 9;

/** Where a step, or a reset, leaves a level. */
function steppedLevel(level: number, delta: number | null): number {
  if (delta === null) return 0;
  return Math.max(MIN_LEVEL, Math.min(MAX_LEVEL, level + delta));
}

/** The zoom factor a level means, the way Chromium reads one. */
function levelFactor(level: number): number {
  return 1.2 ** level;
}

// Whatever this window's own zoom is, divided out, so the framed page starts at a
// true 100% and stays there while the app around it is zoomed. Chromium keys a
// zoom level on a URL's host, and the packaged app's windows are file:// URLs
// with no host: each of them was measured to keep a zoom of its own in Electron
// 42, so there the division is over a factor of 1. It earns its keep where the
// windows do share a host, which is a development checkout, whose every window
// comes from one dev-server origin. It costs one multiplication to be right in
// both.
function windowFactor(): number {
  const factor = window.api.zoomFactor();
  return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

/**
 * The CSS scale to frame a page at: its own zoom level, in this window's pixels.
 * Starts at 100% and moves only on the steps main sends.
 */
export function useFrameZoom(): number {
  const [level, setLevel] = useState(0);
  useEffect(() => window.api.onFrameZoom((delta) => setLevel((l) => steppedLevel(l, delta))), []);
  // Chromium fires a resize on a zoom change, which is the moment the window's
  // own factor has moved under us and the scale has to be recomputed to leave
  // the framed page where it is.
  const [factor, setFactor] = useState(windowFactor);
  useEffect(() => {
    const onResize = (): void => setFactor(windowFactor());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return levelFactor(level) / factor;
}
