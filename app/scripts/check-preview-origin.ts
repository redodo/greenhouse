// The Electron half of check-preview-origin.sh: one window, one recycled loopback
// port, two different "projects" taking turns on it, and the question of which
// one the frame shows.
//
// Run through the real Electron binary (esbuild bundles this with the real
// previewOrigin from src/main/external-url.ts), because the thing under test is
// Chromium's own cache: nothing in jsdom has one.
import { app, BrowserWindow, session } from 'electron';
import fs from 'fs';

import { previewOrigin } from '../src/main/external-url';

const URL_ = process.env.PREVIEW_URL!;
const STATE = process.env.STATE_DIR!;
const say = (line: string): void => fs.appendFileSync(`${STATE}/result.txt`, `${line}\n`);

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  // What the frame ends up showing, which is what a human reads in the modal.
  const framed = async (): Promise<string> => {
    // Away and back, because a modal frames the URL fresh every time it opens and
    // loading the same URL twice in one window is a reload, which revalidates.
    await win.loadURL('about:blank');
    await win.loadURL(URL_);
    return win.webContents.executeJavaScript(`document.title`);
  };
  try {
    say(`framed        ${await framed()}`);
    fs.writeFileSync(`${STATE}/framed-first`, 'x');
    while (!fs.existsSync(`${STATE}/swapped`)) await new Promise((r) => setTimeout(r, 100));
    // The port now belongs to another project's revision. Loading it straight is
    // the bug this reproduces: Chromium answers out of the origin's cache.
    say(`stale         ${await framed()}`);
    // ...and this is preview-modal.tsx's wait, as main/index.ts serves it.
    await session.defaultSession.clearData({ origins: [previewOrigin(URL_)!] });
    say(`after clear   ${await framed()}`);
  } catch (e) {
    say(`error ${(e as Error).message}`);
  }
  app.quit();
});
