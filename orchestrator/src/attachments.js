import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// mcp-contract.md §7: an agent attaches a screenshot by saving it to a file and
// referencing it with a plain Markdown image — `![state](.agent/foo.png)` or an
// absolute path like `![state](/tmp/foo.png)`. extractAttachments copies each
// referenced file *out of the container* (podman cp) into the host-side
// attachments store as `{uuid}.{ext}` and rewrites the Markdown to an
// `attachment://` URL the renderer can load. This MUST run before the text is
// stored: the container/workspace are destroyed on Adopt/Merge, so the file has
// to be pulled into Greenhouse's own storage while the container is still up
// (which it is — a signal is processed before the container freezes). Reading
// via podman keeps it inside the container's mount namespace, so nothing on the
// host is reachable no matter what path (or symlink) the agent references.
const EXT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  // SVG is safe here because it only ever reaches the renderer as the `src` of
  // an <img> data: URI (see markdown.tsx), and browsers don't run scripts or
  // fetch external refs for SVGs loaded that way — plus the img-src 'self'
  // data: CSP blocks any network access regardless.
  '.svg': 'image/svg+xml',
};

const MAX_BYTES = 15 * 1024 * 1024; // generous ceiling; just a safety net, not a crop
const CONTAINER_REPO_ROOT = '/workspace/repo';
export const ATTACHMENT_SCHEME = 'attachment';

// A Markdown image `![alt](src ...)` split into (prefix, src, suffix) so the src
// can be swapped while the alt text and any "title" are preserved verbatim.
const MD_IMAGE_RE = /(!\[[^\]]*\]\(\s*)(<[^>]+>|[^)\s]+)([^)]*\))/g;

// Srcs left untouched: an external link (the review UI never fetches these) or
// a human-pasted inline image. Everything else is a path to a file in the
// agent's container. `attachment:` is intentionally NOT passed through: an agent
// must never reference an existing attachment (that would let it embed another
// conversation's), so such a src falls through and fails the copy-out below —
// the in-container validator already rejects it before it reaches here.
function isPassthroughSrc(src) {
  return /^(https?:|data:)/i.test(src);
}

