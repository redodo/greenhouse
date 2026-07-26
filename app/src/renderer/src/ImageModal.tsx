import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const FLIP_OPEN_MS = 220;
const FLIP_CLOSE_MS = 160;
// M3 emphasized easings — mirror --m3-emphasized-decelerate/-accelerate in
// styles.css. The Web Animations API wants a plain easing string, not a CSS
// custom property (var(...) resolves to nothing there).
const OPEN_EASING = 'cubic-bezier(0.05, 0.7, 0.1, 1)';
const CLOSE_EASING = 'cubic-bezier(0.3, 0, 0.8, 0.15)';

// Scroll-to-zoom bounds. 1 = the natural fitted size (capped by .img-modal's
// max-width/height); the image never zooms out past that, only further in.
const MAX_ZOOM = 12;
const ZOOM_SENSITIVITY = 0.0015;

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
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
// `images` — the clicked image's siblings (the other images in the same message
// or attachment strip), in document order, so ←/→ steps between them without
// reopening. It does NOT wrap: at either end the arrow key does nothing. Callers
// pass `rectFor` so the close FLIP lands back on whichever thumbnail is showing
// now rather than the one originally clicked; the thumbnails stay in the DOM
// under the backdrop, so their rects are still measurable.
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
  images,
  rectFor,
}: {
  src: string;
  onClose: () => void;
  sourceRect?: DOMRect | null;
  images?: string[];
  rectFor?: (index: number) => DOMRect | null;
}): React.ReactElement {
  const gallery = images && images.length > 1 ? images : null;
  const [index, setIndex] = useState(() => Math.max(0, gallery ? gallery.indexOf(src) : 0));
  const shown = gallery ? (gallery[index] ?? src) : src;
  const imgRef = useRef<HTMLImageElement>(null);
  const animRef = useRef<Animation | null>(null);
  // Scroll-to-zoom transform, kept in a ref (not state) so the wheel handler
  // stays cheap — it writes straight to el.style rather than re-rendering. `ready`
  // gates it off until the open FLIP has finished, so wheeling mid-animation
  // can't fight WAAPI for the same `transform`.
  const zoomRef = useRef({ scale: 1, tx: 0, ty: 0 });
  const readyRef = useRef(false);
  // Set once ←/→ has moved off the originally clicked image: the open FLIP is
  // then meaningless (it would fly the *new* image in from the *old* thumbnail),
  // and it may still be pending if the first image hadn't loaded yet.
  const movedRef = useRef(false);
  const [closing, setClosing] = useState(false);

  const applyZoom = (): void => {
    const el = imgRef.current;
    if (!el) return;
    const { scale, tx, ty } = zoomRef.current;
    el.style.transform = scale === 1 ? '' : `translate(${tx}px, ${ty}px) scale(${scale})`;
    // Only pixelate once enlarged past the natural fit — at scale 1 the image is
    // usually downscaled, where crisp-pixel sampling looks worse than the default.
    el.style.imageRendering = scale > 1 ? 'pixelated' : '';
    el.style.cursor = scale > 1 ? 'zoom-out' : '';
  };

  useLayoutEffect(() => {
    const el = imgRef.current;
    if (!el) return undefined;
    zoomRef.current = { scale: 1, tx: 0, ty: 0 };
    readyRef.current = false;
    if (!sourceRect || reducedMotion()) {
      readyRef.current = true;
      return undefined;
    }
    const play = () => {
      if (movedRef.current) return;
      animRef.current?.cancel();
      const anim = el.animate(
        [{ transform: transformOnto(el, sourceRect) }, { transform: 'none' }],
        { duration: FLIP_OPEN_MS, easing: OPEN_EASING },
      );
      animRef.current = anim;
      anim.onfinish = () => {
        readyRef.current = true;
      };
    };
    // A cached/data: src is already `complete`; an attachment:// one may still
    // be resolving through the custom protocol handler, so wait for it — the
    // image has no laid-out size (and nothing visible) to FLIP from until then.
    if (el.complete && el.naturalWidth > 0) play();
    else el.addEventListener('load', play, { once: true });
    return () => el.removeEventListener('load', play);
  }, [sourceRect]);

  // Wheel-to-zoom: scale about the cursor so the point under it stays put. Kept
  // as a non-passive native listener because React's synthetic wheel handler is
  // passive and can't preventDefault (which would otherwise scroll the page).
  useEffect(() => {
    const el = imgRef.current;
    if (!el) return undefined;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!readyRef.current) return;
      const cur = zoomRef.current;
      const next = clamp(cur.scale * Math.exp(-e.deltaY * ZOOM_SENSITIVITY), 1, MAX_ZOOM);
      if (next === cur.scale) return;
      if (next === 1) {
        zoomRef.current = { scale: 1, tx: 0, ty: 0 };
      } else {
        // Keep the layout point under the cursor fixed: with a center transform
        // origin, the displayed center sits at (untransformed center + t), so the
        // cursor's offset from the current displayed center scales by 1 - next/cur.
        const rect = el.getBoundingClientRect();
        const dx = e.clientX - (rect.left + rect.width / 2);
        const dy = e.clientY - (rect.top + rect.height / 2);
        const f = 1 - next / cur.scale;
        zoomRef.current = { scale: next, tx: cur.tx + dx * f, ty: cur.ty + dy * f };
      }
      applyZoom();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const requestClose = (): void => {
    if (closing) return;
    setClosing(true);
    const el = imgRef.current;
    // Close back onto the thumbnail of whatever is showing now, not the one
    // originally clicked (they differ once ←/→ has been used).
    const backRect = (movedRef.current ? rectFor?.(index) : null) ?? sourceRect;
    if (el && backRect && !reducedMotion()) {
      // Drop the open animation's transform and any scroll-zoom before measuring
      // so transformOnto reads the natural (untransformed) box, then FLIP back
      // onto the thumbnail.
      animRef.current?.cancel();
      readyRef.current = false;
      zoomRef.current = { scale: 1, tx: 0, ty: 0 };
      el.style.transform = '';
      el.style.imageRendering = '';
      el.style.cursor = '';
      const anim = el.animate(
        [{ transform: 'none' }, { transform: transformOnto(el, backRect) }],
        { duration: FLIP_CLOSE_MS, easing: CLOSE_EASING, fill: 'forwards' },
      );
      animRef.current = anim;
      anim.onfinish = onClose;
    } else {
      setTimeout(onClose, FLIP_CLOSE_MS);
    }
  };

  // Stepping to a sibling image drops the open FLIP and any scroll-zoom, so the
  // new image starts from its own natural, unzoomed box.
  useEffect(() => {
    if (!movedRef.current) return;
    animRef.current?.cancel();
    readyRef.current = true;
    zoomRef.current = { scale: 1, tx: 0, ty: 0 };
    applyZoom();
  }, [shown]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        requestClose();
        return;
      }
      const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      // Deliberately no wrap-around: at either end the key is a no-op.
      if (!gallery || delta === 0 || closing) return;
      e.preventDefault();
      const next = index + delta;
      if (next < 0 || next >= gallery.length) return;
      movedRef.current = true;
      setIndex(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [gallery, index, closing]);

  return createPortal(
    <div className={`img-modal-backdrop${closing ? ' closing' : ''}`} onClick={requestClose}>
      <img
        ref={imgRef}
        className="img-modal"
        src={shown}
        alt=""
        onClick={(e) => e.stopPropagation()}
      />
      {gallery && (
        <div className="img-modal-count">
          {index + 1} / {gallery.length}
        </div>
      )}
    </div>,
    document.body,
  );
}
