import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';

// Click-to-enlarge lightbox for attached/embedded images (markdown screenshots,
// attachment-strip thumbnails) — same backdrop/Escape/stopPropagation pattern
// as ConfigSettings' modal. Portaled to document.body: callers mount this deep
// inside timeline cards/comment composers whose own `position: relative` +
// `z-index` (e.g. .msg-card, .timeline-action) establish a local stacking
// context, which would otherwise cap this backdrop's z-index inside it and let
// unrelated siblings elsewhere (sticky headers, later timeline rows) paint over
// the "enlarged" image despite its higher z-index.
export default function ImageModal({
  src,
  onClose,
}: {
  src: string;
  onClose: () => void;
}): React.ReactElement {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="img-modal-backdrop" onClick={onClose}>
      <img className="img-modal" src={src} alt="" onClick={(e) => e.stopPropagation()} />
    </div>,
    document.body,
  );
}
