import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { git } from './git.ts';
import { findPoster, readDemoArchive } from './demo-archive.ts';

// mcp-contract.md §7: an agent attaches a screenshot by saving it to a file and
// referencing it with a plain Markdown image — `![state](.agent/foo.png)` or an
// absolute path like `![state](/tmp/foo.png)`. extractAttachments copies each
// referenced image *out of the container* (podman cp) into the host-side
// attachments store as `{uuid}.{ext}` and rewrites the Markdown to an
// `attachment://` URL the renderer can load. This MUST run before the text is
// stored: the container/workspace are destroyed on Adopt/Merge, so the file has
// to be pulled into Greenhouse's own storage while the container is still up
// (which it is — a signal is processed before the container freezes). Reading
// via podman keeps it inside the container's mount namespace, so nothing on the
// host is reachable no matter what path (or symlink) the agent references.
//
// A Markdown *document* rides along differently (see extractLinkRefs below): a
// plain Markdown link to a `.md` file in the repo is never copied out — it's
// rewritten to a `repo-file://` URL keyed by (project, commit, path) that the
// renderer resolves live, so the human's side sheet can offer a revision
// selector instead of being stuck with a frozen snapshot.
const EXT_MIME: Record<string, string | undefined> = {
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
// The same table read the other way, for the two places that start from a MIME
// type rather than from a filename: a human's inline `data:image/...` screenshot
// (mountEmbeddedAttachments) and a visual image read's `image` content block
// (storeActivityImage). `.jpeg` is what an `image/jpeg` becomes; both spellings
// resolve back to it above.
const MIME_EXT = Object.fromEntries(Object.entries(EXT_MIME).map(([ext, mime]) => [mime, ext]));

// **Media** (mcp-contract.md §7): an audio or video file the agent saved in its
// container — a screen recording of the change, a clip of whatever the project
// itself produces — referenced either as a Markdown image
// (`![demo](/tmp/demo.webm)`, the screenshot form) or as a plain Markdown link
// (`[demo.webm](/tmp/demo.webm)`, the drawing form). Both work: which one an
// agent reaches for depends on whether it thinks of the clip as shown or as
// handed over, and the extension is what decides, exactly as it does for a
// drawing.
//
// It travels like a screenshot — copied out of the container verbatim into the
// store, no commit, `/tmp` fine — but into its own `media` bucket so a glance at
// a stored message says which kind of attachment a URL is. The renderer plays it
// inline with the browser's own controls (`<audio>`/`<video>`, markdown.tsx);
// nothing is transcoded or re-encoded on either side, so what the human hears is
// the file the agent wrote.
//
// The types themselves are the renderer's business (it hands the file to a
// player, and app/src/main/attachment-store.ts holds the MIME each is served
// with) — all this side needs is which extensions are one.
const MEDIA_SRC_RE = /\.(webm|mp3|wav)$/i;
// Shared by both passes below — a clip is the one thing either Markdown syntax
// can carry, and the bucket it lands in must not depend on which one it was.
const MEDIA_OPTS = { bucket: 'media', kind: 'media file' };

// A **terminal recording** (mcp-contract.md §7 "Terminal recordings"): an
// asciicast file (`.cast`) the agent recorded with `asciinema rec` in its
// container, referenced either way a clip can be — `![demo](/tmp/demo.cast)` or
// `[demo.cast](/tmp/demo.cast)`.
//
// It travels like a clip (copied out verbatim, `/tmp` fine, no commit) into its
// own `cast` bucket, and the two differences from one are both about what the
// file *is*: it holds the session's own output rather than encoded pixels, so
// the review replays it through a terminal emulator (app CastPlayer.tsx) instead
// of handing it to a media element, and it is text, so the ceiling is the
// 2 MB a player can parse and replay rather than the 15 MB a video may stream.
const CAST_SRC_RE = /\.cast$/i;
const CAST_MAX_BYTES = 2 * 1024 * 1024;
const CAST_OPTS = { bucket: 'cast', kind: 'terminal recording', maxBytes: CAST_MAX_BYTES };

const MAX_BYTES = 15 * 1024 * 1024; // generous ceiling; just a safety net, not a crop
const CONTAINER_REPO_ROOT = '/workspace/repo';
export const ATTACHMENT_SCHEME = 'attachment';
export const REPO_FILE_SCHEME = 'repo-file';

// A Markdown *document* reference (mcp-contract.md §7): a plain Markdown
// *link* pointing at a `.md`/`.markdown` file **in the repo** —
// `[Design notes](design/notes.md)`, normally one the agent just committed on
// the branch. Unlike a screenshot (which may live anywhere, `/tmp` included
// and is never expected to already be committed) a doc must resolve inside the
// checkout, so the reference always names something the human can also find
// in the diff. Rather than copy the file out (the screenshot mechanism), it's
// rewritten to a `repo-file://` URL keyed by (project, commit, repo-relative
// path) — the renderer reads it *live*, through the same readCodebaseFile path
// the Codebase tab uses, which is what lets DocSheet.tsx offer a revision
// selector and a doc-to-doc link resolve at that same revision. `commit` is
// the clone's tip as of this signal (`ctx.commit`); `preserveTaskRevision`
// (git.ts, invoked via `ctx.preserveRevision`) pulls it into the host repo the
// first time it's actually referenced, so the reference outlives the clone.
const DOC_SRC_RE = /\.(md|markdown)$/i;

// A **drawing** (design/excalidraw-spike.md): an Excalidraw scene — plain JSON
// — that the agent saved in its container, written as a Markdown link the same
// way a doc is: `[system.excalidraw](/tmp/system.excalidraw)`.
//
// Of the two mechanisms above it takes the *screenshot* one, not the doc one:
// the file itself is copied out of the container verbatim (storeContainerFile,
// exactly as a `.png` is) rather than left in the repo and read live at a
// commit. Nothing is rendered or rasterized on this side — the bytes copied out
// are the scene JSON the agent wrote, and the review renders it in the browser.
// It goes that way because the human is about to *replace* it: they open the
// scene, redraw it, and send a new file back, and neither end of that round
// trip is a commit on the branch, so there is no revision to pin it to.
//
// It lands under the same `attachment://file/` bucket a human's own file
// attachment uses, so the renderer, the message text and the way back to the
// agent (mountEmbeddedAttachments) are all the existing ones — the only thing
// that makes it a drawing is the extension.
const DRAWING_SRC_RE = /\.excalidraw$/i;

// A Markdown image `![alt](src ...)` split into (prefix, src, suffix) so the src
// can be swapped while the alt text and any "title" are preserved verbatim.
const MD_IMAGE_RE = /(!\[[^\]]*\]\(\s*)(<[^>]+>|[^)\s]+)([^)]*\))/g;
// The same shape for a plain link, i.e. NOT preceded by `!` — an image's own
// `[alt](…)` must not match here (it's already been rewritten by the image pass).
const MD_LINK_RE = /(?<!!)(\[[^\]]*\]\(\s*)(<[^>]+>|[^)\s]+)([^)]*\))/g;

