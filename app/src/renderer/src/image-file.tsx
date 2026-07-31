import React, { useEffect, useRef, useState } from 'react';
import ImageModal from './ImageModal';

// Showing an image *file* — the Codebase tab's file view and a file sheet, which
// both used to fall through to "Binary file — not shown" for a PNG and to the
// raw XML for an `.svg`. The bytes come from the orchestrator as a `data:` URI
// (readCodebaseImage for a repo/revision, readTaskImage for a task's clone), the
// two reads that already exist for the images a Markdown doc embeds.
//
// This is where both the extension test and the reading/caching live, so
// markdown.tsx's embedded images (docImage) and a whole-file preview can't drift
// apart on which paths count as an image or on how many round trips they cost.

// The extensions the orchestrator hands bytes back for (CODEBASE_IMAGE_MIME) —
// as an alternation, because markdown.tsx needs it inside a larger pattern.
export const IMAGE_EXT = 'png|jpe?g|gif|webp|svg';
const IMAGE_PATH_RE = new RegExp(`\\.(?:${IMAGE_EXT})$`, 'i');

export function isImagePath(p: string): boolean {
  return IMAGE_PATH_RE.test(p);
}

// Which tree the bytes are read out of — the same split as an LspSource, but
// only the two flavours an image can be read from.
export type ImageFileSource =
  | { kind: 'codebase'; projectId: string; revision: string | null }
  | { kind: 'task'; taskId: string };

export type ImageFileResult = { url?: string; error?: string };

// An IPC rejection arrives wrapped ("Error invoking remote method 'x': Error:
// the real reason") — keep just the reason. Same unwrapping as FileSheet's.
function reason(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^.*?Error:\s*/, '');
}

// A read is per (tree, path) and immutable — a blob at a commit never changes,
// and a working-tree copy changing mid-sheet isn't worth re-reading — so it's
// cached for the window's lifetime: reopening a doc, or stacking a second sheet
// on the same image, costs no round trip. Failures are cached too, so a missing
// or oversized file doesn't re-ask on every render.
const cache = new Map<string, ImageFileResult>();

export function imageFileKey(source: ImageFileSource, path: string): string {
  return source.kind === 'task'
    ? `task ${source.taskId} ${path}`
    : `repo ${source.projectId} ${source.revision ?? ''} ${path}`;
}

// What is already known about (tree, path), without starting a read — so a
// render can show a cached image immediately instead of flashing a placeholder.
export function peekImageFile(source: ImageFileSource, path: string): ImageFileResult | undefined {
  return cache.get(imageFileKey(source, path));
}

export async function readImageFile(source: ImageFileSource, path: string): Promise<ImageFileResult> {
  const key = imageFileKey(source, path);
  const hit = cache.get(key);
  if (hit) return hit;
  let result: ImageFileResult;
  try {
    const r =
      source.kind === 'task'
        ? await window.api.readTaskImage(source.taskId, path)
        : await window.api.readCodebaseImage(source.projectId, path, source.revision);
    result = { url: r.dataUrl };
  } catch (e) {
    // Missing file, past the size cap, an older orchestrator without the
    // command: all the same thing here — a notice in place of the picture.
    result = { error: reason(e) };
  }
  cache.set(key, result);
  return result;
}

// One image file, shown at the same size and with the same click-to-enlarge as
// an image embedded in any rendered Markdown: the `.md` wrapper is what buys it
// `.md img`'s cap, border and zoom-in cursor rather than a second set of rules
// that would then have to be kept in step with it.
//
// An image too large for the orchestrator to hand over (MAX_CODEBASE_IMAGE_SIZE,
// 4 MB) is a one-line notice naming why — the same shape as the "file too large"
// notice a big text file gets, rather than a partial or downscaled read.
export default function ImageFilePreview({
  source,
  path,
}: {
  source: ImageFileSource;
  path: string;
}): React.ReactElement {
  const [state, setState] = useState<ImageFileResult | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  // The effect keys off the *identity string*, not the source object: callers
  // build the source inline, so depending on it by reference would re-read (and
  // flash "Loading…") on every unrelated re-render.
  const key = imageFileKey(source, path);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  useEffect(() => {
    let live = true;
    setState(null);
    void readImageFile(sourceRef.current, path).then((r) => {
      if (live) setState(r);
    });
    return () => {
      live = false;
    };
  }, [key, path]);

  if (!state) return <p className="doc-sheet-empty">Loading…</p>;
  if (!state.url) return <p className="doc-sheet-empty">Could not show this image ({state.error}).</p>;
  return (
    <div className="md image-file">
      <img
        src={state.url}
        alt={path}
        onClick={(e) => setRect(e.currentTarget.getBoundingClientRect())}
      />
      {rect && <ImageModal src={state.url} sourceRect={rect} onClose={() => setRect(null)} />}
    </div>
  );
}
