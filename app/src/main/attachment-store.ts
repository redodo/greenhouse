// The attachments store, `<homeDir>/attachments`: where the orchestrator copies
// each image/doc an agent attaches out of its container as `{uuid}.{ext}` (see
// orchestrator attachments.ts) and where a human's own file attachment is
// persisted (`save-attachment` in index.ts). Resolving a URL into it is the
// security-relevant part, so it lives here rather than inline at each of the
// call sites that needs it — and here it's testable, since nothing in this
// module imports `electron` (see vitest.config.ts).
import fs from 'fs';
import path from 'path';
import { resolveHomeDir } from './home-dir';

export const attachmentsDir =
  process.env.GREENHOUSE_ATTACHMENTS_DIR || path.join(resolveHomeDir(), 'attachments');

// Where each request's workspace lives — the orchestrator's `config.tasksRoot`,
// same default and same override so the two cannot drift apart. Exactly one kind
// of file under it is ever served: the pictures a **visual image read** kept
// (see activityImageDir below).
export const tasksRoot = process.env.GREENHOUSE_TASKS_ROOT || path.join(resolveHomeDir(), 'tasks');

// What the `attachment:` protocol handler serves each stored file as. The media
// types are here for the same reason the image ones are — a player takes the URL
// as a `src` and reads the type off the response (`<video>`/`<audio>` in
// markdown.tsx, mcp-contract.md §7). Nothing transcodes: the bytes served are
// the file the agent (or the human) attached.
export const ATTACHMENT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

// The picture formats the human may pick off their own disk in a native file
// dialog (the project-icon picker), as Electron's filters want them: no leading
// dot, and every image type the store above knows.
export const PICKABLE_IMAGE_EXTENSIONS = Object.entries(ATTACHMENT_MIME)
  .filter(([, mime]) => mime.startsWith('image/'))
  .map(([ext]) => ext.slice(1));

// A **visual image read**'s picture — `attachment://act/<taskId>/<sha256>.<ext>`
// — is the one attachment that is NOT in the store: the orchestrator keeps it in
// that request's own workspace, so Adopt/Merge wipe it with everything else
// rather than the install collecting a screenshot per read forever (orchestrator
// attachments.ts's storeActivityImage). It rides the same privileged scheme so
// the renderer still just puts the URL in an <img>; only which directory the
// name is resolved in differs, which is what this answers.
//
// The request id is checked rather than trusted, like the name: an id shape with
// no dot and no separator in it, so it can name a directory under tasksRoot and
// nothing else. (`attachmentFile` then applies the same containment check it
// applies to the store.)
const ACTIVITY_BUCKET = 'act';
const TASK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

function activityImageDir(u: URL): string | null {
  const [taskId, name, ...rest] = u.pathname.replace(/^\//, '').split('/');
  if (rest.length || !name || !TASK_ID_RE.test(taskId || '')) return null;
  return path.join(tasksRoot, taskId, 'activity-images');
}

// Resolve an `attachment://<kind>/<name>` URL to the file it names — in the
// store, or (the bucket above) in the workspace of the request it belongs to —
// or null if it names neither. A name is only ever hex-and-dashes plus an
// extension — a uuid for anything copied out of a container or saved by the
// human, a content hash for a picture the agent *looked at* (the orchestrator's
// storeActivityImage) — so require exactly that shape (`allow` narrows the
// extension further for a caller that only serves some types): no path
// separators, no `..`, nothing to traverse with. (URL parsing already collapses
// `../` and basename() strips any leading path; the containment check is the
// explicit guarantee.)
export function attachmentFile(url: string, allow = /^[a-f0-9-]+\.[a-z0-9]+$/i): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  // One bucket does not live in the store at all (activityImageDir): a picture
  // the agent *looked at* is kept with the request that read it and dies with
  // it. Everything else resolves in the store, as it always did.
  const dir = u.hostname === ACTIVITY_BUCKET ? activityImageDir(u) : attachmentsDir;
  if (!dir) return null;
  const name = path.basename(u.pathname);
  if (!allow.test(name)) return null;
  const file = path.join(dir, name);
  if (path.dirname(path.resolve(file)) !== path.resolve(dir)) return null;
  return file;
}

// A **widget bundle** (design/widget-demos-spike.md) is stored like any other
// attachment — `<uuid>.html` in the same directory — but it is served over its
// own `widget:` scheme rather than `attachment:`, because it is the one stored
// file that gets *executed*. The uuid is the URL's **hostname**, so every widget
// is its own origin (`widget://<uuid>/index.html`) and two widgets in one
// conversation cannot see each other even if the frame were ever given
// `allow-same-origin`; the path is ignored, which leaves nothing to traverse
// with.
//
// Kept here beside attachmentFile so both name-to-file resolutions — the only
// security-relevant part of either scheme — sit in the one module the tests can
// import without electron.
export function widgetFile(url: string): string | null {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  if (!/^[a-f0-9-]{8,}$/i.test(host)) return null;
  const file = path.join(attachmentsDir, `${host}.html`);
  if (path.dirname(path.resolve(file)) !== path.resolve(attachmentsDir)) return null;
  return file;
}

// The CSP every widget bundle is served with. `'unsafe-inline'` for script and
// style is the whole point of a self-contained bundle — everything that could
// reach off-box, or back into Greenhouse, is denied. It rides as a response
// header on a scheme the agent cannot write to, so a bundle can only ever
// intersect with it, never loosen it.
//
// `'wasm-unsafe-eval'` permits WebAssembly compilation and nothing else (a JS
// `eval` stays refused): the terminal-recording widget bundles asciinema-player,
// whose VT is WASM, and the same allowance is in the app's own CSP
// (src/renderer/index.html).
export const WIDGET_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; " +
  "img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; " +
  "form-action 'none'; base-uri 'none'";

// Which bytes of a stored file a request asked for, or null for "all of it"
// (no Range header, or one this doesn't need to honour). Only the single-range
// forms a media element actually sends are supported — `bytes=N-`, `bytes=N-M`,
// `bytes=-N` — and anything unsatisfiable or multi-range falls back to the whole
// file rather than a 416, which no player asks for and every player can use.
//
// Media playback is why this exists at all: the `attachment:` scheme is
// registered with Electron's `stream` privilege so `<video>`/`<audio>` will
// accept a `protocol.handle` response, and a streaming response is one the media
// stack expects to be able to range-request. Answer every request with the whole
// file instead and a clip still plays, but Chromium can't tell how long a WAV is
// (`duration` comes back `Infinity`) or seek in it.
export function parseRange(
  header: string | null | undefined,
  size: number,
): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec((header || '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  const suffix = !m[1]; // `bytes=-500`: the last 500 bytes
  const start = suffix ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  const end = suffix || !m[2] ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null;
  return { start, end };
}

// The bytes behind an <img> in the app, for the context menu's "Save image as…".
// The two schemes the renderer's img-src CSP allows are the only ones that can
// be here: an `attachment://` URL (read back off disk, wherever attachmentFile
// resolves it) and a human's pasted screenshot (decoded from the inline data:
// URI). Anything else — an http(s) image is never even rendered (markdown.tsx)
// — yields null, and the menu leaves the entry out.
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
