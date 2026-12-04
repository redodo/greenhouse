import React, { useEffect, useRef, useState } from 'react';
import { useDrawingSink } from './drawing';
import { CameraIcon } from './icons';
import { playActionSound } from './sounds';

// Widget demos (design/widget-demos-spike.md): the live preview's small
// sibling. The agent hands over one self-contained HTML bundle instead of a
// command, so there is nothing to launch, nothing to thaw and no wait — the
// demo is simply *in* the comment, and it still works after Adopt/Merge has
// destroyed the container a live preview would have needed.
//
// It arrives as a **Markdown attachment** rather than as a row of its own
// (design/widget-attachment-spike.md): the agent writes
// `![Sound palette](widget:/tmp/bundle.html?height=380)` wherever it wants the
// demo to sit, so a widget can be introduced, shown, and then talked about in
// one paragraph. The orchestrator copies the bundle out into
// `attachment://widget/<uuid>.html?height=…` before storage, and this frames it
// exactly where the reference was written.
//
// Three things about the frame are security properties, not styling:
//
//  - **`widget://<uuid>/index.html`, not the stored `attachment://` URL.** A
//    bundle is inline script, and inline script only runs in a document with
//    its own CSP — which means a real origin. `srcdoc`/`data:`/`blob:` frames
//    inherit this renderer's `script-src 'self'` and stay silently blank. The
//    main process serves that scheme with the widget's own strict policy.
//  - **`sandbox="allow-scripts"` and nothing else.** No `allow-same-origin`, so
//    the frame runs at an opaque origin and can reach neither this window nor
//    the store; no `allow-top-navigation`, `allow-popups`, `allow-forms`. An
//    opaque origin is also why the main process serves every bundle behind a
//    prelude (`widgetDocument` in main/attachment-store.ts): there,
//    `localStorage` throws when it is read rather than being absent, which
//    leaves a bundle that reads it as a blank frame.
//  - **`allow=""`.** No permission delegation: a widget scrolled past cannot
//    start making noise or open a camera. Sound needs a click *inside* it.
//
// Note there is deliberately no `message` listener anywhere for these frames.
// postMessage is the one channel a sandboxed frame does have to its embedder,
// and the absence of a listener is the security property — anything added later
// has to check `event.source` against this specific frame and treat the payload
// as hostile. It is also why the height is *declared* on the URL rather than
// measured: an opaque-origin document exposes no size to its embedder, and the
// only channel that could report one is the one nothing listens to.
const WIDGET_SANDBOX = 'allow-scripts';

// The range a conversation card can give a frame, mirrored from the host's own
// clamp (orchestrator/src/attachments.ts). Applied again here because what
// arrives is a URL in a message body rather than a validated column.
const HEIGHT_MIN = 180;
const HEIGHT_MAX = 420;
const HEIGHT_DEFAULT = 300;

