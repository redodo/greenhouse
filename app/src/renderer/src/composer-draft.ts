// What the human has typed into a request's conversation composer but not sent
// yet, kept per request so it survives everything that unmounts the pane:
// clicking another request in the sidebar, switching tabs, closing the popout
// window, quitting the app. Without it the box is plain `useState('')` and a
// couple of paragraphs go with the unmount.
//
// localStorage rather than the task row, same call as the sidebar width and the
// review's collapsed files (App.tsx, ReviewView.tsx): an unsent draft is local
// to this machine's UI, never reaches the agent, and a write per keystroke
// shouldn't be an IPC round-trip. Text only: the attachment strip's pasted
// images aren't part of this.

const PREFIX = 'composerDraft:';

const key = (taskId: string): string => `${PREFIX}${taskId}`;

export function loadComposerDraft(taskId: string): string {
  try {
    return localStorage.getItem(key(taskId)) ?? '';
  } catch {
    return '';
  }
}

// Empty removes the entry rather than storing '': the draft of a request that
// was sent, cleared or deleted shouldn't outlive it as a key.
export function saveComposerDraft(taskId: string, text: string): void {
  try {
    if (text) localStorage.setItem(key(taskId), text);
    else localStorage.removeItem(key(taskId));
  } catch {
    /* quota or a disabled store: the draft just isn't remembered */
  }
}
