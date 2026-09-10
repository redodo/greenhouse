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

// The script every widget document is served with, ahead of the bundle's own.
// It is prepended when a bundle is read for a frame that is loading it, never
// when it is stored: the file the orchestrator copied out of the container keeps
// exactly the bytes the agent wrote, and the prelude exists once in this module
// rather than once per stored bundle.
//
// A widget frame is sandboxed without `allow-same-origin`, so its document has
// an opaque origin — and in an opaque origin Chromium does not make
// `localStorage` and `sessionStorage` *absent*, it makes reading the property
// throw a SecurityError. A bundle that reads one while it is starting up (a
// React `useState` initializer, a component that remembers a collapsed section,
// a library restoring its theme) therefore stops before it has rendered
// anything, and a widget stopped that way renders as an empty box whose reason
// is only in DevTools. So each is replaced with an in-memory stand-in: a read answers
// null instead of throwing, and a write is kept for as long as the frame is on
// screen. Nothing is persisted and no other document can read it — a reload
// starts empty — so this loosens no part of the sandbox. It installs itself only
// when the real property throws, which keeps a document that does have storage
// on the real thing.
//
// The rest of that class stays as it was: `document.cookie` and `caches` throw
// on access too, and `indexedDB.open()` throws when called. They get no
// stand-in, because there is no honest small one to give them — which is what
// the other half of this script is for. An uncaught error of any kind, this
// one included, prints a strip at the bottom of the frame naming it, so a widget
// that fails says so where the human is already reading rather than only in a
// console they have to think to open.
const WIDGET_PRELUDE = `<script>(function(){
  function report(text) {
    if (document.getElementById('gh-widget-error')) return; // the first error is the one to read
    var bar = document.createElement('div');
    bar.id = 'gh-widget-error';
    bar.textContent = text;
    bar.title = text;
    bar.setAttribute('style', 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;' +
      'box-sizing:border-box;margin:0;padding:5px 9px;background:#4a1d1d;color:#ffdada;' +
      'border-top:1px solid #7d3030;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;' +
      'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.4');
    (document.body || document.documentElement).appendChild(bar);
  }
  addEventListener('error', function (e) {
    // Chromium's message already begins "Uncaught", and the line number it
    // reports counts this prelude's own lines, so neither goes on the strip.
    report('widget error: ' + String(e.message || 'script error').replace(/^Uncaught /, ''));
  });
  addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    report('widget error: ' + ((r && r.message) || r || 'unhandled promise rejection'));
  });
  try {
    void window.localStorage;
  } catch (denied) {
    // Entries are the stand-in's own properties, so a bundle reaching for one as
    // a property (localStorage.theme) and one calling getItem see the same store,
    // and Object.keys is what length and key() count. The methods sit on its
    // prototype, non-enumerable, exactly as a real Storage's do.
    var api = {};
    var own = function (store, key) { return Object.prototype.hasOwnProperty.call(store, key); };
    Object.defineProperties(api, {
      getItem: { value: function (k) { return own(this, String(k)) ? this[String(k)] : null; } },
      setItem: { value: function (k, v) { this[String(k)] = String(v); } },
      removeItem: { value: function (k) { delete this[String(k)]; } },
      clear: { value: function () { var s = this; Object.keys(s).forEach(function (k) { delete s[k]; }); } },
      key: { value: function (i) { var ks = Object.keys(this); return i >= 0 && i < ks.length ? ks[i] : null; } },
      length: { get: function () { return Object.keys(this).length; } },
    });
    ['localStorage', 'sessionStorage'].forEach(function (name) {
      Object.defineProperty(window, name, { configurable: true, value: Object.create(api) });
    });
  }
}())</script>`;

// Where in a bundle the prelude goes: immediately after the document's `<head>`
// if it has one, else after `<html>`, else after the doctype, else at the very
// start. All that matters is that it runs before any script in the bundle and
// after the doctype, since a script ahead of that one would put the document
// into quirks mode.
const HTML_ENTRY = [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /^\s*<!doctype[^>]*>/i];

export function widgetDocument(html: string): string {
  for (const re of HTML_ENTRY) {
    const m = re.exec(html);
    if (!m) continue;
    const at = m.index + m[0].length;
    return html.slice(0, at) + WIDGET_PRELUDE + html.slice(at);
  }
  return WIDGET_PRELUDE + html;
}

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
