// Which URLs the app will hand to the human's real browser (`shell.openExternal`,
// wired up as the `open-external` IPC in index.ts). Kept here as a pure function
// so the policy is testable without Electron.
//
// Two allowances and no more, so a stray URL in agent-authored text can't turn
// this into an arbitrary opener:
//
//  1. the loopback http(s) origins the orchestrator publishes live previews on
//     (PreviewCard's "open in your browser"), and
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
