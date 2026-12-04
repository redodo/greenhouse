// Excalidraw drawings, shared both ways between the agent and the human — the
// spike described in design/excalidraw-spike.md.
//
// A drawing is nothing new to the protocol: it rides as an ordinary *file*
// attachment (mcp-contract.md §7), `[design.excalidraw](attachment://file/…)`,
// exactly like the `.json` or `.csv` a human already drops into a compose box.
// All this module adds is that a file with that extension is **openable**: the
// chip becomes a button, the button opens the real Excalidraw editor over the
// app, and the editor can drop what it holds back onto the composer as a new
// attachment — so the loop is agent draws → human edits → human sends back.
//
// Everything here is deliberately built on the two mechanisms that already
// exist: `saveAttachment` (the shared ~/.greenhouse/attachments store) for the
// bytes, and `useAttachments` (attachments.tsx) for the composer strip. No new
// storage, no new IPC surface beyond letting `readAttachmentText` read a
// `.excalidraw` file back, and nothing to migrate.
import React, {
  createContext,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { holdDrawingInput } from './drawing-input';
import { useEscapeClaim } from './overlay-escape';
import Backdrop from './backdrop';
import ConfirmDialog from './confirm-dialog';

// The one extension that makes an attachment a drawing. Excalidraw's own
// interchange format — plain JSON, documented and stable — which is what makes
// this collaboration work at all: the agent writes it with a text editor and
// reads back whatever the human moved around.
export const DRAWING_EXT = '.excalidraw';

export function isDrawingName(name: string | undefined | null): boolean {
  return !!name && name.toLowerCase().endsWith(DRAWING_EXT);
}

// A `.excalidraw` attachment reference: `attachment://file/<uuid>.excalidraw`,
// the URL both the human's own `saveAttachment` and the orchestrator's
// copy-out-of-the-container produce. A `data:` URL is deliberately not one —
// nothing writes drawings that way, and it would put the whole scene in the
// message text.
export function isDrawingUrl(url: string | undefined | null): boolean {
  return !!url && url.startsWith('attachment://file/') && isDrawingName(url);
}

// Excalidraw resolves its hand-drawn fonts against this base at runtime. Left
// unset it reaches for a CDN — which this app has no network for and whose
// fetch the renderer's `default-src 'self'` CSP blocks anyway, silently
// degrading every drawing to a fallback face. electron.vite.config.ts copies the
// font families next to the renderer bundle at build time; this points at them.
declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string;
  }
}

// …and it has to be set before *anything* in the package runs, not just before
// the editor: Excalidraw builds each font's URL list **once**, when its font
// faces are first registered, and keeps it. Whichever entry point runs first
// decides where every family is fetched from for the rest of the session — and
// `exportToSvg` below (a composer thumbnail, a hover peek) is very often the
// one that gets there first, before any editor has opened. Setting this in the
// editor's `lazy()` factory alone meant a session that previewed a drawing
// before opening one had already pinned all seven families to the CDN, so the
// editor drew every one of them in the same fallback face and the font picker
// looked broken.
//
// `??=`: a capture harness (scripts/harness-drawing.tsx) isn't served out of
// the renderer's build output, so it points this at the fonts itself.
function bindBundledFonts(): void {
  window.EXCALIDRAW_ASSET_PATH ??= new URL('excalidraw-assets/', window.location.href).href;
}

const DrawingCanvas = lazy(async () => {
  bindBundledFonts();
  return import('./DrawingCanvas');
});

// Where "Copy to message" puts the edited drawing: the compose box of whatever
// surface the drawing was opened from. Provided by each composer (the request
// conversation's, the review's) around its own subtree; a drawing opened
// somewhere with no composer in scope (a finished request, say) simply opens
// read-only-ish — the editor still works, there's just nowhere to copy to.
// A widget's "Attach screenshot" button (WidgetCard) puts its picture on the
// same compose box through the same sink.
export type DrawingSink = {
  // `name` undefined puts an image (a thumbnail on the strip, `![screenshot]`
  // in the message) rather than a named file chip; see useAttachments.
  // `replaceId` is the attachment strip entry this edit came *from*: re-opening
  // a drawing already on the composer and copying again updates it in place
  // rather than stacking a second copy, which is what makes "click it again to
  // keep editing, until you send" behave the way it reads.
  put(name: string | undefined, url: string, replaceId?: number): void;
};