// Copy one file out of the container into `destPath`. `podman cp` reads inside
// the container's mount namespace, so a symlink there can only ever point at
// another container file — the host is unreachable. Injectable so callers/tests
// can supply their own copier. Throws if the file isn't in the container.
function podmanCopyOut(container, containerPath, destPath) {
  execFileSync('podman', ['cp', `${container}:${containerPath}`, destPath], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}

// Copy one referenced container file into the store, returning either
// { url } (an `attachment://` URL) or { error } (a short reason). Relative refs
// resolve against the checkout root the agent works in; an absolute container
// path (e.g. /tmp/shot.png) is used as-is.
function storeContainerFile(src, { container, attachmentsDir, copyOut = podmanCopyOut }) {
  const ext = path.extname(src).toLowerCase();
  if (!EXT_MIME[ext]) return { error: `unsupported image type "${src}"` };
  const containerPath = path.posix.isAbsolute(src)
    ? src
    : path.posix.join(CONTAINER_REPO_ROOT, src);
  const name = `${randomUUID()}${ext}`;
  const dest = path.join(attachmentsDir, name);
  try {
    fs.mkdirSync(attachmentsDir, { recursive: true });
    copyOut(container, containerPath, dest);
  } catch {
    return { error: `could not read "${src}" from the container` };
  }
  try {
    if (fs.statSync(dest).size > MAX_BYTES) {
      fs.rmSync(dest, { force: true });
      return { error: `file too large "${src}"` };
    }
  } catch {
    /* stat failure is non-fatal — the file was written, keep the reference */
  }
  return { url: `${ATTACHMENT_SCHEME}://img/${name}` };
}

// Rewrite every Markdown image in `text` that points at a container file: copy
// the file out into `attachmentsDir` as `{uuid}.{ext}` and swap the src for an
// `attachment://` URL the renderer resolves. Runs host-side in applySignal
// before the message is stored, while the container is still alive.
export function extractAttachments(text, ctx) {
  if (!text || !ctx.container || !text.includes('![')) return text;
  return text.replace(MD_IMAGE_RE, (match, prefix, rawSrc, suffix) => {
    const src = rawSrc.replace(/^<|>$/g, '').trim();
    if (!src || isPassthroughSrc(src)) return match;
    const r = storeContainerFile(src, ctx);
    return r.url ? `${prefix}${r.url}${suffix}` : `(attachment error: ${r.error})`;
  });
}

// serve_preview's `poster` is a bare src (not Markdown), so it's extracted on
// its own. On failure the original value is left as-is — the preview card just
// renders without a poster rather than the whole signal failing.
export function extractPoster(value, ctx) {
  if (!value || !ctx.container || isPassthroughSrc(value)) return value;
  const r = storeContainerFile(value.trim(), ctx);
  return r.url || value;
}

// The mirror image of resolveAttachments above, for the other direction: a
// turn's prompt text (built from the human's request/comments/answers) may
// itself carry attachments the human added in the review UI:
//   - a screenshot, as `![alt](data:image/...;base64,...)` (inline in the text)
//   - a regular file, as `[name.ext](attachment://file/<uuid>.<ext>)` (a
//     reference into the shared attachments store — the bytes live there, not
//     in the message)
// Handed to the model verbatim, a screenshot's base64 is tens of thousands of
// tokens of prompt noise, and a bare `attachment://` URL is a dead reference the
// container can't open. Since the workspace is a real directory the container
// already has mounted, materialize each one as a real file under the task's own
// workspace and swap the reference for a plain relative path the agent can open
// with its own file tools (a regular file can then be fed straight into whatever
// it's building, as program input): a screenshot's base64 is decoded to a keyed
// image file; a stored regular file is copied out of the attachments store,
// keeping its original filename so the agent can refer to it. Unlike
// resolveAttachments, this never has to run before storage — the DB/review UI
// keep the original reference forever (that's what renders the human's comment);
// this only rewrites the text actually handed to `claude -p`, computed fresh
// each turn from workspace files that are themselves recreated every turn, so
// it's safe to call repeatedly (retries, resumed turns) without needing to
// dedupe against earlier writes.
const SCREENSHOT_DATA_RE = /!\[([^\]]*)\]\((data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+)\)/gi;
const FILE_STORE_RE = /\[([^\]]*)\]\((attachment:\/\/file\/[^)\s]+)\)/gi;
// A stored attachment name is only ever `<uuid>.<ext>` (main/attachments.js
// mint them). Enforce that before reading, so a crafted src can't traverse out
// of the store.
const STORE_NAME_RE = /^[a-f0-9-]+\.[a-z0-9]+$/i;
const MIME_EXT = Object.fromEntries(Object.entries(EXT_MIME).map(([ext, mime]) => [mime, ext]));
const REVIEW_ATTACHMENTS_DIR = path.join('.agent', 'review-attachments');

export function mountEmbeddedAttachments(text, repoRoot, keyPrefix, attachmentsDir) {
  if (!text || !repoRoot) return text;
  let n = 0;
  const materialize = (relPath, writer) => {
    try {
      const abs = path.join(repoRoot, relPath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      writer(abs);
      return relPath;
    } catch {
      return null; // best-effort: leave the original reference in place
    }
  };
  // Screenshots: inline base64 → a keyed image file.
  if (text.includes('data:image/')) {
    text = text.replace(SCREENSHOT_DATA_RE, (match, alt, dataUri) => {
      const mime = dataUri.slice('data:'.length, dataUri.indexOf(';'));
      const relPath = path.join(REVIEW_ATTACHMENTS_DIR, `${keyPrefix}-${n}${MIME_EXT[mime.toLowerCase()] || '.png'}`);
      const b64 = dataUri.slice(dataUri.indexOf(',') + 1);
      const out = materialize(relPath, (abs) => fs.writeFileSync(abs, Buffer.from(b64, 'base64')));
      if (out) n++;
      return out ? `![${alt}](${out})` : match;
    });
  }
  // Regular files: copy out of the attachments store, keeping the human's
  // original filename (from the link text) so the agent can refer to it.
  if (attachmentsDir && text.includes('attachment://file/')) {
    text = text.replace(FILE_STORE_RE, (match, label, url) => {
      const storeName = path.basename(url);
      if (!STORE_NAME_RE.test(storeName)) return match;
      const base = path.basename(label || '').replace(/[^\w.\-]+/g, '_');
      const ext = path.extname(base) || path.extname(storeName) || '';
      const stem = (ext ? base.slice(0, base.length - ext.length) : base) || 'file';
      const relPath = path.join(REVIEW_ATTACHMENTS_DIR, `${keyPrefix}-${n}-${stem}${ext}`);
      const src = path.join(attachmentsDir, storeName);
      const out = materialize(relPath, (abs) => fs.copyFileSync(src, abs));
      if (out) n++;
      return out ? `[${label}](${out})` : match;
    });
  }
  return text;
}
