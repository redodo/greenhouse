// Suppresses the browser's default Ctrl/⌘-A "select all" outside text fields.
// There's no app-wide "select all" concept here, so left unhandled it just
// highlights arbitrary page chrome (sidebar labels, buttons, etc) instead of
// doing anything useful — installed once per window, alongside the other
// global key/wheel guards (touchpad-scroll.ts, zoom-wheel.ts).
function isTypingTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

export function installSelectAllGuard(): void {
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 'a') return;
    if (!isTypingTarget(e)) e.preventDefault();
  });
}