const SinkContext = createContext<DrawingSink | null>(null);
export const DrawingSinkProvider = SinkContext.Provider;
export const useDrawingSink = (): DrawingSink | null => useContext(SinkContext);

// What the editor opens on.
export type DrawingTarget = {
  // The stored drawing to load, or null for a blank canvas — a drawing the
  // human is starting themselves, which is the "New drawing" button on every
  // compose box (AttachmentStrip) rather than a chip anywhere.
  url: string | null;
  name: string;
  // Set only when the chip clicked was a composer attachment (see replaceId).
  attachmentId?: number;
};

// The name a drawing started from a compose box gets, given the ones already on
// that box: `drawing.excalidraw`, then `drawing-2.excalidraw`, … so two of them
// on one message are still tellable apart on the strip and in the agent's
// workspace. The human can't rename it here — the file goes to the agent, whose
// interest is the picture, and a rename UI is a whole affordance for very little.
export function nextDrawingName(existingNames: Array<string | undefined>): string {
  const n = existingNames.filter(isDrawingName).length;
  return n === 0 ? `drawing${DRAWING_EXT}` : `drawing-${n + 1}${DRAWING_EXT}`;
}

// The icon that marks an attachment as a drawing rather than an opaque file, and
// the one on the compose box's toolbar that starts a new one: **Excalidraw's own
// logo mark**, verbatim — the pen crossed by a second tool it half hides — taken
// from their favicon (https://excalidraw.com/favicon.svg, MIT). Nothing to
// approximate: it's the same editor that opens, so it wears the same mark, and a
// hand-drawn look-alike only ever looks like a look-alike.
//
// Filled rather than stroked, unlike the rest of the app's line icons — the same
// call icons.tsx makes for its activity glyphs. This one is a solid silhouette
// upstream; outlining it at chip size would be a different picture, not a
// lighter one. The nib's hole is a subpath, hence `fill-rule: evenodd`.
const DRAWING_MARK = 'M119.81 105.98a.549.549 0 0 0-.53-.12c-4.19-6.19-9.52-12.06-14.68-17.73l-.85-.93c0-.11-.05-.21-.12-.3a.548.548 0 0 0-.34-.2l-.17-.18-.12-.09c-.15-.32-.53-.56-.95-.35-1.58.81-3 1.97-4.4 3.04-1.87 1.43-3.7 2.92-5.42 4.52-.7.65-1.39 1.33-1.97 2.09-.28.37-.07.72.27.87-1.22 1.2-2.45 2.45-3.68 3.74-.11.12-.17.28-.16.44.01.16.09.31.22.41l2.16 1.65s.01.03.03.04c3.09 3.05 8.51 7.28 14.25 11.76.85.67 1.71 1.34 2.57 2.01.39.47.76.94 1.12 1.4.19.25.55.3.8.11.13.1.26.21.39.31a.57.57 0 0 0 .8-.1c.07-.09.1-.2.11-.31.04 0 .07.03.1.03.15 0 .31-.06.42-.18l10.18-11.12a.56.56 0 0 0-.04-.8l.01-.01Zm-29.23-3.85c.07.09.14.17.21.25 1.16.98 2.4 2.04 3.66 3.12l-5.12-3.91s-.32-.22-.52-.36c-.11-.08-.21-.16-.31-.24l-.38-.32s.07-.07.1-.11l.35-.35c1.72-1.74 4.67-4.64 6.19-6.06-1.61 1.62-4.87 6.37-4.17 7.98h-.01Zm17.53 13.81-4.22-3.22c-1.65-1.71-3.43-3.4-5.24-5.03 2.28 1.76 4.23 3.25 4.52 3.51 2.21 1.97 2.11 1.61 3.63 2.91l1.83 1.33c-.18.16-.36.33-.53.49l.01.01Zm1.06.81-.08-.06c.16-.13.33-.25.49-.38l-.4.44h-.01ZM42.24 51.45c.14.72.27 1.43.4 2.11.69 3.7 1.33 7.03 2.55 9.56l.48 1.92c.19.73.46 1.64.71 1.83 2.85 2.52 7.22 6.28 11.89 9.82.21.16.5.15.7-.01.01.02.03.03.04.04.11.1.24.15.38.15.16 0 .31-.06.42-.19 5.98-6.65 10.43-12.12 13.6-16.7.2-.25.3-.54.29-.84.2-.24.41-.48.6-.68a.558.558 0 0 0-.1-.86.578.578 0 0 0-.17-.36c-1.39-1.34-2.42-2.31-3.46-3.28-1.84-1.72-3.74-3.5-7.77-7.51-.02-.02-.05-.04-.07-.06a.555.555 0 0 0-.22-.14c-1.11-.39-3.39-.78-6.26-1.28-4.22-.72-10-1.72-15.2-3.27h-.04v-.01s-.02 0-.03.02h-.01l.04-.02s-.31.01-.37.04c-.08.04-.14.09-.19.15-.05.06-.09.12-.47.2-.38.08.08 0 .11 0h-.11v.03c.07.34.05.58.16.97-.02.1.21 1.02.24 1.11l1.83 7.26h.03Zm30.95 6.54s-.03.04-.04.05l-.64-.71c.22.21.44.42.68.66Zm-7.09 9.39s-.07.08-.1.12l-.02-.02c.04-.03.08-.07.13-.1h-.01Zm-7.07 8.47Zm3.02-28.57c.35.35 1.74 1.65 2.06 1.97-1.45-.66-5.06-2.34-6.74-2.88 1.65.29 3.93.66 4.68.91Zm-19.18-2.77c.84 1.44 1.5 6.49 2.16 11.4-.37-1.58-.69-3.12-.99-4.6-.52-2.56-1-4.85-1.67-6.88.14.01.31.03.49.05 0 .01 0 .02.02.03h-.01Zm-.29-1.21c-.23-.02-.44-.04-.62-.05-.02-.04-.03-.08-.04-.12l.66.18v-.01Zm-2.22.45v-.02.02ZM118.9 42.57c.04-.23-1.1-1.24-.74-1.26.85-.04.86-1.35 0-1.31-1.13.06-2.27.32-3.37.53-1.98.37-3.95.78-5.92 1.21-4.39.94-8.77 1.93-13.1 3.11-1.36.37-2.86.7-4.11 1.36-.42.22-.4.67-.17.95-.09.05-.18.08-.28.09-.37.07-.74.13-1.11.19a.566.566 0 0 0-.39.86c-2.32 3.1-4.96 6.44-7.82 9.95-2.81 3.21-5.73 6.63-8.72 10.14-9.41 11.06-20.08 23.6-31.9 34.64-.23.21-.24.57-.03.8.05.06.12.1.19.13-.16.15-.32.3-.48.44-.1.09-.14.2-.16.32-.08.08-.16.17-.23.25-.21.23-.2.59.03.8.23.21.59.2.8-.03.04-.04.08-.09.12-.13a.84.84 0 0 1 1.22 0c.69.74 1.34 1.44 1.95 2.09l-1.38-1.15a.57.57 0 0 0-.8.07c-.2.24-.17.6.07.8l14.82 12.43c.11.09.24.13.37.13.15 0 .29-.06.4-.17l.36-.36a.56.56 0 0 0 .63-.12c20.09-20.18 36.27-35.43 54.8-49.06.17-.12.25-.32.23-.51a.57.57 0 0 0 .48-.39c3.42-10.46 4.08-19.72 4.28-24.27 0-.03.01-.05.02-.07.02-.05.03-.1.04-.14.03-.11.05-.19.05-.19.26-.78.17-1.53-.15-2.15v.02ZM82.98 58.94c.9-1.03 1.79-2.04 2.67-3.02-5.76 7.58-15.3 19.26-28.81 33.14 9.2-10.18 18.47-20.73 26.14-30.12Zm-32.55 52.81-.03-.03c.11.02.19.04.2.04a.47.47 0 0 0-.17 0v-.01Zm6.9 6.42-.05-.04.03-.03c.02 0 .03.02.04.02 0 .02-.02.03-.03.05h.01Zm8.36-7.21 1.38-1.44c.01.01.02.03.03.05-.47.46-.94.93-1.42 1.39h.01Zm2.24-2.21c.26-.3.56-.65.87-1.02.01-.01.02-.03.04-.04 3.29-3.39 6.68-6.82 10.18-10.25.02-.02.05-.04.07-.06.86-.66 1.82-1.39 2.72-2.08-4.52 4.32-9.11 8.78-13.88 13.46v-.01Zm21.65-55.88c-1.86 2.42-3.9 5.56-5.63 8.07-5.46 7.91-23.04 27.28-23.43 27.65-2.71 2.62-10.88 10.46-16.09 15.37-.14.13-.25.24-.34.35a.794.794 0 0 1 .03-1.13c24.82-23.4 39.88-42.89 46-51.38-.13.33-.24.69-.55 1.09l.01-.02Zm16.51 7.1-.01.02c0-.02-.02-.07.01-.02Zm-.91-5.13Zm-5.89 9.45c-2.26-1.31-3.32-3.27-2.71-5.25l.19-.66c.08-.19.17-.38.28-.57.59-.98 1.49-1.85 2.52-2.36.05-.02.1-.03.15-.04a.795.795 0 0 1-.04-.43c.05-.31.25-.58.66-.58.67 0 2.75.62 3.54 1.3.24.19.47.4.68.63.3.35.74.92.96 1.33.13.06.23.62.38.91.14.46.2.93.18 1.4 0 .02 0 .02.01.03-.03.07 0 .37-.04.4-.1.72-.36 1.43-.75 2.05-.04.05-.07.11-.11.16 0 .01-.02.02-.03.04-.3.43-.65.83-1.08 1.13-1.26.89-2.73 1.16-4.2.79a6.33 6.33 0 0 1-.57-.25l-.02-.03Zm16.27-1.63c-.49 2.05-1.09 4.19-1.8 6.38-.03.08-.03.16-.03.23-.1.01-.19.05-.27.11-4.44 3.26-8.73 6.62-12.98 10.11 3.67-3.32 7.39-6.62 11.23-9.95a6.409 6.409 0 0 0 2.11-3.74l.56-3.37.03-.1c.25-.71 1.34-.4 1.17.33h-.02Z';

