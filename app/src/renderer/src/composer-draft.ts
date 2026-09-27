// What the human has typed into a request's conversation composer but not sent
// yet, kept per request so it survives everything that unmounts the pane:
// clicking another request in the sidebar, switching tabs, closing the popout
// window, quitting the app. Without it the box is plain `useState('')` and a
// couple of paragraphs go with the unmount.
//
// localStorage rather than the task row, same call as the sidebar width and the
// review's collapsed files (App.tsx, ReviewView.tsx): an unsent draft is local
// to this machine's UI, never reaches the agent, and a write per keystroke
// shouldn't be an IPC round-trip. The attachment strip is saved in the same
// text, as trailing Markdown lines naming files already in the attachments
// store (ConversationComposer.tsx), so a draft holds URLs and never file bytes.
//
// Nothing storage-shaped happens on the keystroke itself. An edit only lands in
// the module-level `pending` map (a Map.set, which is what makes the write
// unmeasurable next to the re-render a keystroke already costs); the actual
// localStorage write is coalesced onto a timer, and forced out at every moment
// the text could otherwise be lost — the pane unmounting, the window going away.
// A draft is only ever read back through loadComposerDraft, which consults
// `pending` first, so a debounced write is never a stale read.

const PREFIX = 'composerDraft:';
const FLUSH_MS = 500;

const key = (taskId: string): string => `${PREFIX}${taskId}`;

// taskId -> text not yet written to localStorage.
const pending = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | null = null;

function write(taskId: string, text: string): void {
  try {
    // Empty removes the entry rather than storing '': the draft of a request
    // that was sent, cleared or deleted shouldn't outlive it as a key.
    if (text) localStorage.setItem(key(taskId), text);
    else localStorage.removeItem(key(taskId));
  } catch {
    /* quota or a disabled store: the draft just isn't remembered */
  }
}

/** Write every edit made since the last flush out to localStorage. */
export function flushComposerDrafts(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  for (const [taskId, text] of pending) write(taskId, text);
  pending.clear();
}

export function loadComposerDraft(taskId: string): string {
  const unwritten = pending.get(taskId);
  if (unwritten !== undefined) return unwritten;
  try {
    return localStorage.getItem(key(taskId)) ?? '';
  } catch {
    return '';
  }
}

export function saveComposerDraft(taskId: string, text: string): void {
  pending.set(taskId, text);
  // Clearing (sent, or the request deleted) isn't on the typing path and wants
  // to be durable at once — a debounced removal could be dropped by a quit and
  // reappear under an empty box.
  if (!text) {
    flushComposerDrafts();
    return;
  }
  if (!timer) timer = setTimeout(flushComposerDrafts, FLUSH_MS);
}

// The window going away is the last chance to write: 'pagehide' covers the
// renderer being torn down (closing the popout, quitting), 'visibilitychange'
// the window merely being hidden, which on some quits is all that fires.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushComposerDrafts);
  window.addEventListener('beforeunload', flushComposerDrafts);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushComposerDrafts();
  });
}