// Srcs left untouched: an external link (the review UI never fetches these) or
// a human-pasted inline image. Everything else is a path to a file in the
// agent's container. `attachment:` is intentionally NOT passed through: an agent
// must never reference an existing attachment (that would let it embed another
// conversation's), so such a src falls through and fails the copy-out below —
// the in-container validator already rejects it before it reaches here.
function isPassthroughSrc(src: string) {
  return /^(https?:|data:)/i.test(src);
}

// Copy one file out of the container into `destPath`. `podman cp` reads inside
// the container's mount namespace, so a symlink there can only ever point at
// another container file — the host is unreachable. Injectable so callers/tests
// can supply their own copier. Throws if the file isn't in the container.
function podmanCopyOut(container: string, containerPath: string, destPath: string) {
  execFileSync('podman', ['cp', `${container}:${containerPath}`, destPath], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}

// The same copy, without blocking the event loop: an activity step's picture is
// fetched while the turn it belongs to is still streaming, so the orchestrator
// must stay responsive to the rest of that stream while podman runs.
function podmanCopyOutAsync(container: string, containerPath: string, destPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('podman', ['cp', `${container}:${containerPath}`, destPath], (err) => (err ? reject(err) : resolve()));
  });
}

// Copy one referenced container file into the store, returning either
// { url } (an `attachment://<bucket>/…` URL) or { error } (a short reason).
// Relative refs resolve against the checkout root the agent works in; an
// absolute container path (e.g. /tmp/shot.png) is used as-is. `bucket` is
// `img` for a screenshot (the type check is the image-MIME table), `media` for
// an audio/video clip, and `file` for a drawing, which lands beside a human's
// own file attachments; `kind` only names the thing in an error.
// Where a copied-out file lands and what it may weigh.
type StoreOptions = { bucket?: string; kind?: string; maxBytes?: number; ext?: string };

// What a copy-out answers with: the URL the renderer resolves, or why there is
// none.
type StoredFile = { url: string; error?: undefined } | { url?: undefined; error: string };

function storeContainerFile(
  src: string,
  { container, attachmentsDir, copyOut = podmanCopyOut }: AttachmentCtx,
  opts: StoreOptions = {},
): StoredFile {
  const { bucket = 'img', kind = 'image', maxBytes = MAX_BYTES, ext: forcedExt } = opts;
  // `forcedExt` is for a kind whose own filename cannot be the stored one: a
  // demo archive is `x.tar.gz` in the container, and every pattern that reads a
  // stored name (this module's own STORE_REF_RE, and main's attachmentFile)
  // allows exactly one extension, so a two-part one would be both unservable and
  // unreclaimable. The bucket is what says which kind it is anyway.
  const ext = forcedExt || path.extname(src).toLowerCase();
  if (bucket === 'img' && !EXT_MIME[ext]) return { error: `unsupported image type "${src}"` };
  const containerPath = path.posix.isAbsolute(src)
    ? src
    : path.posix.join(CONTAINER_REPO_ROOT, src);
  const name = `${randomUUID()}${ext}`;
  const dest = path.join(attachmentsDir, name);
  try {
    fs.mkdirSync(attachmentsDir, { recursive: true });
    copyOut(container!, containerPath, dest);
  } catch {
    return { error: `could not read the ${kind} "${src}" from the container` };
  }
  try {
    if (fs.statSync(dest).size > maxBytes) {
      fs.rmSync(dest, { force: true });
      return { error: `file too large "${src}"` };
    }
  } catch {
    /* stat failure is non-fatal — the file was written, keep the reference */
  }
  return { url: `${ATTACHMENT_SCHEME}://${bucket}/${name}` };
}