// Upstream draws it around (40,40)–(120,120); this puts it in the 0–24 box the
// app's icons share, at the 17 units that carries the same visual weight beside
// them (measured against BoldIcon at 15px).
const DRAWING_MARK_TRANSFORM = 'matrix(0.212076 0 0 0.212076 -4.947 -4.9639)';

function iconSvg(size: number): string {
  return (
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor" ` +
    `fill-rule="evenodd" aria-hidden="true">` +
    `<path d="${DRAWING_MARK}" transform="${DRAWING_MARK_TRANSFORM}"/></svg>`
  );
}

// The reference markup for a drawing in rendered Markdown (markdown.tsx's link
// renderer hands us an already-escaped label). A <button>, not the inert
// <span> an ordinary file attachment gets — this one opens. It reads as an
// inline *link*, like a doc or a request reference does, because an agent
// writes it mid-sentence: a card in that position breaks the line it sits in
// and pushes the words around it apart. The picture is still what matters, so
// it comes back on hover, over the text (`useDrawingPeek` below).
export function drawingChipHtml(url: string, labelHtml: string, labelText: string): string {
  const e = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  return (
    `<button type="button" class="md-drawing-ref" data-drawing="${e(url)}" ` +
    `data-drawing-name="${e(labelText)}" title="Open ${e(labelText)} in the drawing editor">` +
    `${iconSvg(13)}<span class="md-drawing-name">${labelHtml}</span></button>`
  );
}