// `attachment://widget/<uuid>.html?height=<n>` (how the orchestrator stores it,
// beside every other attachment) → the uuid and the height. Exported for its
// test: this is the only place the stored spelling is taken apart.
const STORED_WIDGET_RE = /^attachment:\/\/widget\/([a-f0-9-]{8,})\.html(?:\?([^#]*))?$/i;

export function parseWidgetUrl(url: string): { uuid: string; height: number } | null {
  const m = STORED_WIDGET_RE.exec(String(url || '').trim());
  if (!m) return null;
  // An absent or empty `?height=` is not a height of zero: `Number('')` is 0, so
  // the emptiness has to be caught before the number is, or a reference that
  // said nothing would come out clamped to the minimum instead of the default.
  const raw = new URLSearchParams(m[2] || '').get('height');
  const asked = Number(String(raw ?? '').trim() || NaN);
  return {
    uuid: m[1].toLowerCase(),
    height: Number.isFinite(asked)
      ? Math.min(HEIGHT_MAX, Math.max(HEIGHT_MIN, Math.round(asked)))
      : HEIGHT_DEFAULT,
  };
}

// The frame's own URL: one origin per bundle, so two widgets in a conversation
// are two origins even before the sandbox attribute.
//
// The app's light/dark mode rides along as `?theme=`. A widget is a separate
// document and inherits none of this stylesheet, so without a hint every bundle
// is a coin flip against the window around it; with one, a bundle that cares can
// match. Read once, at mount: re-reading it live would mean reloading the frame
// on a theme flip, throwing away whatever state the human had built up in it.
export function widgetFrameUrl(url: string, theme = 'dark'): string | null {
  const w = parseWidgetUrl(url);
  return w ? `widget://${w.uuid}/index.html?theme=${theme === 'light' ? 'light' : 'dark'}` : null;
}

// Wait for the next paint, so a change just made is on screen.
const nextPaint = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

// Show an element in the browser's top layer, as a manual popover: drawn
// above everything else in the window and positioned against the window,
// whatever stacking contexts, containing blocks and overflow clips its
// ancestors make. Plain z-index cannot do that here: the message card is a
// stacking context of its own (z-index 1) under the reply box (z-index 20),
// and the detail pane's container-type makes it the containing block of any
// fixed descendant. The element stays where it is in the DOM, so an iframe
// shown this way is not reloaded. Elements shown later are drawn above ones
// shown earlier. False where the API is missing (jsdom).
function showOnTop(el: HTMLElement): boolean {
  if (typeof el.showPopover !== 'function') return false;
  el.setAttribute('popover', 'manual');
  el.showPopover();
  return true;
}
function hideFromTop(el: HTMLElement): void {
  if (el.hasAttribute('popover')) {
    el.hidePopover();
    el.removeAttribute('popover');
  }
}

// Take the frame out of the conversation for the capture: shown on top
// (showOnTop) at its own position on the window, moved in from any edge it
// crosses. The capture is of the window, so this keeps the reply box over the
// foot of the conversation, the scroller's edges and the header out of the
// picture, and gets the whole frame in it without scrolling the conversation.
// Only the iframe's attributes change, so its document keeps the state the
// human brought it to; the card keeps its height meanwhile, so nothing under
// it moves. Returns where the frame is drawn now and the call that puts it
// back. Where it cannot be shown on top, the frame is left in place and its
// on-screen part is captured.
function liftFrame(frame: HTMLIFrameElement): { rect: Box; restore: () => void } {
  const r = frame.getBoundingClientRect();
  const card = frame.parentElement;
  const rect = {
    left: Math.max(0, Math.min(r.left, window.innerWidth - r.width)),
    top: Math.max(0, Math.min(r.top, window.innerHeight - r.height)),
    width: r.width,
    height: r.height,
  };
  const frameStyle = frame.getAttribute('style');
  const cardStyle = card?.getAttribute('style') ?? null;
  const put = (el: Element, style: string | null): void =>
    style == null ? el.removeAttribute('style') : el.setAttribute('style', style);
  if (card) card.style.height = `${card.getBoundingClientRect().height}px`;
  // The popover's own UA styles (centred, bordered, padded) are replaced
  // inline, which outranks them.
  Object.assign(frame.style, {
    position: 'fixed',
    inset: 'auto',
    margin: '0',
    padding: '0',
    border: '0',
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  });
  if (!showOnTop(frame)) {
    put(frame, frameStyle);
    if (card) put(card, cardStyle);
    const left = Math.max(0, r.left);
    const top = Math.max(0, r.top);
    return {
      rect: { left, top, width: Math.min(window.innerWidth, r.right) - left, height: Math.min(window.innerHeight, r.bottom) - top },
      restore: () => {},
    };
  }
  return {
    rect,
    restore: () => {
      hideFromTop(frame);
      put(frame, frameStyle);
      if (card) put(card, cardStyle);
    },
  };
}

// Take a PNG of `rect` of the window and return its attachment URL. The
// frame's document is at an opaque origin, so its pixels can't be read from
// here; main captures that rectangle of the window instead
// (`capture-attachment`).
function captureRect(rect: Box): Promise<string> {
  return window.api.captureAttachment({
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height,
  });
}

// After a capture: a white flash over the frame, then a copy of the captured
// image moving from the frame's rectangle to its thumbnail on the reply box.
// Both are elements appended to <body> with fixed positions, so the copy is
// drawn above the reply box it moves into. The thumbnail is hidden from the
// start of the flash and shown again when the copy arrives, so it does not
// appear once early. Runs only after the capture has returned, so neither
// element is in the picture.
const FLASH_MS = 250;
// How long the button ignores clicks after one: long enough to drop the
// second click of a quick double click, short enough that a deliberate second
// screenshot is not refused.
const DOUBLE_CLICK_GUARD_MS = 200;
// How long "Could not capture" replaces the button's label after a failure.
const FAILED_MS = 1500;
// Material 3's `long2` duration, the one its motion spec gives emphasized
// transitions of a large element across the screen.
const FLY_MS = 500;
// The resize runs separately from the move and finishes well before it: the
// image is thumbnail-sized for the last half of the path, instead of still
// shrinking while it is already almost on the thumbnail.
const RESIZE_MS = 250;
// How long the thumbnail's border and remove button take to appear once the
// copy has landed on its image.
const CHROME_FADE_MS = 150;
// How strongly the path bends (flightKeyframes): 0 is the straight line, 1
// is a path through the corner. Picked by eye with a tuner that ran the same
// keyframes.
const FLY_LEAN = 0.6;

// One cubic Bezier easing segment from p0 to p3, evaluated at `x`: finds the
// curve parameter whose x is `x` and returns that point's y. x increases
// monotonically on every segment used here, so bisection finds it.
function bezierEase(x: number, p0: number[], p1: number[], p2: number[], p3: number[]): number {
  const at = (s: number, i: number): number =>
    (1 - s) ** 3 * p0[i] + 3 * (1 - s) ** 2 * s * p1[i] + 3 * (1 - s) * s ** 2 * p2[i] + s ** 3 * p3[i];
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid, 0) < x) lo = mid;
    else hi = mid;
  }
  return at((lo + hi) / 2, 1);
}