// A **visual image read**: the agent pointed its own `Read` tool at a picture —
// a screenshot it just captured, a rendered frame, a diagram — and Claude Code
// answered the call with an `image` content block instead of text, carrying the
// exact bytes it showed the model (activity.ts's 'user' branch finds it). So
// unlike everything above, nothing has to be copied *out* of the container:
// the bytes are already in the stream the orchestrator is parsing line by line,
// and this only has to put them somewhere the renderer can load them from. (The
// other agent CLI reports the path and not the bytes, so its picture *is*
// copied out, by storeActivityImageFile below, which ends up in the same place.)
//
// That somewhere is **not the attachments store**, unlike everything above it in
// this file. A step's picture is worth exactly as much as the feed it is a step
// of, and that feed is the live one: the human watches it while the agent works.
// So it lives in the request's own workspace, beside the activity.jsonl and the
// turn stream logs it is distilled from, and Adopt/Merge take it with them
// (destroyTask's rmWorkspace) instead of leaving a picture per read behind
// forever. Nothing prunes it because nothing has to.
//
// It is **content-addressed** rather than given a uuid, which is what keeps a
// feature that fires on every read from writing a file per read: an agent
// looking at the same screenshot after each tweak, a re-run turn, a re-distilled
// log all resolve to the one file. There is no cross-request collision to worry
// about either, since a request only ever looks in its own directory.
//
// Returns the URL the renderer loads it by — `attachment://act/<taskId>/<name>`,
// the same privileged scheme every other attachment is served over, with its own
// bucket saying this one is in a workspace rather than in the store
// (main/attachment-store.ts resolves both) — or null for anything unusable (an
// unknown media type, undecodable base64, a write that failed), a step without
// its picture being the fallback, never a failed turn.
const ACTIVITY_IMAGE_MAX_BYTES = 8 * 1024 * 1024; // safety net: Claude Code's own read limit is well under this
const ACTIVITY_BUCKET = 'act';
export const ACTIVITY_IMAGES_DIR = 'activity-images';
export function storeActivityImage(base64: string, mediaType: string, workspaceDir: string, taskId: string) {
  if (!base64) return null;
  return writeActivityImage(Buffer.from(String(base64), 'base64'), mediaType, workspaceDir, taskId);
}

// The picture's bytes, however they were obtained, written into the request's
// workspace under their own content address. Both callers reach it: the Claude
// stream's base64 block above, and the Codex path's copy-out below.
function writeActivityImage(buf: Buffer, mediaType: string, workspaceDir: string, taskId: string) {
  if (!workspaceDir || !taskId) return null;
  const ext = MIME_EXT[String(mediaType || '').toLowerCase()];
  if (!ext) return null;
  if (!buf.length || buf.length > ACTIVITY_IMAGE_MAX_BYTES) return null;
  const name = `${createHash('sha256').update(buf).digest('hex')}${ext}`;
  const dir = path.join(workspaceDir, ACTIVITY_IMAGES_DIR);
  const dest = path.join(dir, name);
  try {
    fs.mkdirSync(dir, { recursive: true });
    // Content-addressed, so a file that is already there is already right.
    if (!fs.existsSync(dest)) fs.writeFileSync(dest, buf);
  } catch {
    return null;
  }
  return `${ATTACHMENT_SCHEME}://${ACTIVITY_BUCKET}/${taskId}/${name}`;
}