export function DrawingIcon({ size = 14 }: { size?: number }): React.ReactElement {
  return <span className="drawing-icon" dangerouslySetInnerHTML={{ __html: iconSvg(size) }} />;
}

type Scene = { elements?: unknown[]; appState?: Record<string, unknown>; files?: Record<string, unknown> };

// An empty scene is a perfectly good starting point — a drawing whose bytes
// can't be read (attachment pruned, file corrupt) opens as a blank canvas with
// the reason shown, rather than as a dead chip.
const EMPTY: Scene = { elements: [] };

async function loadScene(url: string): Promise<{ scene: Scene; error?: string }> {
  try {
    const text = await window.api.readAttachmentText(url);
    const parsed = JSON.parse(text) as Scene;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.elements)) {
      return { scene: EMPTY, error: 'that file isn’t an Excalidraw scene' };
    }
    return { scene: parsed };
  } catch {
    return { scene: EMPTY, error: 'the drawing could not be read' };
  }
}

// --- previews ---------------------------------------------------------------
// A filename tells you nothing about a picture, so every place a drawing shows
// up shows the drawing: the chip on a compose box carries a thumbnail of the
// scene, and an inline reference in a message body shows the same thumbnail on
// hover — both rendered by Excalidraw's own `exportToSvg` so they look exactly
// like what opens when you click.
//
// In a message body this is deliberately *only* on hover: the reference sits
// mid-sentence, and a picture wedged into a line of prose is the thing this
// replaced.
//
// Exporting is what makes *reading* a message with a drawing in it pull the
// Excalidraw chunk (~1.6 MB, off local disk) rather than only opening one. Two
// things keep that honest: it is still lazy — nothing loads until a pointer
// actually rests on a reference — and the result is memoized per attachment URL
// below, so a second hover, or the same drawing showing in both the body and
// the composer, costs one export.
//
// An SVG data: URL rather than a canvas PNG: `exportToSvg` inlines the font
// subsets the scene actually uses, so the hand-drawn lettering survives inside
// an <img> (which can't fetch anything of its own), and it stays sharp at
// whatever size the chip ends up.
const previews = new Map<string, Promise<string | null>>();

