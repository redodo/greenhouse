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
import React, { createContext, lazy, Suspense, useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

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

const DrawingCanvas = lazy(async () => {
  // `??=`: a capture harness (scripts/harness-drawing.tsx) isn't served out of
  // the renderer's build output, so it points this at the fonts itself.
  window.EXCALIDRAW_ASSET_PATH ??= new URL('excalidraw-assets/', window.location.href).href;
  return import('./DrawingCanvas');
});

// Where "Copy to message" puts the edited drawing: the compose box of whatever
// surface the drawing was opened from. Provided by each composer (the request
// conversation's, the review's) around its own subtree; a drawing opened
// somewhere with no composer in scope (a finished request, say) simply opens
// read-only-ish — the editor still works, there's just nowhere to copy to.
export type DrawingSink = {
  // `replaceId` is the attachment strip entry this edit came *from*: re-opening
  // a drawing already on the composer and copying again updates it in place
  // rather than stacking a second copy, which is what makes "click it again to
  // keep editing, until you send" behave the way it reads.
  put(name: string, url: string, replaceId?: number): void;
};

const SinkContext = createContext<DrawingSink | null>(null);
export const DrawingSinkProvider = SinkContext.Provider;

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

// The icon that marks an attachment as a drawing rather than an opaque file —
// a couple of overlapping hand-drawn-ish shapes, which is what Excalidraw's own
// canvas looks like at chip size.
export const DRAWING_ICON_PATHS =
  '<rect x="2.6" y="4.2" width="10" height="8" rx="1.6" />' +
  '<path d="M11.2 15.2a4.4 4.4 0 1 0 4.4-4.4" />' +
  '<path d="M15.6 10.8v4.4h-4.4" />';

function iconSvg(size: number): string {
  return (
    `<svg viewBox="0 0 20 20" width="${size}" height="${size}" fill="none" stroke="currentColor" ` +
    `stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `${DRAWING_ICON_PATHS}</svg>`
  );
}

// The chip markup for a drawing in rendered Markdown (markdown.tsx's link
// renderer hands us an already-escaped label). A <button>, not the inert
// <span> an ordinary file attachment gets — this one opens. The empty
// `.md-drawing-preview` is the slot `useDrawingPreviews` below fills once the
// scene has been rendered; until then (and for a drawing that can't be read)
// the chip is exactly the icon-and-name row it always was.
export function drawingChipHtml(url: string, labelHtml: string, labelText: string): string {
  const e = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  return (
    `<button type="button" class="md-drawing-ref" data-drawing="${e(url)}" ` +
    `data-drawing-name="${e(labelText)}" title="Open ${e(labelText)} in the drawing editor">` +
    `<span class="md-drawing-preview"></span>` +
    `<span class="md-drawing-label">${iconSvg(14)}` +
    `<span class="md-drawing-name">${labelHtml}</span></span></button>`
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
// up shows the drawing: the chip in a message body and the chip on a compose
// box both get a thumbnail of the scene, rendered by Excalidraw's own
// `exportToSvg` so it looks exactly like what opens when you click it.
//
// This is the one thing that makes *reading* a message with a drawing in it
// pull the Excalidraw chunk (~1.6 MB, off local disk) rather than only opening
// one. Two things keep that honest: it is still lazy — a conversation with no
// drawing in it loads nothing — and the result is memoized per attachment URL
// below, so a message re-render, or the same drawing showing in both the body
// and the composer, costs one export.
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

// …and the same thing for rendered Markdown, whose chips are HTML strings
// inside a `dangerouslySetInnerHTML` body rather than components: fill each
// chip's preview slot once its export lands. Re-runs whenever the body's HTML
// changes, since that replaces the slots this filled.
export function useDrawingPreviews(
  bodyRef: React.RefObject<HTMLElement>,
  html: string,
): void {
  useEffect(() => {
    const chips = bodyRef.current?.querySelectorAll<HTMLElement>('.md-drawing-ref[data-drawing]');
    if (!chips?.length) return;
    let live = true;
    for (const chip of chips) {
      const url = chip.dataset.drawing;
      const slot = chip.querySelector('.md-drawing-preview');
      if (!url || !slot || slot.firstChild) continue;
      drawingPreview(url).then((src) => {
        if (!live || !src || slot.firstChild) return;
        const img = document.createElement('img');
        img.src = src;
        img.alt = '';
        slot.appendChild(img);
        chip.classList.add('has-preview');
      });
    }
    return () => {
      live = false;
    };
  }, [bodyRef, html]);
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
  const sink = useContext(SinkContext);
  const [state, setState] = useState<{ scene: Scene; error?: string } | null>(null);
  const [api, setApi] = useState<import('./DrawingCanvas').CanvasApi | null>(null);
  const [copied, setCopied] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Excalidraw uses Escape itself (deselect, close its own popovers), so
      // only take it when nothing inside the canvas has focus-grabbed it —
      // i.e. when it reaches the window unhandled.
      if (e.key === 'Escape' && !e.defaultPrevented) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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

  return createPortal(
    <div className="modal-backdrop drawing-backdrop" onMouseDown={onClose}>
      <div className="drawing-modal" onMouseDown={(e) => e.stopPropagation()}>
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
            <button onClick={onClose}>Close</button>
          </span>
        </div>
        <div className="drawing-canvas">
          {state && (
            <Suspense fallback={<p className="empty">Loading the editor…</p>}>
              <DrawingCanvas scene={state.scene} theme={dark ? 'dark' : 'light'} onApi={setApi} />
            </Suspense>
          )}
        </div>
      </div>
    </div>,
    document.body,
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
