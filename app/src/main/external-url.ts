// Which URLs the app will hand to the human's real browser (`shell.openExternal`,
// wired up as the `open-external` IPC in index.ts). Kept here as a pure function
// so the policy is testable without Electron.
//
// Two allowances and no more, so a stray URL in agent-authored text can't turn
// this into an arbitrary opener:
//
//  1. the loopback http(s) origins the orchestrator publishes a launched demo
//     or Live Revision on (the modal's "Open in browser"), and
//  2. https on a host one of the human's own projects has a GitHub remote at
//     (the PR page's "Open on GitHub" — a real URL off loopback, which the
//     loopback-only rule used to drop silently).
export function isAllowedExternalUrl(url: string, githubHosts: ReadonlySet<string>): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if ((u.protocol === 'http:' || u.protocol === 'https:') && loopback) return true;
  return u.protocol === 'https:' && githubHosts.has(u.hostname);
}

// The loopback origin one of those previews lives at, or null for anything else.
//
// Host ports come from one recycled pool (orchestrator.ts's reserveHostPorts
// packs them from 20000 up and hands a freed one to whoever asks next), so
// `http://127.0.0.1:<port>` is an origin that different requests, revisions and
// projects take turns at, while Chromium keys its HTTP cache, its storage and
// its service workers on exactly that string. A revision whose server sends no
// `Cache-Control` (a static file server sends `Last-Modified`, and heuristic
// freshness then keeps an old file fresh for a tenth of its age) is served from
// that cache, so the frame renders whichever app held the port before. Clearing
// the origin ahead of every frame is what keeps a Live Revision showing its own
// revision (index.ts's `forget-preview-origin`, called from preview-modal.tsx).
export function previewOrigin(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return null;
  return u.origin;
}

// The URL a *clicked link* should be handed to the human's real browser at, or
// null for anything that shouldn't leave the app at all.
//
// This is a different question from isAllowedExternalUrl above, which answers
// for a URL the renderer asks us to open programmatically (`open-external`) and
// so keeps its allowance to the two places the app itself points at. Here the
// human has clicked a link that Chromium was already about to open — before
// index.ts's window-open handler existed it opened in a chromeless Electron
// window with no address bar, no back button and none of the human's own
// profile — so the choice is which of the two shows it, not whether it opens.
// The browser is the better of those for every web URL, and it is where a link
// in a conversation belongs.
//
// Still only http(s): a `file:`, `mailto:` or app-registered scheme handed to
// the OS opener is a different power than showing a page, and nothing the
// renderer marks up as an outbound link uses one (markdown.tsx anchors http(s)
// alone).
export function browserUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return u.toString();
}

// Whether two URLs share an origin, which is how the `will-navigate` guard in
// index.ts tells a link that would take the window out to the web from one
// pointing back into the page it is already showing. It matters in dev, where
// the renderer is itself served over loopback http by electron-vite and so is a
// web URL by every other measure.
export function isSameOrigin(url: string, current: string): boolean {
  try {
    return new URL(url).origin === new URL(current).origin;
  } catch {
    return false;
  }
}
