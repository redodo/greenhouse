import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const FLIP_OPEN_MS = 220;
const FLIP_CLOSE_MS = 160;

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

// The CSS transform that maps `el`'s current (untransformed) box onto `rect`.
function transformOnto(el: HTMLElement, rect: DOMRect): string {
  const now = el.getBoundingClientRect();
  const dx = rect.left + rect.width / 2 - (now.left + now.width / 2);
  const dy = rect.top + rect.height / 2 - (now.top + now.height / 2);
  return `translate(${dx}px, ${dy}px) scale(${rect.width / now.width}, ${rect.height / now.height})`;
}

// Click-to-enlarge lightbox for attached/embedded images (markdown screenshots,
// attachment-strip thumbnails) — same backdrop/Escape/stopPropagation pattern
// as ConfigSettings' modal. Portaled to document.body: callers mount this deep
// inside timeline cards/comment composers whose own `position: relative` +
// `z-index` (e.g. .msg-card, .timeline-action) establish a local stacking
// context, which would otherwise cap this backdrop's z-index inside it and let
// unrelated siblings elsewhere (sticky headers, later timeline rows) paint over
// the "enlarged" image despite its higher z-index.
//
// `sourceRect` — the clicked thumbnail's getBoundingClientRect(), captured by
// the caller at click time, before it's covered by this modal — drives a FLIP
// transition (First/Last/Invert/Play): once the enlarged <img> has its real
// laid-out rect (centered, capped by .img-modal's max-width/max-height), it's
// snapped back to exactly cover the thumbnail with no transition (Invert),
// then, once that inverted state has actually painted, the transform is cleared
// so the browser animates it open (Play); closing runs the same snap in reverse
// before unmounting. Without
// a sourceRect, or under prefers-reduced-motion, the image just appears/
// disappears with the backdrop's plain fade.
export default function ImageModal({
  src,
  onClose,
  sourceRect = null,
}: {
  src: string;
  onClose: () => void;
  sourceRect?: DOMRect | null;
}): React.ReactElement {
  const imgRef = useRef<HTMLImageElement>(null);
  const [closing, setClosing] = useState(false);

  useLayoutEffect(() => {
    const el = imgRef.current;
    if (!el || !sourceRect || reducedMotion()) return undefined;
    const play = () => {
      el.style.transition = 'none';
      el.style.transform = transformOnto(el, sourceRect);
      // Two rAFs, not one: play() runs inside useLayoutEffect, i.e. before the
      // freshly-mounted <img>'s first paint. A single rAF clears the invert
      // during that same first rendering cycle, so Chromium's very first paint
      // is already at the final position — there's no painted "from" state, so
      // the transition snaps open. The outer rAF lets the inverted state paint
      // once (a forced reflow flushes layout but never paints); the inner rAF
      // then clears it, so the transition animates from a real painted baseline.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          el.style.transition = `transform ${FLIP_OPEN_MS}ms var(--m3-emphasized-decelerate, ease)`;
          el.style.transform = '';
        });
      });
    };
    // A cached/data: src is already `complete`; an attachment:// one may still
    // be resolving through the custom protocol handler, so wait for it — the
    // image has no laid-out size (and nothing visible) to invert until then.
    if (el.complete) play();
    else el.addEventListener('load', play, { once: true });
    return () => el.removeEventListener('load', play);
  }, [sourceRect]);

  const requestClose = (): void => {
    if (closing) return;
    const el = imgRef.current;
    if (el && sourceRect && !reducedMotion()) {
      el.style.transition = `transform ${FLIP_CLOSE_MS}ms var(--m3-emphasized-accelerate, ease)`;
      el.style.transform = transformOnto(el, sourceRect);
    }
    setClosing(true);
    setTimeout(onClose, FLIP_CLOSE_MS);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        requestClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return createPortal(
    <div className={`img-modal-backdrop${closing ? ' closing' : ''}`} onClick={requestClose}>
      <img
        ref={imgRef}
        className="img-modal"
        src={src}
        alt=""
        onClick={(e) => e.stopPropagation()}
      />
    </div>,
    document.body,
  );
}
