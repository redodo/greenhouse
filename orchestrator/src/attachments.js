import fs from 'node:fs';
import path from 'node:path';

// mcp-contract.md §7: agents can reference a screenshot they already saved
// inside their own workspace instead of inlining base64 in a tool call —
// `![state](sandbox-file:.agent/attachments/foo.png)`. Resolving that here,
// host-side, into the same inline `data:` URI the rest of the pipeline
// already expects means no other code (DB schema, exec-argv prompt, renderer)
// has to change. This MUST run before the text is ever stored: the workspace
// is deleted on Adopt/Merge and may be pruned on Abandon, so `repoRoot` won't
// exist forever.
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
const REF_RE = /sandbox-file:([^)\s]+)/g;

export function resolveAttachments(text, repoRoot) {
  if (!text || !repoRoot || !text.includes('sandbox-file:')) return text;
  return text.replace(REF_RE, (match, relPath) => {
    const mime = EXT_MIME[path.extname(relPath).toLowerCase()];
    if (!mime) return `(attachment error: unsupported file type "${relPath}")`;
    const abs = path.resolve(repoRoot, relPath);
    if (abs !== repoRoot && !abs.startsWith(repoRoot + path.sep)) {
      return `(attachment error: path escapes workspace "${relPath}")`;
    }
    let buf;
    try {
      buf = fs.readFileSync(abs);
    } catch {
      return `(attachment error: file not found "${relPath}")`;
    }
    if (buf.length > MAX_BYTES) {
      return `(attachment error: file too large "${relPath}")`;
    }
    return `data:${mime};base64,${buf.toString('base64')}`;
  });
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
