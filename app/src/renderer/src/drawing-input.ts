// Who owns the keyboard and the wheel while an Excalidraw editor is open:
// Excalidraw, not the app.
//
// The editor (drawing.tsx's DrawingModal) is a whole application of its own, and
// its keyboard map is nearly the same one: `r` is its rectangle tool, `d` its
// diamond, `f` its frame, Ctrl+scroll and Ctrl+=/-/0 zoom its canvas. So every
// chord the app also answers fires twice — Ctrl+scroll zoomed the window *and*
// the drawing in it, which moved everything at once and is what this is for.
//
// While the editor is up, the three places that hear a key or a wheel before it
// does stand down:
//   - the window's ctrl+wheel zoom — zoom-wheel.ts, which asks isDrawingOpen()
//   - the app's own shortkeys — drawing.tsx stops the event at `document`,
//     which is above Excalidraw's own (React) handler and below the window
//     every shortkey in the app is registered on
//   - Ctrl+=/-/0 — the main process's, intercepted in before-input-event before
//     the page ever sees them, so standing down there takes an explicit word
//     from here (enableZoom in src/main/index.ts)
//
// Escape is the exception throughout: it closes the editor.
//
// Kept in its own module rather than in drawing.tsx because zoom-wheel.ts asks
// the same question from the window's startup path (main.tsx), and must not
// pull the drawing UI into the entry chunk to do it.

let open = 0;

/** True while an Excalidraw editor is on screen. */
export function isDrawingOpen(): boolean {
  return open > 0;
}

/**
 * Hand the input over for as long as the editor is up; the returned callback
 * takes it back. Counted rather than a flag so the second of two editors (or
 * StrictMode's remount, whose setup runs before the first cleanup) can't hand
 * it back while one is still open.
 */
export function holdDrawingInput(): () => void {
  if (++open === 1) window.api.suspendZoom(true);
  return () => {
    if (--open === 0) window.api.suspendZoom(false);
  };
}
