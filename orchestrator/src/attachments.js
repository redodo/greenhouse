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
