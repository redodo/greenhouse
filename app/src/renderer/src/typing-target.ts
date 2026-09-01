// True while the event's target is a text field/editable region — used by every
// global key handler to stand down there, either in favor of the browser's own
// native behavior (word navigation/selection, Ctrl+A) or simply so a bare-letter
// shortcut (j/k, u) doesn't fire while the letter is being typed.
// The `closest` half is what Chromium's `isContentEditable` already answers, so
// it changes nothing in the app — jsdom implements neither `contenteditable` nor
// that property, and without it a component test cannot show a shortcut standing
// down inside the rich editor (ConversationComposer.test.tsx's `\` key).
export function isTypingTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
  return el.isContentEditable || !!el.closest?.('[contenteditable="true"]');
}