export function drawingPreview(url: string): Promise<string | null> {
  let pending = previews.get(url);
  if (!pending) {
    pending = renderPreview(url).catch(() => null);
    previews.set(url, pending);
  }
  return pending;
}

async function renderPreview(url: string): Promise<string | null> {
  const { scene } = await loadScene(url);
  // Nothing drawn yet (or nothing readable) — the icon chip is the honest
  // rendering of that, not an empty white rectangle.
  if (!scene.elements?.length) return null;
  bindBundledFonts();
  const { exportToSvg } = await import('@excalidraw/excalidraw');
  const svg = await exportToSvg({
    elements: scene.elements as never,
    // The scene's own canvas colour, not the app's: a thumbnail should look
    // like the drawing does in the editor.
    appState: { ...(scene.appState ?? {}), exportBackground: true } as never,
    files: (scene.files ?? {}) as never,
    exportPadding: 12,
  });
  const xml = new XMLSerializer().serializeToString(svg);
  // Percent-encoded rather than base64: the inlined fonts make this string big
  // enough that the usual `btoa(String.fromCharCode(...bytes))` would overflow
  // the argument limit.
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
}

// The thumbnail as a React element, for the surfaces that render in React (the
// composer's attachment strip). Shows `fallback` — the plain drawing icon —
// until the export resolves, and forever if the scene is empty or unreadable.
export function DrawingThumb({
  url,
  alt,
  fallback,
}: {
  url: string;
  alt: string;
  fallback: React.ReactNode;
}): React.ReactElement {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    drawingPreview(url).then((s) => live && setSrc(s));
    return () => {
      live = false;
    };
  }, [url]);
  return src ? <img className="drawing-thumb" src={src} alt={alt} /> : <>{fallback}</>;
}

