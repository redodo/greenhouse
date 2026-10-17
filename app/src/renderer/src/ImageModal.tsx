import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronIcon } from './icons';
import Backdrop from './backdrop';

const FLIP_OPEN_MS = 220;
const FLIP_CLOSE_MS = 160;
// How much longer the close gets per doubling of the zoom it starts from, and
// the ceiling on that. See closeMs.
const CLOSE_MS_PER_OCTAVE = 0.25;
const CLOSE_MS_MAX = FLIP_CLOSE_MS * 1.875;
// M3 emphasized easings — mirror --m3-emphasized-decelerate/-accelerate in
// styles.css. The Web Animations API wants a plain easing string, not a CSS
// custom property (var(...) resolves to nothing there).
const OPEN_EASING = 'cubic-bezier(0.05, 0.7, 0.1, 1)';
const CLOSE_EASING = 'cubic-bezier(0.3, 0, 0.8, 0.15)';

// Scroll-to-zoom bounds. 1 = the natural fitted size (capped by .img-modal's
// max-width/height); the image never zooms out past that, only further in.
const MAX_ZOOM = 12;
const ZOOM_SENSITIVITY = 0.0015;
// A press that travels less than this stays a click (closing the lightbox), so a
// twitchy mouse-up doesn't count as a pan and swallow it.
const DRAG_SLOP = 3;

// What the enlarged <img>, or the <video> a caller renders instead, gets from
// the lightbox: its class and the handlers for panning and for clicks.
type MediaProps = {
  className: string;
  onMouseDown: (e: React.MouseEvent<HTMLElement>) => void;
  onClick: (e: React.MouseEvent<HTMLElement>) => void;
};

// The zoom/pan transform of the enlarged image: `scale` about its center, then
// `tx`/`ty` in layout pixels.
type Zoom = { scale: number; tx: number; ty: number };

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

// Keep a zoomed image covering its own fitted frame: at the limit one of its
// edges lines up with the untransformed box's, so every part of the image is
// reachable but it can never be pushed off into the backdrop and lost. Bounds
// both the drag and the zoom-about-cursor, which would otherwise let a wheel
// near a corner drift the image out from under itself.
function clampPan(el: HTMLElement, z: Zoom): Zoom {
  const maxX = ((z.scale - 1) * el.offsetWidth) / 2;
  const maxY = ((z.scale - 1) * el.offsetHeight) / 2;
  return { scale: z.scale, tx: clamp(z.tx, -maxX, maxX), ty: clamp(z.ty, -maxY, maxY) };
}

// How long the flight home takes from a given zoom. The close covers the whole
// distance between the image as it is on screen and the thumbnail, so from a
// deep zoom that is far more ground than from the fitted size — and on the
// back-loaded accelerate curve a fixed 160ms would spend nearly all of a
// tenfold shrink in its last third. The duration therefore grows with the
// *ratio* rather than the difference: a quarter of the base time per doubling
// of the zoom, so 1x is unchanged at 160ms, 3x takes 223ms, and the 12x limit
// hits the 300ms ceiling — still a collapse, not a drift.
function closeMs(scale: number): number {
  const ms = FLIP_CLOSE_MS * (1 + Math.log2(scale) * CLOSE_MS_PER_OCTAVE);
  return Math.round(clamp(ms, FLIP_CLOSE_MS, CLOSE_MS_MAX));
}

// The zoom/pan state as a CSS transform, spelled once: `applyZoom` writes it to
// the element, and the close animation keyframes it as the state to fly home
// *from* (where an empty string would mean "no keyframe" rather than "identity").
function zoomTransform(z: Zoom): string {
  return z.scale === 1 ? 'none' : `translate(${z.tx}px, ${z.ty}px) scale(${z.scale})`;
}

// The CSS transform that maps `el`'s current (untransformed) box onto `rect`.
function transformOnto(el: HTMLElement, rect: DOMRect): string {
  const now = el.getBoundingClientRect();
  const dx = rect.left + rect.width / 2 - (now.left + now.width / 2);
  const dy = rect.top + rect.height / 2 - (now.top + now.height / 2);
  return `translate(${dx}px, ${dy}px) scale(${rect.width / now.width}, ${rect.height / now.height})`;
}

