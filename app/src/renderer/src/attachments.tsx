import React, { useRef, useState } from 'react';
import ImageModal from './ImageModal';
import { FileIcon } from './icons';

// Downscale + re-encode a picked/pasted screenshot so it stays well under the
// exec argv limit once base64-encoded and embedded in a comment (the text
// ends up as a `claude -p` CLI argument — see orchestrator/src/podman.js).
export async function fileToDataUrl(file: File, maxDim = 1600): Promise<string> {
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
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  return canvas.toDataURL(type, 0.85);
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
// orchestrator's copy-out ceiling (attachments.js MAX_BYTES).
const MAX_FILE_BYTES = 15 * 1024 * 1024;

// `name` present → a regular file (rendered as a filename chip, no preview);
// absent → an image (thumbnail). The `url` is what rides in the message on send:
// for a regular file it's an `attachment://file/<uuid>.<ext>` reference into the
// shared ~/.greenhouse/attachments store (its bytes are NOT base64'd into the
// message — see useAttachments.addFiles); for a screenshot it's the human's
// inline data: URI, as it has always been.
export type Attachment = { id: number; url: string; name?: string };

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
// draft's saved request_text. Used to re-seed the attachment strip when
// reopening a draft, so a previously-attached screenshot shows as a thumbnail
// and a file as its chip again, instead of as raw Markdown in the text box.
export function splitAttachments(text: string): {
  text: string;
  attachments: Array<{ url: string; name?: string }>;
} {
  const lines = text.replace(/\n+$/, '').split('\n');
  const attachments: Array<{ url: string; name?: string }> = [];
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
// files collect in a list previewed below the box (AttachmentStrip), not inline
// in the text, and are appended to the outgoing text on send (mcp-contract.md
// §7). A screenshot is re-encoded and appended as a Markdown data: image (small,
// unchanged from before); a regular file is instead saved to the shared
// ~/.greenhouse/attachments store via the main process and appended as a Markdown
// link to its `attachment://file/<uuid>.<ext>` URL — so a potentially large file
// is never base64'd into the message text, DB, or IPC payload, exactly like an
// agent-produced attachment.
export function useAttachments(initial: Array<{ url: string; name?: string }> = []) {
  const [attachments, setAttachments] = useState<Attachment[]>(() =>
    initial.map((a, i) => ({ id: i + 1, url: a.url, name: a.name })),
  );
  const seq = useRef(initial.length + 1);
  const addFiles = (files: File[] | FileList) => {
    for (const f of Array.from(files)) {
      if (f.type.startsWith('image/')) {
        fileToDataUrl(f)
          .then((url) => setAttachments((prev) => [...prev, { id: seq.current++, url }]))
          .catch(() => {});
      } else {
        if (f.size > MAX_FILE_BYTES) {
          alert(
            `"${f.name}" is too large to attach (${Math.ceil(f.size / 1024 / 1024)} MB; ` +
              `limit ${MAX_FILE_BYTES / 1024 / 1024} MB).`,
          );
          continue;
        }
        const name = sanitizeName(f.name);
        f.arrayBuffer()
          .then((buf) => window.api.saveAttachment(name, new Uint8Array(buf)))
          .then((url) => setAttachments((prev) => [...prev, { id: seq.current++, url, name }]))
          .catch(() => {});
      }
    }
  };
  const remove = (id: number) => setAttachments((prev) => prev.filter((a) => a.id !== id));
  const clear = () => setAttachments([]);
  // The outgoing text: body first, attachments after it (below the comment).
  const withAttachments = (text: string) => {
    const t = text.trim();
    if (attachments.length === 0) return t;
    const lines = attachments.map((a) =>
      a.name != null ? `[${a.name}](${a.url})` : `![screenshot](${a.url})`,
    );
    return `${t}${t ? '\n\n' : ''}${lines.join('\n')}\n`;
  };
  return { attachments, isEmpty: attachments.length === 0, addFiles, remove, clear, withAttachments };
}

export type Attachments = ReturnType<typeof useAttachments>;

// The Slack-style preview row under a comment box: an image shows as a
// thumbnail (click to enlarge), a regular file as a filename chip (no preview);
// each has a remove button.
export function AttachmentStrip({ attach }: { attach: Attachments }): React.ReactElement | null {
  const [enlarged, setEnlarged] = useState<{ src: string; rect: DOMRect } | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  // The strip's image thumbnails (file chips have no preview), in strip order —
  // what ←/→ steps through once one is enlarged.
  const thumbs = (): HTMLImageElement[] =>
    Array.from(stripRef.current?.querySelectorAll<HTMLImageElement>('.attach-thumb img') ?? []);
  if (attach.isEmpty) return null;
  return (
    <div className="attach-strip" ref={stripRef}>
      {attach.attachments.map((a) =>
        a.name != null ? (
          <div className="attach-file" key={a.id} title={a.name}>
            <span className="attach-file-icon">
              <FileIcon />
            </span>
            <span className="attach-file-name">{a.name}</span>
            <button
              type="button"
              className="attach-file-remove"
              title="Remove attachment"
              onClick={() => attach.remove(a.id)}
            >
              ✕
            </button>
          </div>
        ) : (
          <div className="attach-thumb" key={a.id}>
            <img
              src={a.url}
              alt="attached screenshot"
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
