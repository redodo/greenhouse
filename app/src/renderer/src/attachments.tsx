import React, { useRef, useState } from 'react';
import ImageModal from './ImageModal';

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

export function imageFilesFrom(list: DataTransferItemList | FileList | null | undefined): File[] {
  if (!list) return [];
  const files: File[] = [];
  for (const item of Array.from(list as Iterable<DataTransferItem | File>)) {
    const file = 'getAsFile' in item ? item.getAsFile() : item;
    if (file && file.type.startsWith('image/')) files.push(file);
  }
  return files;
}

export type Attachment = { id: number; url: string };

const SCREENSHOT_LINE = /^!\[screenshot\]\((.+)\)$/;

// Reverse of withAttachments below: pull a trailing block of screenshot
// Markdown images back off a composed text, e.g. a draft's saved
// request_text. Used to re-seed the attachment strip when reopening a draft,
// so a previously-attached screenshot shows as a thumbnail again instead of
// as a raw data: URL sitting in the text box.
export function splitAttachments(text: string): { text: string; urls: string[] } {
  const lines = text.replace(/\n+$/, '').split('\n');
  const urls: string[] = [];
  let end = lines.length;
  while (end > 0) {
    const m = SCREENSHOT_LINE.exec(lines[end - 1]);
    if (!m) break;
    urls.unshift(m[1]);
    end--;
  }
  return { text: lines.slice(0, end).join('\n').trim(), urls };
}

// Slack-style attachments for a comment box: pasted/dropped/picked images
// collect in a list previewed below the box (AttachmentStrip), not inline in
// the text, and are appended to the outgoing text as Markdown data: images
// only on send (mcp-contract.md §7 "Screenshots" convention — the wire format
// is unchanged, only the composing UX moved from inline to attached).
export function useAttachments(initialUrls: string[] = []) {
  const [images, setImages] = useState<Attachment[]>(() =>
    initialUrls.map((url, i) => ({ id: i + 1, url })),
  );
  const seq = useRef(initialUrls.length + 1);
  const addFiles = (files: File[] | FileList) => {
    for (const f of Array.from(files)) {
      fileToDataUrl(f).then((url) => setImages((prev) => [...prev, { id: seq.current++, url }]));
    }
  };
  const remove = (id: number) => setImages((prev) => prev.filter((a) => a.id !== id));
  const clear = () => setImages([]);
  // The outgoing text: body first, attachments after it (below the comment).
  const withAttachments = (text: string) => {
    const t = text.trim();
    if (images.length === 0) return t;
    return `${t}${t ? '\n\n' : ''}${images.map((a) => `![screenshot](${a.url})`).join('\n')}\n`;
  };
  return { images, isEmpty: images.length === 0, addFiles, remove, clear, withAttachments };
}

export type Attachments = ReturnType<typeof useAttachments>;

// The Slack-style preview row under a comment box: one thumbnail per attached
// image, each with a remove button.
export function AttachmentStrip({ attach }: { attach: Attachments }): React.ReactElement | null {
  const [enlarged, setEnlarged] = useState<{ src: string; rect: DOMRect } | null>(null);
  if (attach.isEmpty) return null;
  return (
    <div className="attach-strip">
      {attach.images.map((a) => (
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
      ))}
      {enlarged && (
        <ImageModal
          src={enlarged.src}
          sourceRect={enlarged.rect}
          onClose={() => setEnlarged(null)}
        />
      )}
    </div>
  );
}