// Material 3's emphasized easing, as the two cubic segments the spec defines
// (`M0,0 C0.05,0 0.133333,0.06 0.166666,0.4 C0.208333,0.82 0.25,1 1,1`) rather
// than the single cubic-bezier(0.2, 0, 0, 1) CSS approximation: a slow start, a
// fast middle, and a long settle. Returns the progress at time `t` in [0, 1].
export function emphasizedEasing(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t < 0.166666
    ? bezierEase(t, [0, 0], [0.05, 0], [0.133333, 0.06], [0.166666, 0.4])
    : bezierEase(t, [0.166666, 0.4], [0.208333, 0.82], [0.25, 1], [1, 1]);
}

// Material 3's emphasized decelerate easing, cubic-bezier(0.05, 0.7, 0.1, 1):
// fast from the first instant, then a short settle. The resize uses it, so
// the image starts shrinking as soon as it starts moving.
export function emphasizedDecelerate(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return bezierEase(t, [0, 0], [0.05, 0.7], [0.1, 1], [1, 1]);
}

type Box = { left: number; top: number; width: number; height: number };

export type FlightTiming = {
  // Of the move along the path, the length of the whole animation.
  moveMs: number;
  // Of the resize and the corner rounding, from the start of the animation.
  resizeMs: number;
  // How strongly the path bends, 0 (straight) to 1 (through the corner).
  lean: number;
  // The corner radius the copy ends with: the thumbnail image's own.
  endRadius: number;
  steps: number;
};

