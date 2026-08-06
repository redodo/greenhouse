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
