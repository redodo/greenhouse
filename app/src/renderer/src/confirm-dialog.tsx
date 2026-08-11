import React, { type ReactNode } from 'react';
import Backdrop from './backdrop';

// "Are you sure?", as the app's own surface rather than the OS's.
//
// Every destructive action in here asks first, and they all ask the same way: a
// dimmed scrim, a card with a heading and a sentence of what will be lost, and
// two buttons with the safe one focused. That was written out four times over
// (delete a project, delete a request, discard a draft, discard a new request),
// with the review's "delete this pending comment" asking a fifth way, through
// `window.confirm`. This is that card, on top of backdrop.tsx, which already
// owns the scrim, the focus and Escape.
//
// Why it matters that the last one stopped being `window.confirm`: that opens a
// *native* modal, and on Linux a native modal is one of the two documented ways
// this window's text-input client goes stale, which is the state below the page
// that makes every field stop accepting characters while Ctrl-modified keys
// still work (app/README.md, "When typing stops working"; electron#20821).
// Deleting a comment is something you do in the middle of writing more of them,
// so it was the one native dialog on a path leading straight back to a compose
// box. Nothing in here leaves the renderer, so there is no handshake to lose.
export default function ConfirmDialog({
  title,
  children,
  confirmLabel,
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
  tone = 'danger',
  busy = false,
  busyLabel,
  closing = false,
  portal = false,
}: {
  title: ReactNode;
  /** The body: a `<p>` of what is about to be lost, usually. */
  children: ReactNode;
  confirmLabel: ReactNode;
  cancelLabel?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
  /**
   * What the confirm button looks like. `danger` (the default) for the ones
   * that throw something away; `primary` for a consequential action that is
   * nonetheless the expected path, where red would announce a risk that isn't
   * there (merging reviewed work into your own base branch).
   */
  tone?: 'danger' | 'primary';
  /** The action is running: both buttons go inert and the confirm one says so. */
  busy?: boolean;
  busyLabel?: ReactNode;
  /** Playing its exit animation (`.closing`), for a caller that animates it out. */
  closing?: boolean;
  /**
   * Mount at body level, for a confirm asked from inside a stacking context that
   * would otherwise cap its z-index (a review thread card sits in a diff table
   * cell). See backdrop.tsx on why it is off by default.
   */
  portal?: boolean;
}): React.ReactElement {
  // A cancel that fired mid-action would leave the caller's busy flag set with
  // nothing to clear it; the buttons are disabled for the same reason.
  const cancel = (): void => {
    if (!busy) onCancel();
  };
  return (
    <Backdrop
      className="confirm-backdrop"
      closing={closing}
      portal={portal}
      onEscape={cancel}
      onDismiss={(e) => {
        // A confirm often stacks on a modal that is itself listening for a press
        // outside itself ("Delete project?" over project settings), so the scrim
        // click is answered here and goes no further.
        e.stopPropagation();
        cancel();
      }}
    >
      <div className={`confirm${closing ? ' closing' : ''}`} onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        {children}
        <div className="confirm-actions">
          {/* The safe answer holds the focus, so Enter and Escape agree. */}
          <button autoFocus onClick={cancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button className={tone} onClick={onConfirm} disabled={busy}>
            {busy && busyLabel ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </Backdrop>
  );
}
