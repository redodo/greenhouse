import React, { useCallback, useMemo, useRef, useState } from 'react';
import ImageModal from './ImageModal';
import { FileIcon } from './icons';
import {
  DrawingIcon,
  DrawingSinkProvider,
  DrawingThumb,
  isDrawingName,
  nextDrawingName,
  useDrawingModal,
} from './drawing';
import type { DrawingTarget } from './drawing';

// Downscale + re-encode a picked/pasted screenshot, and hand back the encoded
// *bytes* — what `saveAttachment` writes into the shared attachments store, so
// the message itself only ever holds the resulting `attachment://img/…` URL.
// The downscale caps what a paste of a 6K display costs both that store and the
// file the agent is handed in its clone.
export async function encodeImage(
  file: File,
  maxDim = 1600,
): Promise<{ bytes: Uint8Array; ext: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas unsupported');
  ctx.drawImage(bitmap, 0, 0, w, h);
  const png = file.type === 'image/png';
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, png ? 'image/png' : 'image/jpeg', 0.85),
  );
  if (!blob) throw new Error('canvas encode failed');
  return { bytes: new Uint8Array(await blob.arrayBuffer()), ext: png ? '.png' : '.jpg' };
}

// Every file dropped/pasted/picked (images AND regular files); addFiles below
// sorts each one into an image thumbnail or a filename chip by its MIME.
export function filesFrom(list: DataTransferItemList | FileList | null | undefined): File[] {
  if (!list) return [];
  const files: File[] = [];
  for (const item of Array.from(list as Iterable<DataTransferItem | File>)) {
    const file = 'getAsFile' in item ? item.getAsFile() : item;
    if (file) files.push(file);
  }
  return files;
}

// A regular file is stored verbatim (no downscale), so cap it — matches the
// orchestrator's copy-out ceiling (attachments.ts MAX_BYTES).
const MAX_FILE_BYTES = 15 * 1024 * 1024;

// `name` present → a regular file (rendered as a filename chip, no preview);
// absent → an image (thumbnail). The `url` is what rides in the message on send:
// an `attachment://<bucket>/<uuid>.<ext>` reference into the shared
// ~/.greenhouse/attachments store for both kinds — `file/` for a regular file,
// `img/` for a screenshot — so the bytes stay out of the message (see
// useAttachments.addFiles). A message composed before screenshots moved into the
// store holds an inline `data:` URI there instead, and still renders.
export type Attachment = { id: number; url: string; name?: string };
// An attachment as a composed text holds it, before it has an id on a strip.
type StoredAttachment = Omit<Attachment, 'id'>;

const SCREENSHOT_LINE = /^!\[screenshot\]\((.+)\)$/;
// A regular-file attachment line (withAttachments): a Markdown *link* (not an
// image) whose target is an inline data: URI or a stored attachment:// URL, with
// the filename as the link text. Distinct from the image line and from an
// ordinary http(s) link a human might type.
const FILE_LINE = /^\[([^\]]+)\]\((data:[^)]+|attachment:\/\/[^)]+)\)$/;

// Keep a filename from breaking the `[name](url)` link syntax splitAttachments
// reads back (brackets/newlines) while leaving it readable.
const sanitizeName = (name: string) => name.replace(/[[\]\r\n]+/g, '_').trim() || 'file';

// Reverse of withAttachments below: pull a trailing block of attachment
// Markdown (screenshot images and file links) back off a composed text, e.g. a
// draft request's saved request_text or a conversation composer's saved draft
// (composer-draft.ts). Used to re-seed the attachment strip when reopening
// either, so a previously-attached screenshot shows as a thumbnail
// and a file as its chip again, instead of as raw Markdown in the text box.
export function splitAttachments(text: string): {
  text: string;
  attachments: StoredAttachment[];
} {
  const lines = text.replace(/\n+$/, '').split('\n');
  const attachments: StoredAttachment[] = [];
  let end = lines.length;
  while (end > 0) {
    const line = lines[end - 1];
    const img = SCREENSHOT_LINE.exec(line);
    if (img) {
      attachments.unshift({ url: img[1] });
      end--;
      continue;
    }
    const file = FILE_LINE.exec(line);
    if (file) {
      attachments.unshift({ url: file[2], name: file[1] });
      end--;
      continue;
    }
    break;
  }
  return { text: lines.slice(0, end).join('\n').trim(), attachments };
}