// The keyframes that move the captured image from the frame to its thumbnail.
// The centre follows a cubic Bezier curve that leaves the frame moving
// sideways and arrives at the thumbnail moving down: its first control point
// is `lean` of the way across from the start at the start's height, its second
// is `lean` of the way up from the end at the end's x. With the thumbnail
// below and to the left, the path bends left. x and y each change in one
// direction only, so the path never passes the thumbnail and turns back, and
// never rises above where it started.
//
// Each keyframe is one evenly spaced instant of `moveMs`. The position along
// the curve is the emphasized easing of that instant, and the size and the
// corner radius (none to the thumbnail's 8px) are the emphasized decelerate
// easing of the same instant measured against `resizeMs`, so the two are
// timed separately; that is why the animation itself runs with linear timing.
// The shadow follows the move and is deepest half way, as Material 3's
// container transform raises a moving element above the page and sets it
// down again.
export function flightKeyframes(
  from: Box,
  to: Box,
  {
    moveMs = FLY_MS,
    resizeMs = RESIZE_MS,
    lean = FLY_LEAN,
    endRadius = 7,
    steps = 60,
  }: Partial<FlightTiming> = {},
): Keyframe[] {
  const cx0 = from.left + from.width / 2;
  const cy0 = from.top + from.height / 2;
  const cx1 = to.left + to.width / 2;
  const cy1 = to.top + to.height / 2;
  const c1x = cx0 + lean * (cx1 - cx0);
  const c1y = cy0;
  const c2x = cx1;
  const c2y = cy1 - lean * (cy1 - cy0);
  const frames: Keyframe[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p = emphasizedEasing(t);
    const r = emphasizedDecelerate((t * moveMs) / resizeMs);
    const q = 1 - p;
    const cx = q ** 3 * cx0 + 3 * q * q * p * c1x + 3 * q * p * p * c2x + p ** 3 * cx1;
    const cy = q ** 3 * cy0 + 3 * q * q * p * c1y + 3 * q * p * p * c2y + p ** 3 * cy1;
    const w = from.width + (to.width - from.width) * r;
    const h = from.height + (to.height - from.height) * r;
    const lift = Math.sin(Math.PI * p);
    frames.push({
      left: `${cx - w / 2}px`,
      top: `${cy - h / 2}px`,
      width: `${w}px`,
      height: `${h}px`,
      borderRadius: `${endRadius * r}px`,
      // A drop shadow follows what is drawn, so it stays under the image while
      // the whole-image layer leaves the box's edges empty (cropLayerKeyframes).
      // None at either end, so the copy leaves the frame and lands on the
      // thumbnail with neither showing one.
      filter: `drop-shadow(0 ${10 * lift}px ${16 * lift}px rgb(0 0 0 / ${0.55 * lift}))`,
    });
  }
  return frames;
}

// The flash and the moving copy, each shown on top (showOnTop), which also
// puts the flash above the lifted frame, shown on top before it.
// The copy's box holds the image twice: whole (object-fit: contain) and
// cropped to the box (object-fit: cover, as the thumbnail shows it). The box
// ends exactly on the thumbnail's image, so at its last frame the cropped
// layer is what the thumbnail itself shows and swapping one for the other
// changes nothing on screen. On the way, the cropped layer fades in while the
// box shrinks: with it alone, a wide image's sides were cut off as the box
// went square, which read as the image not shrinking, and with the whole
// layer alone it landed as a smaller, differently shaped picture than the
// thumbnail. Returns the cropped layer's opacity keyframes, at the same
// instants as flightKeyframes; the whole layer's opacity is one minus it.
export function cropLayerKeyframes({
  moveMs = FLY_MS,
  resizeMs = RESIZE_MS,
  steps = 60,
}: Partial<FlightTiming> = {}): Keyframe[] {
  const from = 0.4 * resizeMs;
  const to = resizeMs;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const ms = (i / steps) * moveMs;
    return { opacity: Math.min(1, Math.max(0, (ms - from) / (to - from))) };
  });
}

