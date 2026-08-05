// Ctrl+scroll zoom, mirroring the existing Ctrl+=/Ctrl+- shortcuts
// (main/index.ts's enableZoom). Chromium only auto-intercepts ctrl+wheel as
// zoom on some platforms, so we handle it explicitly here and forward a step
// to the main process, which owns the actual webContents zoom level.

import { isDrawingOpen } from './drawing-input';

// A mouse notch reports deltaY ~100 per click; scale so one notch matches the
// keyboard shortcut's 0.5 zoom-level step. Touchpad ctrl+pinch reports much
// smaller per-event deltas, so it zooms proportionally smoother instead of in
// discrete jumps.
const ZOOM_PER_DELTA_PIXEL = 0.5 / 100;

export function installZoomWheel(): void {
  window.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      // Still prevented while a drawing is open, so Chromium's own ctrl+wheel
      // zoom can't take the gesture over the editor's chrome either — but the
      // window doesn't move: the front-most surface zooms its own canvas on
      // this gesture, and doing both zoomed everything twice (drawing-input.ts).
      e.preventDefault();
      if (isDrawingOpen()) return;
      window.api.zoomBy(-e.deltaY * ZOOM_PER_DELTA_PIXEL);
    },
    { passive: false, capture: true },
  );
}
