// True while the event's target is a text field/editable region — used by every
// global key handler to stand down there, either in favor of the browser's own
// native behavior (word navigation/selection, Ctrl+A) or simply so a bare-letter
// shortcut (j/k, u) doesn't fire while the letter is being typed.
export function isTypingTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}