// Focus the text field of the compose box the screenshot was put on, with the
// caret after any text already in it (as RichText's own focus does), so the
// human can type what the screenshot is about straight away. The box is found
// from the new thumbnail, because the sink that put it is the one thing that
// knows which compose box it was and it exposes no field. preventScroll: the
// click does not move the conversation.
function focusComposerOf(shotUrl: string): void {
  const thumb = Array.from(document.querySelectorAll<HTMLImageElement>('.attach-thumb img')).find(
    (img) => img.getAttribute('src') === shotUrl,
  );
  const field = thumb?.closest('.comment-box')?.querySelector<HTMLElement>('.rich-input');
  if (!field) return;
  field.focus({ preventScroll: true });
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(field);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

function overlayAt<T extends HTMLElement>(el: T, className: string, r: Box): T {
  el.className = className;
  Object.assign(el.style, {
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
  });
  document.body.appendChild(el);
  showOnTop(el);
  return el;
}

// `afterFlash` runs when the flash ends (at once where nothing animates): the
// caller puts the lifted frame back there, so the frame is drawn whole, above
// the reply box, until the copy leaves it.
async function showCapture(from: Box, shotUrl: string, afterFlash: () => void): Promise<void> {
  // Where there is no Web Animations API there is nothing to show.
  if (typeof document.body.animate !== 'function') {
    afterFlash();
    return;
  }
  // A human who asked for less motion gets the flash and the sound, and the
  // thumbnail simply appears.
  const fly = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const thumb = fly
    ? Array.from(document.querySelectorAll<HTMLImageElement>('.attach-thumb img'))
        .find((img) => img.getAttribute('src') === shotUrl)
        ?.closest<HTMLElement>('.attach-thumb')
    : undefined;
  if (thumb) thumb.style.visibility = 'hidden';
  // The copy loads the stored PNG like any <img>, which takes longer than the
  // first frames of the flight: started only on append, the copy was blank for
  // most of its path and first showed up nearly on the thumbnail. Decoding
  // it during the flash means it is drawn from the first frame.
  const layer = (className: string): HTMLImageElement => {
    const img = new Image();
    img.alt = '';
    img.className = className;
    img.src = shotUrl;
    return img;
  };
  const whole = layer('widget-shot-whole');
  const cropped = layer('widget-shot-crop');
  const decoded = thumb
    ? Promise.all([whole.decode(), cropped.decode()]).catch(() => {})
    : Promise.resolve();
  const flash = overlayAt(document.createElement('span'), 'widget-shot-flash', from);
  await flash
    .animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: FLASH_MS, easing: 'ease-out' })
    .finished.catch(() => {});
  flash.remove();
  afterFlash();
  if (!thumb) return;
  await decoded;
  // The thumbnail's image, inside its 1px border: the rectangle the copy ends
  // on, and its corner radius (the thumbnail's 8px less the border).
  const target = thumb.querySelector('img') ?? thumb;
  const to = target.getBoundingClientRect();
  const endRadius = parseFloat(getComputedStyle(thumb).borderTopLeftRadius) - thumb.clientLeft;
  const ghost = overlayAt(document.createElement('span'), 'widget-shot-ghost', from);
  ghost.append(whole, cropped);
  const crop = cropLayerKeyframes();
  const timing = { duration: FLY_MS, easing: 'linear', fill: 'forwards' } as const;
  whole.animate(
    crop.map((k) => ({ opacity: 1 - Number(k.opacity) })),
    timing,
  );
  cropped.animate(crop, timing);
  await ghost
    .animate(flightKeyframes(from, to, { endRadius: Math.max(0, endRadius) }), timing)
    .finished.catch(() => {});
  thumb.style.visibility = '';
  ghost.remove();
  // The image is now where the copy left it; the thumbnail's border and its
  // remove button, which the copy did not draw, fade in instead of appearing.
  const chrome = { duration: CHROME_FADE_MS, easing: 'ease-out' } as const;
  thumb.animate([{ borderColor: 'transparent' }, {}], chrome);
  thumb.querySelector<HTMLElement>('.attach-remove')?.animate([{ opacity: 0 }, {}], chrome);
}

