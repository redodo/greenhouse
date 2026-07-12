import React, { useRef } from 'react';

// Downscale + re-encode a picked/pasted screenshot so it stays well under the
// exec argv limit once base64-encoded and embedded in a comment/summary (the
// text ends up as a `claude -p` CLI argument — see orchestrator/src/podman.js).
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

function imageFilesFrom(list: DataTransferItemList | FileList | null | undefined): File[] {
  if (!list) return [];
  const files: File[] = [];
  for (const item of Array.from(list as Iterable<DataTransferItem | File>)) {
    const file = 'getAsFile' in item ? item.getAsFile() : item;
    if (file && file.type.startsWith('image/')) files.push(file);
  }
  return files;
}

// Paste/drop/pick a screenshot into a comment box: converts it to a
// (downscaled) data URL and appends it as a Markdown image to the text, so it
// rides along in the same free-text field as everything else (mcp-contract.md
// "Screenshots" convention).
export function useImageAttach(text: string, setText: (s: string) => void) {
  const append = async (file: File) => {
    const url = await fileToDataUrl(file);
    setText(`${text}${text.trim() ? '\n\n' : ''}![screenshot](${url})\n`);
  };
  const onPaste = (e: React.ClipboardEvent) => {
    const files = imageFilesFrom(e.clipboardData?.items);
    if (!files.length) return;
    e.preventDefault();
    files.forEach(append);
  };
  const onDrop = (e: React.DragEvent) => {
    const files = imageFilesFrom(e.dataTransfer?.files);
    if (!files.length) return;
    e.preventDefault();
    files.forEach(append);
  };
  const inputRef = useRef<HTMLInputElement>(null);
  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    Array.from(e.target.files ?? []).forEach(append);
    e.target.value = '';
  };
  return { onPaste, onDrop, pick: () => inputRef.current?.click(), inputRef, onPick };
}

export function AttachImageButton({
  attach,
  title = 'Attach a screenshot',
}: {
  attach: ReturnType<typeof useImageAttach>;
  title?: string;
}): React.ReactElement {
  return (
    <>
      <button type="button" className="attach-img-btn" title={title} onClick={attach.pick}>
        📷
      </button>
      <input
        ref={attach.inputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: 'none' }}
        onChange={attach.onPick}
      />
    </>
  );
}
