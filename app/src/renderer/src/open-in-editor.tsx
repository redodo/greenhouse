import React, { useState } from 'react';
import { OpenExternalIcon } from './icons';
import type { ActionError } from './action-error';
import type { LspSource } from './sheets';

// "Open in editor": one button, on every header that names a file — a diff's
// file header, a file sheet, the Codebase tab's file view. It hands the file to
// the human's own editor, which is where reading turns into editing, searching
// across the repo, or running something on it.
//
// The tree is whichever one the surface is showing, so the file that opens is
// the file on screen: a request's clone, a PR head, the Codebase tab's revision
// (source-tree.ts's three kinds). The renderer never learns the path — main asks
// the orchestrator for it and spawns the editor (app/src/main/editor.ts), the
// same split as the Terminal action on a request.
//
// Which editor is the human's choice, as a command template in Configuration →
// Code review; with none set, the file goes to the platform's own handler for
// its type.

/** Hand a file to the human's editor and report a failure where the surface
    wants one. Separate from the button because the diff's right-click menu
    (ReviewView.tsx's `diffMenuItems`) offers the same action from an affordance
    of its own, and what it would otherwise fork is the sentence the failure is
    reported under. */
export async function openInEditor(
  source: LspSource,
  path: string,
  line: number | null,
  onError?: ActionError['report'],
): Promise<void> {
  try {
    await window.api.openInEditor(source, path, line);
  } catch (e) {
    onError?.('Opening in your editor', e);
  }
}

export function OpenInEditorButton({
  source,
  path,
  line,
  disabled,
  onError,
}: {
  source: LspSource | null;
  path: string | null;
  // The line to land on, where the surface knows one (a peek's location row).
  line?: number | null;
  disabled?: boolean;
  // Where a failure goes — a template naming an editor that isn't installed, a
  // file the tree no longer has. These are icon buttons with no room for a
  // message, so the surface that has a place for one takes it (action-error.tsx).
  onError?: ActionError['report'];
}): React.ReactElement | null {
  const [busy, setBusy] = useState(false);
  if (!source || !path) return null;
  const open = async (): Promise<void> => {
    setBusy(true);
    await openInEditor(source, path, line ?? null, onError);
    setBusy(false);
  };
  return (
    <button
      type="button"
      className="open-in-editor"
      disabled={busy || disabled}
      aria-label="Open in editor"
      title={`Open ${path} in your editor`}
      onClick={open}
    >
      <OpenExternalIcon />
    </button>
  );
}

export default OpenInEditorButton;
