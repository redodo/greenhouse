import { shell } from 'electron';
import type { BrowserWindow } from 'electron';

import { browserUrl, isSameOrigin } from './external-url';

// A web link clicked anywhere in a window — a URL in a conversation, in a
// request, in an agent's reply — goes to the browser the human has configured
// at OS level, not to a window of ours.
//
// Both of the ways Chromium would otherwise handle it are wrong here. A link
// marked up `target="_blank"` (which is every http(s) link markdown.tsx
// renders) asks for a new window, and Electron's default answer is another
// BrowserWindow of our own: a page with no address bar, no back button, no
// bookmarks, none of the human's extensions or logged-in sessions, and our own
// preload script alongside it. A link without that marking navigates in place
// instead, replacing the app's UI with a website and leaving no way back to it,
// since the window has no browser chrome either. So deny the first outright and
// prevent the second, and hand the URL to `shell.openExternal` in both cases.
//
// Anything that isn't an http(s) URL is left alone: a same-origin navigation is
// the app's own routing (a reload, and in dev electron-vite's), and no other
// scheme reaches the OS opener at all (external-url.ts's browserUrl).
export function enableExternalLinks(win: BrowserWindow): void {
  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    const external = browserUrl(url);
    if (external) shell.openExternal(external);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (event, url) => {
    if (isSameOrigin(url, wc.getURL())) return;
    const external = browserUrl(url);
    if (!external) return;
    event.preventDefault();
    shell.openExternal(external);
  });
}
