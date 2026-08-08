// Ctrl+scroll zoom, mirroring the existing Ctrl+=/Ctrl+- shortcuts
// (main/index.ts's enableZoom). Chromium only auto-intercepts ctrl+wheel as
// zoom on some platforms, so we handle it explicitly here and forward a step
// to the main process, which owns the actual webContents zoom level.
//
// A touchpad **pinch** is left alone, because it is a different kind of zoom and
// Chromium already implements it (enableZoom's setVisualZoomLevelLimits): a
// compositor scale over the visual viewport, magnifying the rendered pixels and
// letting you pan around them, with no reflow and nothing persisted. Chromium
// delivers a pinch to the page as a stream of synthetic ctrl+wheel events first,
// and consuming one is precisely how a page cancels that zoom, which this
// handler did for every pinch: a spread wide enough to magnify 2.4x came out as
// a 1.08x layout zoom instead (both measured, by
// scripts/screenshot-pinch-zoom.sh). So a pinch goes through untouched now, and
// the wheel zoom below stays for the mouse and for a ctrl-held touchpad scroll.

import { isDrawingOpen } from './drawing-input';
import { isPinch } from './wheel-device';

// A mouse notch reports deltaY ~100 per click; scale so one notch matches the
// keyboard shortcut's 0.5 zoom-level step. A touchpad scroll reports much
// smaller per-event deltas, so it zooms proportionally smoother instead of in
// discrete jumps.
const ZOOM_PER_DELTA_PIXEL = 0.5 / 100;

export function installZoomWheel(): void {
  window.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      if (isDrawingOpen()) {
        // Still prevented while a drawing is open, so neither Chromium's own
        // ctrl+wheel zoom nor its pinch zoom can take the gesture over the
        // editor's chrome. The window itself stays put: the front-most surface
        // zooms its own canvas on this gesture, and doing both zoomed
        // everything twice (drawing-input.ts).
        e.preventDefault();
        return;
      }
      // A pinch: let Chromium magnify the window itself (see above).
      if (isPinch(e)) return;
      e.preventDefault();
      window.api.zoomBy(-e.deltaY * ZOOM_PER_DELTA_PIXEL);
    },
    { passive: false, capture: true },
  );
}
