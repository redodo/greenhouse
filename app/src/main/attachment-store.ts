// The attachments store, `<homeDir>/attachments`: where the orchestrator copies
// each image/doc an agent attaches out of its container as `{uuid}.{ext}` (see
// orchestrator attachments.js) and where a human's own file attachment is
// persisted (`save-attachment` in index.ts). Resolving a URL into it is the
// security-relevant part, so it lives here rather than inline at each of the
// call sites that needs it — and here it's testable, since nothing in this
// module imports `electron` (see vitest.config.ts).
import fs from 'fs';
import path from 'path';
import { resolveHomeDir } from './home-dir';

export const attachmentsDir =
  process.env.GREENHOUSE_ATTACHMENTS_DIR || path.join(resolveHomeDir(), 'attachments');

export const ATTACHMENT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

// Resolve an `attachment://<kind>/<name>` URL to the file it names in the store,
// or null if it doesn't name one. Names are only ever `<uuid>.<ext>`, so require
// exactly that shape (`allow` narrows the extension further for a caller that
// only serves some types): no path separators, no `..`, nothing to traverse
// with. (URL parsing already collapses `../` and basename() strips any leading
// path; the containment check is the explicit guarantee.)
export function attachmentFile(url: string, allow = /^[a-f0-9-]+\.[a-z0-9]+$/i): string | null {
  let name: string;
  try {
    name = path.basename(new URL(url).pathname);
  } catch {
    return null;
  }
  if (!allow.test(name)) return null;
  const file = path.join(attachmentsDir, name);
  if (path.dirname(path.resolve(file)) !== path.resolve(attachmentsDir)) return null;
  return file;
}

// The bytes behind an <img> in the app, for the context menu's "Save image as…".
// The two schemes the renderer's img-src CSP allows are the only ones that can
// be here: an agent's copied-out attachment (read back off disk) and a human's
// pasted screenshot (decoded from the inline data: URI). Anything else — an
// http(s) image is never even rendered (markdown.tsx) — yields null, and the
// menu leaves the entry out.
const DATA_IMAGE = /^data:image\/([a-zA-Z0-9.+-]+);base64,(.*)$/s;

export async function imageBytes(src: string): Promise<{ data: Buffer; ext: string } | null> {
  const inline = DATA_IMAGE.exec(src);
  if (inline) {
    const sub = inline[1].toLowerCase();
    return {
      data: Buffer.from(inline[2], 'base64'),
      ext: sub === 'jpeg' ? 'jpg' : sub.replace('+xml', ''),
    };
  }
  if (!src.startsWith('attachment://')) return null;
  const file = attachmentFile(src);
  if (!file) return null;
  try {
    return { data: await fs.promises.readFile(file), ext: path.extname(file).slice(1).toLowerCase() || 'png' };
  } catch {
    return null;
  }
}