// Slack-style attachments for a comment box: pasted/dropped/picked images and
// files collect in a list previewed inside the box, between the field and its
// bar (AttachmentStrip), not inline in the text, and are appended to the outgoing text on send (mcp-contract.md
// §7). Both kinds are saved to the shared ~/.greenhouse/attachments store via the
// main process, and what the text gets is the Markdown for that store URL — an
// image for a screenshot (`attachment://img/…`), a link for a regular file
// (`attachment://file/…`). So the bytes stay out of the message text, the DB row,
// the `task:updated` that row rides on and every IPC payload that carries it,
// exactly like an agent-produced attachment.
//
// `initial` may be a function, for a caller that has to read its list from
// somewhere (the conversation composer's saved draft) and should only pay for
// that read once, at mount, rather than on every render.
export function useAttachments(
  initial: StoredAttachment[] | (() => StoredAttachment[]) = [],
) {
  const [attachments, setAttachments] = useState<Attachment[]>(() =>
    (typeof initial === 'function' ? initial() : initial).map((a, i) => ({ id: i + 1, url: a.url, name: a.name })),
  );
  const seq = useRef(attachments.length + 1);
  // Bumped on every change to the list, including one that leaves the *set* of
  // entries alone: re-editing a drawing already on the strip swaps that entry's
  // url in place under the same id (see `put`), so a surface that autosaves the
  // composed text — DraftDetail — can't watch the ids to know something changed.
  // A counter rather than a key built from the urls, which would have to be
  // rebuilt on every render for a change it catches once.
  const [revision, setRevision] = useState(0);
  const bump = useCallback(() => setRevision((r) => r + 1), []);
  // Why a file wasn't attached, shown on the strip (where the chip would have
  // appeared) rather than in a native alert: it fires from inside a compose box
  // the human is mid-sentence in, so it belongs next to the strip instead of
  // modal over the whole window.
  const [rejected, setRejected] = useState<string | null>(null);
  const addFiles = (files: File[] | FileList) => {
    setRejected(null);
    for (const f of Array.from(files)) {
      if (f.type.startsWith('image/')) {
        encodeImage(f)
          .then(({ bytes, ext }) => window.api.saveAttachment(`screenshot${ext}`, bytes))
          .then((url) => {
            setAttachments((prev) => [...prev, { id: seq.current++, url }]);
            bump();
          })
          .catch(() => {});
      } else {
        if (f.size > MAX_FILE_BYTES) {
          setRejected(
            `"${f.name}" is too large to attach (${Math.ceil(f.size / 1024 / 1024)} MB; ` +
              `limit ${MAX_FILE_BYTES / 1024 / 1024} MB).`,
          );
          continue;
        }
        const name = sanitizeName(f.name);
        f.arrayBuffer()
          .then((buf) => window.api.saveAttachment(name, new Uint8Array(buf)))
          .then((url) => {
            setAttachments((prev) => [...prev, { id: seq.current++, url, name }]);
            bump();
          })
          .catch(() => {});
      }
    }
  };
  // The list as it is right now, for the two changes that have to know what they
  // are replacing before React has re-rendered (`remove`, and `put`'s in-place
  // swap — the latter is memoized, so its closure would otherwise hold whatever
  // the list was when the drawing sink was made).
  const listRef = useRef(attachments);
  listRef.current = attachments;
  // Taking a chip off the box drops the file behind it too (mcp-contract.md §7).
  // The store holds what a message references, and a paste the human took back
  // is referenced by nothing — the orchestrator confirms that before it unlinks
  // anything, so a url a saved draft still holds survives here and goes when
  // that draft's own autosave rewrites its text without it.
  //
  // Fire-and-forget, and never in the way of the removal itself: one file that
  // outlives its chip is a stray file, while a throw here would take the pane
  // down through its error boundary. Which is also why the call is reached
  // defensively — a strip renders anywhere a compose box does, including the
  // surfaces that stand alone with no preload behind them.
  const release = (url?: string): void => {
    if (!url?.startsWith('attachment://')) return;
    window.api?.deleteAttachment?.(url).catch(() => {});
  };
  const remove = (id: number) => {
    release(listRef.current.find((a) => a.id === id)?.url);
    setAttachments((prev) => prev.filter((a) => a.id !== id));
    bump();
  };
  const clear = () => {
    setAttachments([]);
    setRejected(null);
    bump();
  };
  // Attach a file that is already in the store — the drawing editor's "Copy to
  // message" (drawing.tsx), which has done its own saveAttachment, or a
  // widget's screenshot (WidgetCard), which comes without a name and so is put
  // as an image. `replaceId`
  // updates an entry in place instead of adding a second one, so re-opening a
  // drawing already on the composer and copying again keeps one attachment.
  // useCallback because this one is handed down through a context (the drawing
  // sink): a fresh identity every render would re-render the whole conversation
  // timeline under it on every keystroke in the compose box.
  const put = useCallback(
    (name: string | undefined, url: string, replaceId?: number) => {
      const replaced = replaceId != null ? listRef.current.find((a) => a.id === replaceId) : undefined;
      // A re-edited drawing is saved as a new file, so the one it stands in for
      // is now referenced by nothing — the same release a removed chip gets.
      if (replaced && replaced.url !== url) release(replaced.url);
      setAttachments((prev) =>
        replaceId != null && prev.some((a) => a.id === replaceId)
          ? prev.map((a) => (a.id === replaceId ? { ...a, url, name } : a))
          : [...prev, { id: seq.current++, url, name }],
      );
      bump();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bump],
  );
  // The outgoing text: body first, attachments after it (below the comment).
  const withAttachments = (text: string) => {
    const t = text.trim();
    if (attachments.length === 0) return t;
    const lines = attachments.map((a) =>
      a.name != null ? `[${a.name}](${a.url})` : `![screenshot](${a.url})`,
    );
    return `${t}${t ? '\n\n' : ''}${lines.join('\n')}\n`;
  };
  return {
    attachments,
    /** Increments on every change to the list — what an autosaving composer watches. */
    revision,
    isEmpty: attachments.length === 0,
    addFiles,
    put,
    remove,
    clear,
    withAttachments,
    /** The last file the strip refused, and the way to dismiss that message. */
    rejected,
    dismissRejected: () => setRejected(null),
  };
}