// The same picture, for a CLI that reports the *path* the agent looked at and
// never its bytes: Codex's app-server sends an `imageView` item holding
// `{id, path}` (codex-session.ts's codexActivity), so the file has to be
// fetched before the step can show anything.
//
// It is fetched with `podman cp`, the way a message's screenshot is, rather
// than read off the /workspace bind mount. Two reasons, and the first is what
// decides it: the picture an agent looks at is usually one it has just written
// outside the clone (every real `imageView` this was built from named a file
// under /tmp), which no host path corresponds to. The second is that `podman
// cp` reads inside the container's mount namespace, so a symlink planted in the
// workspace cannot make the orchestrator read a host file the agent has no
// access to and write its bytes back into the workspace, which is mounted
// read-write in the container.
//
// Answers the URL the renderer loads the picture by, or null for anything
// unusable: an extension that is not an image's, a file that is gone or too
// large, a copy that failed. A step without its picture is the fallback, never
// a failed turn.
export async function storeActivityImageFile(
  src: string,
  {
    container,
    workspaceDir,
    taskId,
    copyOut = podmanCopyOutAsync,
  }: {
    container: string;
    workspaceDir: string;
    taskId: string;
    copyOut?: (container: string, containerPath: string, destPath: string) => Promise<void>;
  },
): Promise<string | null> {
  const ext = path.extname(String(src || '')).toLowerCase();
  const mediaType = EXT_MIME[ext];
  if (!mediaType || !container || !workspaceDir || !taskId) return null;
  const dir = path.join(workspaceDir, ACTIVITY_IMAGES_DIR);
  // A scratch name, because the content address is only known once the bytes
  // are here; the dot prefix keeps it out of readActivityImage's 64-hex shape.
  const tmp = path.join(dir, `.copy-${randomUUID()}${ext}`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    await copyOut(container, path.posix.isAbsolute(src) ? src : path.posix.join(CONTAINER_REPO_ROOT, src), tmp);
    if (fs.statSync(tmp).size > ACTIVITY_IMAGE_MAX_BYTES) return null;
    return writeActivityImage(fs.readFileSync(tmp), mediaType, workspaceDir, taskId);
  } catch {
    return null;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// The two halves of handing a stored activity image to something that is *not*
// the app: the Greenhouse API's `read_activity_image`
// (design/greenhouse-api.md §3). The app resolves the `attachment://act/…` URL
// above itself (main/attachment-store.ts) and needs neither.
//
// What a client is given is an **id, not a path**: the `<sha256>.<ext>` tail of
// that URL, no scheme, no request and no directory. It is the picture's own
// content address, so it is stable, it survives the workspaces moving, and it
// names nothing a client could walk — which is what lets bytes cross the socket
// without §5's "no verb taking or returning a filesystem path" having to be
// relaxed. What the id does NOT carry is where to look, which is why reading one
// back takes the workspaces to look in (the orchestrator hands it the ones that
// still exist — `Orchestrator#activityImage`).
//
// The 64-hex shape is also the scoping: `storeActivityImage` is the only thing
// that names a file that way, so the verb reaches activity images and nothing
// else by shape alone rather than by a check that could be forgotten.
const ACTIVITY_IMAGE_PREFIX = `${ATTACHMENT_SCHEME}://${ACTIVITY_BUCKET}/`;
const ACTIVITY_IMAGE_NAME_RE = /^[a-f0-9]{64}(\.[a-z0-9]+)$/;

/** The MIME an activity image id claims, or null if it isn't one at all. */
function activityImageMime(id: string) {
  const m = ACTIVITY_IMAGE_NAME_RE.exec(String(id ?? ''));
  return m ? (EXT_MIME[m[1]] ?? null) : null;
}

/**
 * The id for the URL `storeActivityImage` returned, or '' for anything else —
 * an item with no picture, or one whose picture came from some other bucket.
 */
export function activityImageId(url: string | null | undefined): string {
  const s = String(url ?? '');
  if (!s.startsWith(ACTIVITY_IMAGE_PREFIX)) return '';
  const [taskId, name, ...rest] = s.slice(ACTIVITY_IMAGE_PREFIX.length).split('/');
  if (!taskId || !name || rest.length) return '';
  return activityImageMime(name) ? name : '';
}

/**
 * Read one back out of the first of `workspaceDirs` that has it:
 * `{imageId, mediaType, bytes (base64), size}`, or null for an id that is not an
 * activity image's or that no live request holds any more (its own request was
 * adopted or merged, say). Never throws — this is called from the socket that
 * must not take the app's server down with it.
 */
export function readActivityImage(id: string, workspaceDirs: string[]) {
  const mediaType = activityImageMime(id);
  if (!mediaType) return null;
  for (const ws of workspaceDirs || []) {
    if (!ws) continue;
    const dir = path.join(ws, ACTIVITY_IMAGES_DIR);
    const file = path.join(dir, String(id));
    // The shape above already forbids a separator and a dot-segment; this is the
    // belt to that regex's braces, and matches what attachment-store.ts does.
    if (path.dirname(path.resolve(file)) !== path.resolve(dir)) continue;
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch {
      continue; // gone, unreadable, or never there — try the next request
    }
    return { imageId: String(id), mediaType, bytes: buf.toString('base64'), size: buf.length };
  }
  return null;
}

// Rewrite every Markdown image in `text` that points at a container file: copy
// the file out into `attachmentsDir` as `{uuid}.{ext}` and swap the src for an
// `attachment://` URL the renderer resolves. Runs host-side in applySignal
// before the message is stored, while the container is still alive.
//
// It then hands the same text to `extractLinkRefs`, which does the *other*
// Markdown syntax — and that pairing is the shape of this whole module, so:
// there are **two passes because there are two syntaxes**, `![alt](src)` and
// `[label](src)`, not because anything is copied twice. Each reference is matched
// by exactly one pass (MD_LINK_RE's `(?<!!)` keeps an image's own `[alt](…)` out
// of the link pass), so `storeContainerFile` runs at most once per reference.
// Both syntaxes can carry a file that has to be copied out of the container,
// which is why they share that one helper; what differs is which targets each
// accepts and what a *non*-copy-out target means there — the image pass takes
// images, clips, terminal recordings, widget bundles and live demos, the link pass takes
// drawings, clips and
// recordings (copied out) plus
// `.md` docs, which are deliberately NOT copied out but rewritten to a live
// `repo-file://` reference. The image pass runs first because the link pass
// reads text the image pass has already rewritten.
// Everything a copy-out pass needs about the task it is running for: the
// container to copy from, where the store is, and — for a doc reference, which is
// resolved live rather than copied — which revision of which project it names.
export type AttachmentCtx = {
  container: string | null;
  attachmentsDir: string;
  copyOut?: (container: string, containerPath: string, destPath: string) => void;
  projectId?: string;
  commit?: string | null;
  cloneDir?: string | null;
  preserveRevision?: () => void;
};

export function extractAttachments(text: string, ctx: AttachmentCtx) {
  if (!text || !ctx.container) return text;
  if (text.includes('![')) {
    text = text.replace(MD_IMAGE_RE, (match, prefix: string, rawSrc, suffix) => {
      const src = rawSrc.replace(/^<|>$/g, '').trim();
      if (!src || isPassthroughSrc(src)) return match;
      // A widget bundle, the one kind named by a scheme rather than by an
      // extension, and the one whose src is not a bare path (see WIDGET_REF_RE).
      if (WIDGET_REF_RE.test(src)) {
        const w = storeWidgetRef(src, ctx);
        return w.url ? `${prefix}${w.url}${suffix}` : `(attachment error: ${w.error})`;
      }
      // A live demo, the other kind named by a scheme: an archive Greenhouse
      // builds and serves rather than a file it displays (see storeDemoRef).
      if (DEMO_REF_RE.test(src)) {
        const d = storeDemoRef(src, ctx);
        return d.url ? `${prefix}${d.url}${suffix}` : `(attachment error: ${d.error})`;
      }
      // An audio/video clip written in the image form — copied out the same way,
      // into its own bucket (see MEDIA_SRC_RE); the alt text stays the caption.
      // A recording and a clip are both players rather than pictures, told apart
      // from an image (and from each other) by the extension alone.
      const opts = CAST_SRC_RE.test(src) ? CAST_OPTS : MEDIA_SRC_RE.test(src) ? MEDIA_OPTS : {};
      const r = storeContainerFile(src, ctx, opts);
      return r.url ? `${prefix}${r.url}${suffix}` : `(attachment error: ${r.error})`;
    });
  }
  return extractLinkRefs(text, ctx);
}

// The link half of the same mechanism — three kinds of Markdown *link* the agent
// can write, told apart by the target's extension and handled quite differently
// (a `.excalidraw` drawing and an audio/video clip are copied out like a
// screenshot; everything about the doc case below is unchanged). Any other
// link — `http(s)`, or a target that is none of those — is left exactly as
// written.
//
// The doc case (see the REPO_FILE_SCHEME comment above):
// a plain Markdown link pointing at a Markdown file in the repo — written
// either repo-relative (`[Design notes](design/notes.md)`) or as the absolute
// container path under /workspace/repo — becomes
// `[Design notes](repo-file://<project>/<commit>/<url-encoded/repo/path.md>)`.
// A path outside the repo, or one that isn't
// actually committed at `ctx.commit`, is an error, not a silent rewrite: the
// whole point is that the human can find the same file in the diff, and a
// revision-selector needs a real commit to read the file from. Runs after the
// image pass so an image's own `![alt](…)` is already rewritten (and can't
// match here anyway — MD_LINK_RE excludes a `[` preceded by `!`).
function extractLinkRefs(text: string, ctx: AttachmentCtx) {
  if (!text.includes('](')) return text;
  return text.replace(MD_LINK_RE, (match, prefix: string, rawSrc) => {
    const src = rawSrc.replace(/^<|>$/g, '').trim();
    if (!src || isPassthroughSrc(src)) return match;
    // A drawing: copy the scene file out of the container verbatim, the way the
    // image pass above copies a screenshot out (see DRAWING_SRC_RE) — rather
    // than leaving it in the repo to be read live at a commit, the way a doc is.
    if (DRAWING_SRC_RE.test(src)) {
      const r = storeContainerFile(src, ctx, { bucket: 'file', kind: 'drawing' });
      return r.url ? `${prefix}${r.url})` : `(drawing error: ${r.error})`;
    }
    // A clip or a terminal recording linked rather than embedded
    // (`[demo.webm](/tmp/demo.webm)`): copied out like a drawing, and the
    // renderer plays it either way — the link text becomes the player's label
    // instead of a caption.
    if (MEDIA_SRC_RE.test(src) || CAST_SRC_RE.test(src)) {
      const r = storeContainerFile(src, ctx, CAST_SRC_RE.test(src) ? CAST_OPTS : MEDIA_OPTS);
      return r.url ? `${prefix}${r.url})` : `(attachment error: ${r.error})`;
    }
    // A doc link may name one of its headings (`design/notes.md#results`). The
    // fragment is not part of the file's path: it is checked and encoded without
    // it, then appended to the rewritten URL unchanged, and the side sheet scrolls
    // to the heading whose GitHub-style slug it is (markdown-toc.tsx's findHeading).
    const hash = src.indexOf('#');
    const file = hash === -1 ? src : src.slice(0, hash);
    const fragment = hash === -1 ? '' : src.slice(hash);
    if (!DOC_SRC_RE.test(file) || !ctx.commit) return match;
    const abs = path.posix.isAbsolute(file)
      ? path.posix.normalize(file)
      : path.posix.join(CONTAINER_REPO_ROOT, file);
    const rel = path.posix.relative(CONTAINER_REPO_ROOT, abs);
    if (!rel || rel.startsWith('../')) {
      return `(doc reference error: "${file}" is not a file in the repo)`;
    }
    if (ctx.cloneDir && git(ctx.cloneDir, ['cat-file', '-e', `${ctx.commit}:${rel}`]).code !== 0) {
      return `(doc reference error: "${file}" isn't committed on the branch yet — commit it, then link it)`;
    }
    ctx.preserveRevision?.();
    const url =
      `${REPO_FILE_SCHEME}://${encodeURIComponent(ctx.projectId ?? '')}/` +
      `${encodeURIComponent(ctx.commit ?? '')}/${encodeURIComponent(rel)}${fragment}`;
    return `${prefix}${url})`;
  });
}

// A **live demo** (design/live-preview.md): a tar archive the agent built,
// carrying its own Containerfile and whatever that copies in, written where
// every other artifact is written:
//
//   ![The new inbox](demo:/tmp/inbox.tar.gz?path=/inbox)
//
// Greenhouse builds it and serves it on one port when the human presses Launch,
// which is why this is an *archive* rather than a command: a command needs the
// agent's container to still exist, and that container is destroyed the moment
// the request is integrated. An archive in the store needs nothing but itself,
// so a demo now outlives the work it demonstrates.
//
// Like a widget it names its kind with a **scheme**, for the same reason: an
// archive extension says how the bytes are packed, never what to do with them.
// Unlike a widget it is not required to be named anything in particular, since
// the scheme has already said what it is (the human's call, and the archive is
// sniffed by magic bytes rather than by name either way).
//
// Two things ride out of the archive at signal time. The archive itself is
// copied out as `{uuid}.tgz`, one extension deliberately (see
// storeContainerFile's `forcedExt`), and any `poster.*` in its root is lifted
// into the ordinary `img` bucket and named in the query, so the card has
// something to show before the first build has run and after a failed one. The
// poster is named as a **whole `attachment://` URL** rather than as a bare name
// so that the store's own reclamation scan (storedAttachmentNames) finds it
// there: it is a global regex over the message text and does not care that the
// reference sits inside a query string, which is what keeps the poster from
// outliving the demo that carried it.
const DEMO_OPTS: StoreOptions = {
  bucket: 'demo',
  kind: 'demo archive',
  maxBytes: MAX_BYTES,
  ext: '.tgz',
};
export const DEMO_REF_RE = /^demo:/i;

/**
 * `demo:<path>[?path=/x]` to the container path and the initial path it asked to
 * open at, or null for a src that will not parse.
 *
 * Parsed as the URI it is, exactly as a widget reference is, so one spelling
 * means one thing: `demo:/tmp/x.tar.gz` and `demo:///tmp/x.tar.gz` are the same
 * file, while `demo://tmp/x.tar.gz` really names the host `tmp` and is refused
 * in-container with the fix spelled out.
 */
function parseDemoRef(src: string): { file: string; host: string; path: string | null } | null {
  let u: URL;
  try {
    u = new URL(String(src));
  } catch {
    return null;
  }
  let file = u.pathname;
  try {
    file = decodeURIComponent(file);
  } catch {
    /* a malformed escape: keep the raw path, which then fails the copy-out */
  }
  return { file, host: u.host, path: u.searchParams.get('path') };
}

/**
 * The path a demo opens at, as a rooted path or null for "the default".
 * Kept to a path so a reference cannot aim the frame at another origin: only
 * the path, query and fragment of what was asked for survive.
 */
export function demoPath(asked: unknown): string | null {
  const raw = String(asked ?? '').trim();
  if (!raw || raw === '/') return null;
  try {
    const u = new URL(raw, 'http://demo.invalid');
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return null;
  }
}

// Copy one referenced archive out, answering in storeContainerFile's own shape.
function storeDemoRef(src: string, ctx: AttachmentCtx): StoredFile {
  const ref = parseDemoRef(src);
  // Both are refused in-container long before the signal is written
  // (checkContainerDemoFile); this is the belt to that, so a reference from an
  // older or hand-written signal reports rather than reaching `podman cp` with a
  // path it invented.
  if (!ref || ref.host) return { error: `not a usable demo reference "${src}"` };
  const r = storeContainerFile(ref.file, ctx, DEMO_OPTS);
  if (!r.url) return r;
  const query: string[] = [];
  const poster = storeDemoPoster(r.url, ctx);
  if (poster) query.push(`poster=${poster}`);
  const opensAt = demoPath(ref.path);
  if (opensAt) query.push(`path=${encodeURIComponent(opensAt)}`);
  return { url: query.length ? `${r.url}?${query.join('&')}` : r.url };
}

// Lift `poster.*` out of the archive we just stored, into the `img` bucket, and
// answer with its URL. A demo without one is normal (the card falls back to a
// placeholder), and so is an archive this cannot read: the poster is a nicety,
// and failing the whole attachment over it would lose the demo as well.
function storeDemoPoster(archiveUrl: string, { attachmentsDir }: AttachmentCtx): string | null {
  try {
    const archive = path.join(attachmentsDir, path.basename(new URL(archiveUrl).pathname));
    const found = findPoster(readDemoArchive(archive));
    if (!found) return null;
    const name = `${randomUUID()}${path.extname(found.name).toLowerCase()}`;
    fs.writeFileSync(path.join(attachmentsDir, name), found.data);
    return `${ATTACHMENT_SCHEME}://img/${name}`;
  } catch {
    return null;
  }
}

// A **widget bundle** (design/widget-attachment-spike.md): one self-contained
// HTML file the agent built, framed inside the comment itself instead of
// launched, and written where every other artifact is written — as a Markdown
// image, mid-sentence, with prose free to follow it:
//
//   ![Sound palette](widget:/tmp/bundle.html?height=380)
//
// It is the one kind whose **scheme the agent writes**. Every other kind is told
// apart by its extension, but `.html` is a general type in a way `.excalidraw`
// and `.cast` are not, so the reference has to say which of the things that
// could take an HTML file this is. The word is the same one the bucket uses, so
// what the agent writes and what Greenhouse stores name the same kind.
//
// Its own bucket because a widget is the one attachment that gets *executed*:
// the renderer serves it over a separate `widget:` scheme (app/src/main), with
// its own strict CSP, and the bucket in the URL is what says a stored file is
// allowed there at all. The ceiling is 2 MB rather than the 15 MB every other
// attachment gets — a bundle is parsed and run on render, not streamed on
// demand, and the biggest real demo measured for the spike was 446 KB.
//
// The **height** survives the rewrite as a query on the stored URL, because that
// is the only channel it has: a widget is a reference in a message body with no
// row of its own to carry a number, and the frame cannot measure its content (a
// sandboxed opaque-origin document exposes no size, and its one channel out,
// postMessage, is deliberately not listened for). It is clamped here rather than
// trusted, so the renderer can read the stored URL at face value: the frame
// lives in a conversation card, and a widget that asked for 4000px would turn
// the timeline into a scroll trap.
const WIDGET_MAX_BYTES = 2 * 1024 * 1024;
const WIDGET_OPTS = { bucket: 'widget', kind: 'widget bundle', maxBytes: WIDGET_MAX_BYTES };
export const WIDGET_REF_RE = /^widget:/i;
export const WIDGET_HEIGHT_MIN = 180;
export const WIDGET_HEIGHT_MAX = 420;
export const WIDGET_HEIGHT_DEFAULT = 300;

/**
 * `widget:<path>[?height=N]` → the container path and the height it asked for,
 * or null for a src that will not parse.
 *
 * Parsed as the URI it is rather than by cutting the string at the first `?`, so
 * one spelling means one thing: `widget:/tmp/x.html` and the empty-authority
 * `widget:///tmp/x.html` are both the path `/tmp/x.html`, while
 * `widget://tmp/x.html` really means the host `tmp`, and the in-container
 * validator refuses that with a hint before it ever reaches here. A parser also
 * gets the two details string-cutting gets wrong: a `#fragment` stays out of the
 * filename, and a percent-escape decodes.
 */
function parseWidgetRef(src: string) {
  let u;
  try {
    u = new URL(String(src));
  } catch {
    return null;
  }
  let file = u.pathname;
  try {
    file = decodeURIComponent(file);
  } catch {
    /* a malformed escape: keep the raw path, which then fails the copy-out */
  }
  return { file, host: u.host, height: u.searchParams.get('height') };
}

/**
 * The frame height a reference asked for, in the range a card can give it.
 * An absent or empty `?height=` is not a height of zero: `Number('')` is 0, so
 * the emptiness has to be caught before the number is, or a reference that said
 * nothing would come out clamped to the minimum instead of the default.
 */
export function widgetHeight(asked: unknown) {
  const n = Number(String(asked ?? '').trim() || NaN);
  return Number.isFinite(n)
    ? Math.min(WIDGET_HEIGHT_MAX, Math.max(WIDGET_HEIGHT_MIN, Math.round(n)))
    : WIDGET_HEIGHT_DEFAULT;
}

// Copy one referenced bundle out, answering in storeContainerFile's own shape:
// { url } is the stored URL with the clamped height already on it, { error } is
// a short reason the caller renders the way it renders every other kind's.
function storeWidgetRef(src: string, ctx: AttachmentCtx) {
  const ref = parseWidgetRef(src);
  // Both of these are refused in-container long before the signal is written
  // (checkContainerWidgetFile); this is the belt to that, so a reference from an
  // older or hand-written signal reports rather than reaching podman cp with a
  // path it invented.
  if (!ref || ref.host) return { error: `not a usable widget reference "${src}"` };
  const r = storeContainerFile(ref.file, ctx, WIDGET_OPTS);
  return r.url ? { url: `${r.url}?height=${widgetHeight(ref.height)}` } : r;
}

// The mirror image of resolveAttachments above, for the other direction: a
// turn's prompt text (built from the human's request/comments/answers) may
// itself carry attachments the human added in the review UI:
//   - a screenshot, as `![alt](attachment://img/<uuid>.<ext>)` (a reference into
//     the shared attachments store — the bytes live there, not in the message)
//   - a regular file, as `[name.ext](attachment://file/<uuid>.<ext>)` (the same
//     store, the other bucket)
//   - a screenshot composed before screenshots moved into that store, as
//     `![alt](data:image/...;base64,...)` inline in the text
// Handed to the model verbatim, a bare `attachment://` URL is a dead reference
// the container can't open, and a legacy screenshot's base64 is tens of
// thousands of tokens of prompt noise. Since the workspace is a real directory
// the container already has mounted, materialize each one as a real file under
// the task's own workspace and swap the reference for a plain relative path the
// agent can open with its own file tools (a regular file can then be fed
// straight into whatever it's building, as program input): a screenshot becomes
// a keyed image file, whether its bytes came from the store or from an inline
// data: URI; a stored regular file keeps its original filename so the agent can
// refer to it. Unlike
// resolveAttachments, this never has to run before storage — the DB/review UI
// keep the original reference forever (that's what renders the human's comment);
// this only rewrites the text actually handed to `claude -p`, computed fresh
// each turn from workspace files that are themselves recreated every turn, so
// it's safe to call repeatedly (retries, resumed turns) without needing to
// dedupe against earlier writes.
const SCREENSHOT_DATA_RE = /!\[([^\]]*)\]\((data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+)\)/gi;
const SCREENSHOT_STORE_RE = /!\[([^\]]*)\]\((attachment:\/\/img\/[^)\s]+)\)/gi;
const FILE_STORE_RE = /\[([^\]]*)\]\((attachment:\/\/file\/[^)\s]+)\)/gi;
// A stored attachment name is only ever `<uuid>.<ext>` (this file and the app's
// main/attachment-store.ts mint them). Enforce that before reading, so a crafted src can't traverse out
// of the store.
const STORE_NAME_RE = /^[a-f0-9-]+\.[a-z0-9]+$/i;
const REVIEW_ATTACHMENTS_DIR = path.join('.agent', 'review-attachments');

