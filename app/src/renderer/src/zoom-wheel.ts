// Ctrl+scroll zoom, mirroring the existing Ctrl+=/Ctrl+- shortcuts
// (main/index.ts's enableZoom). Chromium only auto-intercepts ctrl+wheel as
// zoom on some platforms, so we handle it explicitly here and forward a step
// to the main process, which owns the actual webContents zoom level.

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
      e.preventDefault();
      window.api.zoomBy(-e.deltaY * ZOOM_PER_DELTA_PIXEL);
    },
    { passive: false, capture: true },
  );
}