// --- the hover peek ----------------------------------------------------------
// …and the message body's half of it: hovering an inline drawing reference
// floats the scene over the text, the same treatment (and the same code shape)
// as the request hovercard next door in request-ref.tsx — fixed and portaled,
// because the message it belongs to scrolls and clips.

// How long the peek lingers after the pointer leaves, so moving from the
// reference onto the picture itself doesn't dismiss it.
const CLOSE_MS = 120;
const PEEK_WIDTH = 360;
// How tall the picture is allowed to get, and the height below which putting it
// above the line stops being worth it (a strip that short shows nothing).
const PEEK_HEIGHT = 260;
const MIN_PEEK_HEIGHT = 120;

function DrawingPeekCard({
  target,
  rect,
  onOpen,
  onEnter,
  onLeave,
}: {
  target: DrawingTarget;
  rect: DOMRect;
  onOpen: () => void;
  onEnter: () => void;
  onLeave: () => void;
}): React.ReactElement | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (target.url) drawingPreview(target.url).then((s) => live && setSrc(s));
    return () => {
      live = false;
    };
  }, [target.url]);
  // Nothing to show until the export lands — and nothing at all for a scene
  // that's empty or unreadable, which is the honest answer to "what does this
  // look like" rather than an empty white rectangle floating over the text.
  if (!src) return null;
  // Above the line by preference: the sentence you're reading stays visible
  // under it, and the next line of the message isn't what gets covered. Below
  // only when there is genuinely more room down there — near the top of the
  // window. Either way the picture is capped to the space it actually has, so
  // it is never clipped by the edge of the window.
  const roomAbove = rect.top - 16;
  const roomBelow = window.innerHeight - rect.bottom - 16;
  const above = roomAbove >= MIN_PEEK_HEIGHT || roomAbove >= roomBelow;
  const maxHeight = Math.min(
    PEEK_HEIGHT,
    Math.max(MIN_PEEK_HEIGHT, (above ? roomAbove : roomBelow) - 12),
  );
  return createPortal(
    <div
      className="drawing-peek"
      role="tooltip"
      style={{
        left: Math.min(
          Math.max(8, rect.left - 10),
          Math.max(8, window.innerWidth - PEEK_WIDTH - 8),
        ),
        maxWidth: PEEK_WIDTH,
        ...(above
          ? { bottom: window.innerHeight - rect.top + 8 }
          : { top: rect.bottom + 8 }),
      }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      // A portal still bubbles into the React tree it was rendered from, so
      // without this the click would reach markdown.tsx's body handler and open
      // the *lightbox* on the thumbnail. Clicking the picture means the same as
      // clicking the reference: open the editor.
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
    >
      <img src={src} alt={`Preview of ${target.name}`} style={{ maxHeight }} />
    </div>,
    document.body,
  );
}

// Wire the peek onto a container that renders drawing references. Same contract
// as `useRequestPeek`: handlers to spread, a card to render — the container
// keeps owning its own clicks.
export function useDrawingPeek(onOpen: (target: DrawingTarget) => void): {
  handlers: { onMouseOver: (e: React.MouseEvent) => void; onMouseLeave: () => void };
  card: React.ReactElement | null;
} {
  const [peek, setPeek] = useState<{ target: DrawingTarget; rect: DOMRect } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const hold = (): void => clearTimeout(timer.current);
  const release = (): void => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPeek(null), CLOSE_MS);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    handlers: {
      onMouseOver: (e) => {
        const el = (e.target as HTMLElement).closest?.('.md-drawing-ref') as HTMLElement | null;
        const url = el?.dataset.drawing;
        // Moving off the reference but still inside the message is a leave too —
        // the container's own mouseleave only fires at its outer edge.
        if (!el || !url) return release();
        hold();
        const name = el.dataset.drawingName || 'drawing.excalidraw';
        setPeek((cur) =>
          cur?.target.url === url ? cur : { target: { url, name }, rect: el.getBoundingClientRect() },
        );
      },
      onMouseLeave: release,
    },
    card: peek ? (
      <DrawingPeekCard
        target={peek.target}
        rect={peek.rect}
        onOpen={() => {
          setPeek(null);
          onOpen(peek.target);
        }}
        onEnter={hold}
        onLeave={release}
      />
    ) : null,
  };
}

