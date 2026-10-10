import React, { useRef, type ReactNode } from 'react';
import Backdrop from './backdrop';
import { useBackdropScrollBlock } from './scroll-block';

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
// Asking in the app is also the better question: it can style the destructive
// answer as destructive, name what will be lost in real markup rather than one
// flat string, and stay inside the window the human is working in.
export default function ConfirmDialog({
  title,
  children,
  confirmLabel,
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
  tone = 'danger',
  secondary,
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
  /**
   * A third answer, placed between Cancel and the confirm button: "Discard"
   * beside "Save" when closing an editor with unsaved changes.
   */
  secondary?: { label: ReactNode; onClick: () => void; tone?: 'danger' | 'primary' };
  /** The action is running: every button goes inert and the confirm one says so. */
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
  // Most confirms are asked from inside the `.detail` scroller (delete a
  // request, discard a draft) and render there rather than portaled, so
  // without this a wheel over the scrim or the card, or a scroll key with
  // the focus sitting on the Cancel button below, scrolled the pane behind
  // the question. Nothing in a confirm scrolls, so there is no allow selector.
  const backdropRef = useRef<HTMLDivElement | null>(null);
  useBackdropScrollBlock(backdropRef);
  return (
    <Backdrop
      className="confirm-backdrop"
      ref={backdropRef}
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
          {secondary && (
            <button className={secondary.tone} onClick={secondary.onClick} disabled={busy}>
              {secondary.label}
            </button>
          )}
          <button className={tone} onClick={onConfirm} disabled={busy}>
            {busy && busyLabel ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </Backdrop>
  );
}