// Click-to-enlarge lightbox for attached/embedded images (markdown screenshots,
// attachment-strip thumbnails) — same backdrop/stopPropagation pattern as
// ConfigSettings' modal. Opening it moves the focus onto its backdrop, which is
// what makes the keyboard (Escape, ←/→) the lightbox's alone while it is up —
// see overlay-escape.ts. Portaled to document.body: callers mount this deep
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
// Wheeling zooms in past the fitted size; once zoomed, dragging with the left
// button pans (the only way to reach anything but the middle of a 12x zoom).
// Both share one `zoomRef` transform, clamped by clampPan so the image stays
// over its frame.
//
// `images` — the clicked image's siblings (the other images in the same message
// or attachment strip), in document order, so ←/→ (or the two arrow buttons
// flanking the counter, for the mouse) steps between them without reopening. It
// does NOT wrap: at either end the arrow key does nothing and the button is
// disabled. Callers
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
  controls,
  video,
}: {
  src: string;
  onClose: () => void;
  sourceRect?: DOMRect | null;
  images?: string[];
  rectFor?: (index: number) => DOMRect | null;
  // Buttons of the caller's own, shown in the bottom row in place of the
  // gallery's counter and arrows (the agent display's sound toggle).
  controls?: React.ReactNode;
  // Renders a <video> to enlarge in place of the <img> of `src` (the agent
  // display, DisplayVideo), given the ref and props the <img> would get.
  video?: (ref: React.Ref<HTMLVideoElement>, props: MediaProps) => React.ReactElement;
}): React.ReactElement {
  const gallery = images && images.length > 1 ? images : null;
  const [index, setIndex] = useState(() => Math.max(0, gallery ? gallery.indexOf(src) : 0));
  const shown = gallery ? (gallery[index] ?? src) : src;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const mediaRef = useRef<HTMLImageElement | HTMLVideoElement>(null);
  const animRef = useRef<Animation | null>(null);
  // The zoom/pan transform, kept in a ref (not state) so the wheel and drag
  // handlers stay cheap — they write straight to el.style rather than
  // re-rendering. `ready` gates zooming off until the open FLIP has finished, so
  // wheeling mid-animation can't fight WAAPI for the same `transform` (a drag
  // needs no such gate: it can't start before a wheel has zoomed in).
  const zoomRef = useRef<Zoom>({ scale: 1, tx: 0, ty: 0 });
  const readyRef = useRef(false);
  // A pan in flight: `stop` detaches its window listeners (so closing or stepping
  // to another image can abandon it), `moved` says whether it has passed the slop
  // yet — i.e. whether the release should be read as a drag rather than a click.
  const dragRef = useRef<{ stop: () => void; moved: boolean } | null>(null);
  // Set by the release of a pan that moved, and consumed by the click the browser
  // synthesizes right after it, which would otherwise land on the backdrop
  // (whenever the pointer left the image mid-drag) and read as "clicked outside".
  const draggedRef = useRef(false);
  // Set once ←/→ has moved off the originally clicked image: the open FLIP is
  // then meaningless (it would fly the *new* image in from the *old* thumbnail),
  // and it may still be pending if the first image hadn't loaded yet.
  const movedRef = useRef(false);
  // Null until the close starts; then the flight's duration, which the backdrop
  // needs too — its dim is a CSS animation (`scrim-out`), and a fixed one would
  // leave a long flight finishing over a backdrop that had already gone clear.
  // Handing it the same duration is what makes the dim track the image, the same
  // reasoning styles.css records for the side sheets' scrim.
  const [closing, setClosing] = useState<number | null>(null);

  const applyZoom = (): void => {
    const el = mediaRef.current;
    if (!el) return;
    const z = zoomRef.current;
    el.style.transform = z.scale === 1 ? '' : zoomTransform(z);
    // Only pixelate once enlarged past the natural fit — at scale 1 the image is
    // usually downscaled, where crisp-pixel sampling looks worse than the default.
    el.style.imageRendering = z.scale > 1 ? 'pixelated' : '';
    // Zoomed, the image is draggable — say so, and hold the closed hand for as
    // long as the drag lasts. Unzoomed there's nothing to pan to, so it keeps the
    // backdrop's zoom-out cursor.
    el.style.cursor = z.scale > 1 ? (dragRef.current ? 'grabbing' : 'grab') : '';
  };

  // Drag-to-pan, only meaningful once wheel-zoomed past the fitted size. Follows
  // the same shape as the side sheets' resize handle (sheets.tsx): mousedown on
  // the element, then window-level move/up so the gesture survives the cursor
  // leaving the image (and, at the zoom limits, outruns it).
  const startPan = (e: React.MouseEvent<HTMLElement>): void => {
    if (e.button !== 0 || closing || zoomRef.current.scale === 1) return;
    // Panning owns this gesture: preventDefault also stops the browser's native
    // image drag-and-drop, which would otherwise take it over with a ghost image.
    e.preventDefault();
    let last = { x: e.clientX, y: e.clientY };
    const onMove = (ev: MouseEvent): void => {
      const drag = dragRef.current;
      const el = mediaRef.current;
      if (!drag || !el) return;
      const dx = ev.clientX - last.x;
      const dy = ev.clientY - last.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < DRAG_SLOP) return;
      drag.moved = true;
      last = { x: ev.clientX, y: ev.clientY };
      const cur = zoomRef.current;
      zoomRef.current = clampPan(el, { ...cur, tx: cur.tx + dx, ty: cur.ty + dy });
      applyZoom();
    };
    const stop = (): void => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      dragRef.current = null;
      applyZoom();
    };
    const onUp = (): void => {
      draggedRef.current = dragRef.current?.moved ?? false;
      stop();
    };
    dragRef.current = { stop, moved: false };
    applyZoom(); // close the hand as soon as the button is down
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // No drag outlives the modal: if it unmounts mid-gesture, drop the window
  // listeners with it.
  useEffect(() => () => dragRef.current?.stop(), []);

  useLayoutEffect(() => {
    const el = mediaRef.current;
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
    // A video is sized by its CSS (video.img-modal), so it has a box to FLIP
    // from at once.
    if (el instanceof HTMLVideoElement || (el.complete && el.naturalWidth > 0)) play();
    else el.addEventListener('load', play, { once: true });
    return () => el.removeEventListener('load', play);
  }, [sourceRect]);

  // Wheel-to-zoom: scale about the cursor so the point under it stays put. Kept
  // as a non-passive native listener because React's synthetic wheel handler is
  // passive and can't preventDefault (which would otherwise scroll the page).
  useEffect(() => {
    const el: HTMLElement | null = mediaRef.current;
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
        zoomRef.current = clampPan(el, { scale: next, tx: cur.tx + dx * f, ty: cur.ty + dy * f });
      }
      applyZoom();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const requestClose = (): void => {
    if (closing) return;
    dragRef.current?.stop(); // no panning the image as it flies back to its thumbnail
    const el = mediaRef.current;
    // Close back onto the thumbnail of whatever is showing now, not the one
    // originally clicked (they differ once ←/→ has been used).
    const backRect = (movedRef.current ? rectFor?.(index) : null) ?? sourceRect;
    if (el && backRect && !reducedMotion()) {
      // The flight home starts from whatever is on screen — a scroll-zoom and pan
      // included — so a zoomed image shrinks onto its thumbnail in one continuous
      // move instead of snapping back to the fitted size first and collapsing from
      // there. The transform is still cleared off the element before measuring, so
      // transformOnto reads the natural (untransformed) box for the landing
      // keyframe; the animation interpolates its own two keyframes whatever the
      // element's style says, and nothing is painted in between — one task.
      const from = zoomTransform(zoomRef.current);
      const ms = closeMs(zoomRef.current.scale);
      setClosing(ms);
      animRef.current?.cancel();
      readyRef.current = false;
      zoomRef.current = { scale: 1, tx: 0, ty: 0 };
      el.style.transform = '';
      // Pixelation goes for the whole flight rather than crossing back over 1x
      // mid-animation: it ends on the thumbnail's own smooth downscale, and a
      // resampling switch is least visible on the frame the motion starts.
      el.style.imageRendering = '';
      el.style.cursor = '';
      const anim = el.animate(
        [{ transform: from }, { transform: transformOnto(el, backRect) }],
        { duration: ms, easing: CLOSE_EASING, fill: 'forwards' },
      );
      animRef.current = anim;
      anim.onfinish = onClose;
    } else {
      setClosing(FLIP_CLOSE_MS);
      setTimeout(onClose, FLIP_CLOSE_MS);
    }
  };

  // Stepping to a sibling image drops the open FLIP and any scroll-zoom, so the
  // new image starts from its own natural, unzoomed box.
  useEffect(() => {
    if (!movedRef.current) return;
    dragRef.current?.stop();
    animRef.current?.cancel();
    readyRef.current = true;
    zoomRef.current = { scale: 1, tx: 0, ty: 0 };
    applyZoom();
  }, [shown]);

  // One step through the gallery, shared by ←/→ and the two nav buttons.
  // Deliberately no wrap-around: at either end it's a no-op (and the button that
  // would do nothing is disabled).
  const step = (delta: number): void => {
    if (!gallery || closing) return;
    const next = index + delta;
    if (next < 0 || next >= gallery.length) return;
    movedRef.current = true;
    setIndex(next);
  };

  // ←/→ are the lightbox's for the same reason, and stop at its root so the
  // surface behind (the review's own arrow shortcuts) doesn't step too.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const onKey = (e: KeyboardEvent) => {
      const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!gallery || delta === 0 || closing) return;
      e.preventDefault();
      e.stopPropagation();
      step(delta);
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  }, [gallery, index, closing]);

  const mediaProps: MediaProps = {
    className: 'img-modal',
    onMouseDown: startPan,
    onClick: (e) => {
      draggedRef.current = false;
      e.stopPropagation();
    },
  };

  return (
    <Backdrop
      className="img-modal-backdrop"
      ref={rootRef}
      closing={closing !== null}
      style={closing !== null ? { animationDuration: `${closing}ms` } : undefined}
      portal
      // Escape (and, below, ←/→) is the lightbox's because this backdrop holds
      // the focus while it's up — see overlay-escape.ts.
      onEscape={requestClose}
      // Any fresh press — including the one starting a pan, which bubbles up from
      // the image — invalidates a leftover flag, so a release the window never saw
      // a click for (the button came up outside it) can't swallow a later real one.
      onMouseDown={() => {
        draggedRef.current = false;
      }}
      onDismiss={() => {
        // The click that ends a pan is the drag's release, not a click outside.
        if (draggedRef.current) {
          draggedRef.current = false;
          return;
        }
        requestClose();
      }}
    >
      {video ? (
        video(mediaRef as React.Ref<HTMLVideoElement>, mediaProps)
      ) : (
        <img ref={mediaRef as React.Ref<HTMLImageElement>} src={shown} alt="" {...mediaProps} />
      )}
      {gallery && (
        // The counter and the two arrow buttons flanking it — the mouse's way to
        // do what ←/→ does. Clicks stop here rather than bubbling to the
        // backdrop, which would read them as "clicked outside" and close.
        <div className="img-modal-nav" onClick={(e) => e.stopPropagation()}>
          <button
            className="img-modal-step"
            disabled={index === 0}
            onClick={() => step(-1)}
            title="Previous image (←)"
            aria-label="Previous image"
          >
            <ChevronIcon className="img-modal-step-icon back" />
          </button>
          <div className="img-modal-count">
            {index + 1} / {gallery.length}
          </div>
          <button
            className="img-modal-step"
            disabled={index === gallery.length - 1}
            onClick={() => step(1)}
            title="Next image (→)"
            aria-label="Next image"
          >
            <ChevronIcon className="img-modal-step-icon" />
          </button>
        </div>
      )}
      {!gallery && controls && (
        <div className="img-modal-nav" onClick={(e) => e.stopPropagation()}>
          {controls}
        </div>
      )}
    </Backdrop>
  );
}
