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
// itself carry inline `data:image/...;base64,...` screenshots the human
// pasted into the review UI. Sent as-is, that base64 becomes literal prompt
// *text* handed to the model — tens of thousands of tokens of noise for a
// sizeable PNG, same waste `sandbox-file:` exists to spare the agent on the
// way out. Since the workspace is a real directory the container already has
// mounted, we can spare the model that too: write each embedded image out as
// a real file under the task's own workspace and swap the data: URI for a
// plain relative-path Markdown image the agent can view with its own file
// tools. Unlike resolveAttachments, this never has to run before storage —
// the DB/review UI keep the original inline `data:` URI forever (that's what
// renders the human's comment); this only rewrites the text actually handed
// to `claude -p`, computed fresh each turn from workspace files that are
// themselves recreated every turn, so it's safe to call repeatedly (retries,
// resumed turns) without needing to dedupe against earlier writes.
const DATA_URI_RE = /data:(image\/(?:png|jpe?g|gif|webp|svg\+xml));base64,([A-Za-z0-9+/=]+)/gi;
const MIME_EXT = Object.fromEntries(Object.entries(EXT_MIME).map(([ext, mime]) => [mime, ext]));

export function mountEmbeddedImages(text, repoRoot, keyPrefix) {
  if (!text || !repoRoot || !text.includes('data:image/')) return text;
  let n = 0;
  return text.replace(DATA_URI_RE, (match, mime, b64) => {
    const ext = MIME_EXT[mime.toLowerCase()] || '.png';
    const relPath = path.join('.agent', 'review-attachments', `${keyPrefix}-${n++}${ext}`);
    try {
      const abs = path.join(repoRoot, relPath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.from(b64, 'base64'));
    } catch {
      return match; // best-effort: fall back to the inline data URI, still correct, just costs tokens
    }
    return relPath;
  });
}