export function mountEmbeddedAttachments(text: string, repoRoot: string, keyPrefix: string, attachmentsDir: string) {
  if (!text || !repoRoot) return text;
  let n = 0;
  const materialize = (relPath: string, writer: (abs: string) => void) => {
    try {
      const abs = path.join(repoRoot, relPath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      writer(abs);
      return relPath;
    } catch {
      return null; // best-effort: leave the original reference in place
    }
  };
  // Screenshots: copy out of the attachments store into a keyed image file. The
  // alt text is the human's caption rather than a filename, so unlike a regular
  // file below there is nothing to preserve — the store name is a uuid either
  // way, and the key is what keeps two screenshots in one message apart.
  if (attachmentsDir && text.includes('attachment://img/')) {
    text = text.replace(SCREENSHOT_STORE_RE, (match, alt, url: string) => {
      const storeName = path.basename(url);
      if (!STORE_NAME_RE.test(storeName)) return match;
      const relPath = path.join(REVIEW_ATTACHMENTS_DIR, `${keyPrefix}-${n}${path.extname(storeName)}`);
      const src = path.join(attachmentsDir, storeName);
      const out = materialize(relPath, (abs) => fs.copyFileSync(src, abs));
      if (out) n++;
      return out ? `![${alt}](${out})` : match;
    });
  }
  // Screenshots composed before that store held them: inline base64 → the same
  // keyed image file.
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
    text = text.replace(FILE_STORE_RE, (match, label: string, url: string) => {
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

// ---- the store's own lifetime ----------------------------------------------

// Every reference in `text` to a file in the attachments store, as bare
// `<uuid>.<ext>` names. The one bucket that is *not* in the store — `act`, a
// visual read's picture, which lives in the request's own workspace — writes a
// request id before the name, and that second path segment is what keeps its
// two-segment URLs out of this one-segment shape.
const STORE_REF_RE = /attachment:\/\/[a-z]+\/([a-f0-9-]+\.[a-z0-9]+)/gi;

export function storedAttachmentNames(text: string | null | undefined): Set<string> {
  const names = new Set<string>();
  const s = String(text ?? '');
  if (!s.includes(`${ATTACHMENT_SCHEME}://`)) return names;
  for (const m of s.matchAll(STORE_REF_RE)) names.add(m[1].toLowerCase());
  return names;
}

// Delete stored files by name — what a deleted request's own images, drawings,
// clips and widget bundles come to once no row references them any more
// (Orchestrator#reclaimTaskAttachments decides that part; this one only does the
// unlinking). An attachment outlives the message it was written in, but not the
// install: the alternative is a store that only ever grows, now that a human's
// pasted screenshot lands in it too.
//
// The name is checked rather than trusted, the same way main's attachmentFile
// checks one before serving it: `<hex-and-dashes>.<ext>` and nothing else, and
// the resolved path has to sit directly in the store.
export function removeStoredAttachments(names: Iterable<string>, attachmentsDir: string) {
  if (!attachmentsDir) return 0;
  let removed = 0;
  for (const name of names) {
    if (!STORE_NAME_RE.test(name)) continue;
    const file = path.join(attachmentsDir, name);
    if (path.dirname(path.resolve(file)) !== path.resolve(attachmentsDir)) continue;
    try {
      fs.rmSync(file, { force: true });
      removed++;
    } catch {
      /* best effort: a file we can't remove is leaked, never a failed delete */
    }
  }
  return removed;
}

// A human's pasted screenshot used to ride in the message body as an inline
// `data:image/...;base64,...` URI, which put the picture itself in the row, in
// every `task:updated` that row rides on, and in the Markdown the renderer
// tokenizes on each open. This moves one such text into the shape a paste takes
// now: the bytes into the store, an `attachment://img/<name>` URL in their
// place. Used by db.ts's one-time migration over the columns that hold
// human-authored Markdown; a picture whose media type or base64 we can't read is
// left exactly as it was, because a legible inline image beats a broken
// reference.
//
// The name is the bytes' **sha-256**, unlike the uuid a live paste gets, because
// the same screenshot is normally in several rows at once — the message it was
// written in, the request text, and the prompt of every turn built from it — and
// content-addressing collapses those to one file instead of one per occurrence.
// It also makes the migration idempotent: run it twice, over a restored backup
// say, and it writes the same names rather than a second copy of everything.
//
// Split into (prefix, data URI, suffix) like MD_IMAGE_RE above, so the alt text
// and any title survive the swap; unlike it, only a base64 image src matches, so
// everything else in the row is left byte-for-byte alone.
const INLINE_IMAGE_RE = /(!\[[^\]]*\]\(\s*)(data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+)(\s*\))/gi;

export function storeInlineImages(text: string, attachmentsDir: string) {
  const s = String(text ?? '');
  if (!attachmentsDir || !s.includes('data:image/')) return s;
  return s.replace(INLINE_IMAGE_RE, (match, prefix: string, dataUri, suffix) => {
    const mime = dataUri.slice('data:'.length, dataUri.indexOf(';')).toLowerCase();
    const ext = MIME_EXT[mime];
    if (!ext) return match;
    const buf = Buffer.from(dataUri.slice(dataUri.indexOf(',') + 1), 'base64');
    if (!buf.length) return match;
    const name = `${createHash('sha256').update(buf).digest('hex')}${ext}`;
    try {
      fs.mkdirSync(attachmentsDir, { recursive: true });
      const dest = path.join(attachmentsDir, name);
      // Content-addressed, so a file that is already there is already right.
      if (!fs.existsSync(dest)) fs.writeFileSync(dest, buf);
    } catch {
      return match;
    }
    return `${prefix}${ATTACHMENT_SCHEME}://img/${name}${suffix}`;
  });
}
