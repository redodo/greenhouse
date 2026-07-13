import React, { useEffect } from 'react';

// Click-to-enlarge lightbox for attached/embedded images (markdown screenshots,
// attachment-strip thumbnails) — same backdrop/Escape/stopPropagation pattern
// as ConfigSettings' modal.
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

  return (
    <div className="img-modal-backdrop" onClick={onClose}>
      <img className="img-modal" src={src} alt="" onClick={(e) => e.stopPropagation()} />
    </div>
  );
}