export function WidgetCard({
  url,
  label,
}: {
  url: string;
  label?: string;
}): React.ReactElement | null {
  const ref = useRef<HTMLSpanElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  // The compose box a screenshot goes to. Null where there is none (a
  // finished request), and then there is no button.
  const sink = useDrawingSink();
  // What the status region announces, and for a failure what the button says
  // instead of its label; cleared after FAILED_MS.
  const [outcome, setOutcome] = useState<'attached' | 'failed' | null>(null);
  useEffect(() => {
    if (!outcome) return;
    const t = window.setTimeout(() => setOutcome(null), FAILED_MS);
    return () => window.clearTimeout(t);
  }, [outcome]);
  // Ignores clicks for DOUBLE_CLICK_GUARD_MS after one. A ref rather than
  // state: two clicks dispatched in one task (a fast double click can be)
  // both read state from the last render, before either update is applied.
  // Nothing about the button changes while it is set.
  const guarded = useRef(false);
  const attachScreenshot = async (): Promise<void> => {
    const frame = frameRef.current;
    if (!frame || !sink || guarded.current) return;
    guarded.current = true;
    window.setTimeout(() => (guarded.current = false), DOUBLE_CLICK_GUARD_MS);
    const lifted = liftFrame(frame);
    let shotUrl: string;
    try {
      // The window has to have drawn the frame at its lifted position before
      // main captures it.
      await nextPaint();
      shotUrl = await captureRect(lifted.rect);
    } catch {
      lifted.restore();
      setOutcome('failed');
      return;
    }
    sink.put(undefined, shotUrl);
    setOutcome('attached');
    playActionSound('widgetScreenshot');
    // Waits a paint so the thumbnail the put above adds is on screen to find.
    await nextPaint();
    focusComposerOf(shotUrl);
    await showCapture(lifted.rect, shotUrl, lifted.restore);
  };
  // Mount the frame only once it is near the viewport. A conversation can carry
  // several widgets and each one is a document that runs on load; a timeline
  // scrolled past ten of them shouldn't start ten of them.
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || visible) return;
    // jsdom (and any browser without it) has no IntersectionObserver — mount
    // rather than leaving the frame permanently empty.
    if (typeof IntersectionObserver !== 'function') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisible(true);
      },
      { rootMargin: '400px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  const parsed = parseWidgetUrl(url);
  const src = widgetFrameUrl(url, document.documentElement.dataset.mode);
  if (!parsed || !src) return null;
  return (
    // Spans throughout, laid out as blocks by the stylesheet: a widget sits
    // inside a Markdown paragraph, where only inline elements belong. Same
    // reasoning as CastPlayer's, and for the same reason.
    <span className="widget-card" ref={ref}>
      <span className="widget-card-head">
        <span className="widget-card-label">{label || 'Widget'}</span>
        {/* Keeps the frame visibly framed, so a bundle can't quietly pass
            itself off as the app. */}
        <span className="widget-card-note">widget</span>
        {sink && visible && (
          <button
            type="button"
            className="widget-card-shot"
            onClick={() => void attachScreenshot()}
            title="Attach a screenshot of this widget to your message"
          >
            <CameraIcon />
            {outcome === 'failed' ? 'Could not capture' : 'Screenshot to message'}
          </button>
        )}
        {/* A success changes nothing on screen but the reply box, so it is
            announced here for a screen reader. */}
        <span className="widget-card-status" role="status">
          {outcome === 'attached' ? 'Screenshot attached' : outcome === 'failed' ? 'Could not capture the widget' : ''}
        </span>
      </span>
      {visible ? (
        <iframe
          ref={frameRef}
          className="widget-frame"
          src={src}
          sandbox={WIDGET_SANDBOX}
          allow=""
          title={label || 'Widget'}
          style={{ height: parsed.height }}
        />
      ) : (
        <span className="widget-frame-placeholder" style={{ height: parsed.height }} />
      )}
    </span>
  );
}

// A message is rendered as an HTML string (markdown.tsx) and a widget is a React
// component, so a widget reference becomes an empty placeholder element in that
// string and the frame is portalled into it afterwards — the same arrangement a
// terminal recording uses, and for the same reason. These two find the
// placeholders and say what each should frame: `widgetMounts` reads them out of
// a rendered message, `useWidgetMounts` keeps that list steady across
// re-renders so a widget the human has been clicking around in isn't remounted
// under them. They live beside the frame because the placeholder markdown.tsx
// writes and the attributes read here have to agree.
export const WIDGET_PLACEHOLDER = 'md-widget-mount';

export function widgetMounts(
  root: HTMLElement | null,
): { el: HTMLElement; url: string; label: string }[] {
  return Array.from(root?.querySelectorAll<HTMLElement>(`.${WIDGET_PLACEHOLDER}`) ?? [])
    .map((el) => ({ el, url: el.dataset.widget || '', label: el.dataset.widgetLabel || '' }))
    .filter((m) => !!m.url);
}

export function useWidgetMounts(
  root: React.RefObject<HTMLElement>,
  html: string,
): { el: HTMLElement; url: string; label: string }[] {
  const [mounts, setMounts] = useState<{ el: HTMLElement; url: string; label: string }[]>([]);
  useEffect(() => {
    const next = widgetMounts(root.current);
    // Same placeholders as last time (the common re-render) is not a state
    // change: replacing the array would reload every frame and throw away
    // whatever the human had built up inside it.
    setMounts((prev) =>
      prev.length === next.length && prev.every((p, i) => p.el === next[i].el) ? prev : next,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, root]);
  return mounts;
}
