// The pointer ring for a capture that drives the REAL app (rather than one of
// the harness pages, which mount pointer-echo.tsx instead).
//
// Chromium's screencast doesn't composite the OS cursor, so a captured drag or
// click would otherwise be indistinguishable from any other way of getting
// there. This is not a drawn-on mouse: it echoes the real mousemove/mousedown
// events the capture script dispatches, so it sits wherever the pointer actually
// is and fills while the button is actually down. Injected by the capture with
// `page.evalJs(POINTER_ECHO)` — the app itself draws no such thing.
export const POINTER_ECHO = `(() => {
  const ring = document.createElement('div');
  ring.style.cssText =
    'position:fixed;z-index:99999;width:22px;height:22px;margin:-11px 0 0 -11px;' +
    'border:2px solid rgba(255,255,255,.9);border-radius:50%;pointer-events:none;' +
    'box-shadow:0 0 0 1px rgba(0,0,0,.5);transition:background .1s;display:none';
  document.body.appendChild(ring);
  addEventListener('mousemove', (e) => {
    ring.style.display = 'block';
    ring.style.left = e.clientX + 'px';
    ring.style.top = e.clientY + 'px';
  });
  addEventListener('mousedown', () => (ring.style.background = 'rgba(255,255,255,.6)'));
  addEventListener('mouseup', () => (ring.style.background = 'transparent'));
})(), null`;