export type Attachments = ReturnType<typeof useAttachments>;

// The drawing editor a compose box can open, for the two places one opens *from*
// a compose box: the toolbar's drawing button (a new scene) and a `.excalidraw`
// chip already on the strip (keep editing that one). One modal shared between
// them, whose sink is this box's own attachment list — whatever sink an enclosing
// surface provides for the chips in its message bodies, a drawing opened here
// belongs here (which is also what makes a composer with no provider at all — a
// new request, the review's own note box — work without one).
export function useComposerDrawing(attach: Attachments): {
  open: (target: DrawingTarget) => void;
  openNew: () => void;
  modal: React.ReactElement;
} {
  const drawing = useDrawingModal();
  const sink = useMemo(() => ({ put: attach.put }), [attach.put]);
  const names = attach.attachments.map((a) => a.name);
  return {
    open: drawing.open,
    openNew: () => drawing.open({ url: null, name: nextDrawingName(names) }),
    modal: <DrawingSinkProvider value={sink}>{drawing.modal}</DrawingSinkProvider>,
  };
}

// The Slack-style preview row under a comment box: an image shows as a
// thumbnail (click to enlarge), a regular file as a filename chip (no preview);
// each has a remove button. Nothing here is an action of its own — starting a
// drawing is a button on the box's own toolbar (comment-box.tsx), which is what
// hands `onOpenDrawing` down for the one chip that *is* clickable.
export function AttachmentStrip({
  attach,
  // A `.excalidraw` chip on the strip reopens the editor on that drawing —
  // "click it again to keep editing, until the message is sent". Copying again
  // replaces this entry rather than adding another (useAttachments.put).
  onOpenDrawing,
}: {
  attach: Attachments;
  onOpenDrawing: (target: DrawingTarget) => void;
}): React.ReactElement | null {
  const [enlarged, setEnlarged] = useState<{ src: string; rect: DOMRect } | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  // The strip's image thumbnails (file chips have no preview), in strip order —
  // what ←/→ steps through once one is enlarged.
  const thumbs = (): HTMLImageElement[] =>
    Array.from(stripRef.current?.querySelectorAll<HTMLImageElement>('.attach-thumb img') ?? []);
  // Nothing attached, nothing to preview: the strip used to always hold the
  // "New drawing" button, so it was never empty — now that that lives on the
  // toolbar, an empty strip is just a gap inside the box. A refused file still
  // has to say why, though, and this is where its chip would have gone.
  if (attach.isEmpty && !attach.rejected) return null;
  return (
    <div className="attach-strip" ref={stripRef}>
      {attach.rejected && (
        <div className="attach-rejected" role="alert">
          <span>{attach.rejected}</span>
          <button type="button" title="Dismiss" onClick={attach.dismissRejected}>
            ✕
          </button>
        </div>
      )}
      {attach.attachments.map((a) =>
        a.name != null ? (
          <div
            className={`attach-file${isDrawingName(a.name) ? ' attach-drawing' : ''}`}
            key={a.id}
            title={isDrawingName(a.name) ? `${a.name} — click to keep editing` : a.name}
            onClick={
              isDrawingName(a.name)
                ? () => onOpenDrawing({ url: a.url, name: a.name!, attachmentId: a.id })
                : undefined
            }
          >
            <span className="attach-file-icon">
              {isDrawingName(a.name) ? (
                <DrawingThumb
                  url={a.url}
                  alt={`preview of ${a.name}`}
                  fallback={<DrawingIcon size={15} />}
                />
              ) : (
                <FileIcon />
              )}
            </span>
            <span className="attach-file-name">{a.name}</span>
            <button
              type="button"
              className="attach-file-remove"
              title="Remove attachment"
              onClick={(e) => {
                e.stopPropagation();
                attach.remove(a.id);
              }}
            >
              ✕
            </button>
          </div>
        ) : (
          <div className="attach-thumb" key={a.id}>
            <img
              src={a.url}
              alt="attached screenshot"
              // Keep the caret in the compose box (same trick as the box's own
              // toolbar buttons). Nothing about *opening* needs this — the
              // lightbox takes the focus either way — but a press on a
              // non-focusable <img> blurs the composer to <body> before the
              // lightbox mounts, so there is no caret left for it to hand back
              // on close (measured: focus is `body` afterwards, not the box).
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) =>
                setEnlarged({ src: a.url, rect: e.currentTarget.getBoundingClientRect() })
              }
            />
            <button
              type="button"
              className="attach-remove"
              title="Remove attachment"
              onClick={() => attach.remove(a.id)}
            >
              ✕
            </button>
          </div>
        ),
      )}
      {enlarged && (
        <ImageModal
          src={enlarged.src}
          sourceRect={enlarged.rect}
          images={attach.attachments.filter((a) => a.name == null).map((a) => a.url)}
          rectFor={(i) => thumbs()[i]?.getBoundingClientRect() ?? null}
          onClose={() => setEnlarged(null)}
        />
      )}
    </div>
  );
}
