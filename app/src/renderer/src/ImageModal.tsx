import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const FLIP_OPEN_MS = 220;
const FLIP_CLOSE_MS = 160;
// M3 emphasized easings — mirror --m3-emphasized-decelerate/-accelerate in
// styles.css. The Web Animations API wants a plain easing string, not a CSS
// custom property (var(...) resolves to nothing there).
const OPEN_EASING = 'cubic-bezier(0.05, 0.7, 0.1, 1)';
const CLOSE_EASING = 'cubic-bezier(0.3, 0, 0.8, 0.15)';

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
// laid-out rect (centered, capped by .img-modal's max-width/max-height), the
// Web Animations API interpolates its transform from "covering the thumbnail"
// to "natural position" (closing runs it in reverse before unmounting).
//
// This uses el.animate() rather than toggling an inline CSS transition on/off
// because WAAPI applies the first keyframe as the animation's own starting
// value and interpolates from there regardless of whether that state was ever
// painted — so it doesn't depend on rAF/paint ordering or a forced-reflow
// baseline. Those timing tricks worked in a production build but not under a
// dev/StrictMode double-invoked layout effect (which re-ran the whole
// invert-then-clear dance across the first paint), so the open snapped open
// instead of animating in some environments; keyframing the two endpoints
// removes that dependence entirely. Without a sourceRect, or under
// prefers-reduced-motion, the image just appears/disappears with the backdrop's
// plain fade.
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
  const animRef = useRef<Animation | null>(null);
  const [closing, setClosing] = useState(false);

  useLayoutEffect(() => {
    const el = imgRef.current;
    if (!el || !sourceRect || reducedMotion()) return undefined;
    const play = () => {
      animRef.current?.cancel();
      animRef.current = el.animate(
        [{ transform: transformOnto(el, sourceRect) }, { transform: 'none' }],
        { duration: FLIP_OPEN_MS, easing: OPEN_EASING },
      );
    };
    // A cached/data: src is already `complete`; an attachment:// one may still
    // be resolving through the custom protocol handler, so wait for it — the
    // image has no laid-out size (and nothing visible) to FLIP from until then.
    if (el.complete && el.naturalWidth > 0) play();
    else el.addEventListener('load', play, { once: true });
    return () => el.removeEventListener('load', play);
  }, [sourceRect]);

  const requestClose = (): void => {
    if (closing) return;
    setClosing(true);
    const el = imgRef.current;
    if (el && sourceRect && !reducedMotion()) {
      // Drop the open animation's transform before measuring so transformOnto
      // reads the natural (untransformed) box, then FLIP back onto the thumbnail.
      animRef.current?.cancel();
      const anim = el.animate(
        [{ transform: 'none' }, { transform: transformOnto(el, sourceRect) }],
        { duration: FLIP_CLOSE_MS, easing: CLOSE_EASING, fill: 'forwards' },
      );
      animRef.current = anim;
      anim.onfinish = onClose;
    } else {
      setTimeout(onClose, FLIP_CLOSE_MS);
    }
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