// The primary button's label. One call, three acts, and the button has to say
// which: `copy` takes a drawing out of a *message* and puts a new attachment on
// the composer; `new` attaches one the human just drew from scratch; `edit`
// updates the attachment it was opened from, in place. Asking someone to "Copy
// to message" a drawing that is already on the message reads like it would add
// a second copy of it, and "copy" is meaningless for one drawn here.
export type CommitKind = 'copy' | 'new' | 'edit';

export function commitLabel(kind: CommitKind, done: boolean): string {
  if (kind === 'edit') return done ? '✓ Saved' : 'Save';
  if (kind === 'new') return done ? '✓ Added' : 'Add to message';
  return done ? '✓ Copied' : 'Copy to message';
}

// The editor itself: a near-fullscreen overlay over whatever surface opened it,
// portaled to <body> for the same reason ImageModal is (compose boxes and
// timeline cards establish their own stacking contexts).
export function DrawingModal({
  target,
  onClose,
}: {
  target: DrawingTarget;
  onClose: () => void;
}): React.ReactElement {
  const sink = useDrawingSink();
  const [state, setState] = useState<{ scene: Scene; error?: string } | null>(null);
  const [api, setApi] = useState<import('./DrawingCanvas').CanvasApi | null>(null);
  const [copied, setCopied] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const dark = document.documentElement.dataset.mode !== 'light';

  useEffect(() => {
    if (!target.url) {
      setState({ scene: EMPTY }); // a blank canvas: nothing to read
      return;
    }
    let live = true;
    loadScene(target.url).then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, [target.url]);

  // While the editor is up it owns the keyboard, so every chord stops at
  // `document` on the way *up* — past Excalidraw (whose own handler runs when the
  // event reaches the body this is portaled into, React dispatching the portal's
  // events there) and short of the window every shortkey in the app is registered
  // on. Otherwise both answer: `r` drew a rectangle *and* opened a new request.
  // Belt and braces, in truth — Excalidraw stops the keys it has focus for
  // itself — but the ones aimed at nothing in particular (nothing in the canvas
  // focused, focus tabbed out to the page behind) only stop here. See
  // drawing-input.ts for the wheel and Ctrl+=/-/0 halves.
  //
  // Escape is the exception, and it has to be claimed on the way *down*: that
  // same swallowing covers Escape (Excalidraw finalizes/deselects with it), so a
  // handler waiting for it to arrive at the window is one that never runs once
  // the canvas has focus — which is how Escape quietly stopped closing the
  // editor at all. Taking it first makes the way out the one every other overlay
  // in the app has, and stops it there so the sheet *behind* the editor doesn't
  // take it too. The cost is Excalidraw's own Escape (finalize, deselect).
  //
  // Escape, Close and a press on the backdrop all go through `requestClose`,
  // which asks before discarding an edited scene. While it asks, the question
  // holds the focus and answers Escape itself (as "Keep editing").
  useEscapeClaim(!asking, () => requestClose()); // the documented exception in overlay-escape.ts
  useEffect(() => {
    const holdTheRest = (e: KeyboardEvent): void => e.stopPropagation();
    document.addEventListener('keydown', holdTheRest);
    // Before any handler can act on the press, so a key that edits the scene
    // (Delete, a paste) is measured from the scene as it was before it.
    const noteInput = (): void => markBaseline();
    document.addEventListener('keydown', noteInput, true);
    return () => {
      document.removeEventListener('keydown', holdTheRest);
      document.removeEventListener('keydown', noteInput, true);
    };
  }, []);

  // …and the wheel/zoom half of the same handover, for as long as it's mounted.
  useEffect(() => holdDrawingInput(), []);

  // The scene's version just before the human's first press or key in here.
  // Not the version at load: Excalidraw can edit a scene itself after loading
  // it (re-measuring text once its fonts arrive, for one), most likely for a
  // hand-written file the agent sent, and that must not count as the human's
  // change. Nothing the human does can change the scene before their
  // first input reaches it, so the version at that moment is the unedited one.
  const baseline = useRef<number | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const markBaseline = (): void => {
    if (baseline.current === null && apiRef.current) {
      baseline.current = apiRef.current.sceneVersion();
    }
  };
  const requestClose = (): void => {
    const a = apiRef.current;
    const edited = !copied && a != null && baseline.current !== null && a.sceneVersion() !== baseline.current;
    if (edited) setAsking(true);
    else onClose();
  };

  const kind: CommitKind =
    target.attachmentId != null ? 'edit' : target.url ? 'copy' : 'new';
  const commit = async (): Promise<void> => {
    if (!api || !sink) return;
    try {
      const { sceneToFile } = await import('./DrawingCanvas');
      const bytes = new TextEncoder().encode(sceneToFile(api));
      const url = await window.api.saveAttachment(target.name, bytes);
      sink.put(target.name, url, target.attachmentId);
      setCopied(true);
      setSaveError(null);
      window.setTimeout(onClose, 350);
    } catch {
      setSaveError(kind === 'edit' ? 'could not save the drawing' : 'could not attach the drawing');
    }
  };

  return (
    // No `onEscape`: this is the one overlay whose way out can't be a handler on
    // its own root (useEscapeClaim above says why), so it is a plain scrim.
    <Backdrop
      className="modal-backdrop drawing-backdrop"
      portal
      dismissOn="mousedown"
      onDismiss={requestClose}
    >
      <div
        className="drawing-modal"
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDownCapture={markBaseline}
        onDropCapture={markBaseline}
      >
        <div className="drawing-head">
          <span className="drawing-title">
            <DrawingIcon size={15} />
            {target.name}
          </span>
          {state?.error && <span className="drawing-warn">⚠ {state.error}</span>}
          {saveError && <span className="drawing-warn">⚠ {saveError}</span>}
          <span className="drawing-head-actions">
            {sink ? (
              <button className="primary" onClick={commit} disabled={!api || copied}>
                {commitLabel(kind, copied)}
              </button>
            ) : (
              <span className="drawing-hint">no compose box here to copy into</span>
            )}
            <button onClick={requestClose}>Close</button>
          </span>
        </div>
        <div className="drawing-canvas">
          {state && (
            <Suspense fallback={<p className="empty">Loading the editor…</p>}>
              <DrawingCanvas scene={state.scene} theme={dark ? 'dark' : 'light'} onApi={setApi} />
            </Suspense>
          )}
        </div>
        {/* Inside .drawing-modal so a press on it stops there, rather than
            reaching the editor's backdrop through the React tree. */}
        {asking && (
          <ConfirmDialog
            portal
            title={sink ? `Save changes to ${target.name}?` : `Discard changes to ${target.name}?`}
            cancelLabel="Keep editing"
            {...(sink
              ? {
                  confirmLabel: commitLabel(kind, false),
                  tone: 'primary' as const,
                  onConfirm: () => {
                    setAsking(false);
                    void commit();
                  },
                  secondary: { label: 'Discard', tone: 'danger' as const, onClick: onClose },
                }
              : { confirmLabel: 'Discard', onConfirm: onClose })}
            onCancel={() => setAsking(false)}
          >
            <p>
              {sink
                ? 'You changed this drawing since it was opened. Closing without saving loses those changes.'
                : 'You changed this drawing, and there is no compose box here to save it to. Closing loses those changes.'}
            </p>
          </ConfirmDialog>
        )}
      </div>
    </Backdrop>
  );
}

// The two lines every surface that renders drawing chips repeats: hold the
// open target, render the modal. Kept here so markdown.tsx and the attachment
// strip open the editor identically.
export function useDrawingModal(): {
  open: (target: DrawingTarget) => void;
  modal: React.ReactElement | null;
} {
  const [target, setTarget] = useState<DrawingTarget | null>(null);
  return {
    open: setTarget,
    modal: target ? <DrawingModal target={target} onClose={() => setTarget(null)} /> : null,
  };
}
