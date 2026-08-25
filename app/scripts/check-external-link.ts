// The Electron half of check-external-link.sh: one real window, one real link,
// and the question of who ends up showing the page.
//
// Run through the real Electron binary (esbuild bundles this with the real
// enableExternalLinks from src/main/external-links.ts) because what is under
// test is Chromium's own behaviour — the new window it would otherwise open for
// `target="_blank"`, and the in-place navigation it would otherwise perform —
// and neither exists in jsdom.
import { app, BrowserWindow } from 'electron';
import fs from 'fs';

import { enableExternalLinks } from '../src/main/external-links';

const STATE = process.env.STATE_DIR!;
const say = (line: string): void => fs.appendFileSync(`${STATE}/result.txt`, `${line}\n`);

// The page stands in for a conversation message: markdown.tsx renders an http(s)
// link exactly this way, `target="_blank"` and all.
const PAGE = `data:text/html,${encodeURIComponent(`
  <a id="blank" href="https://example.com/docs" target="_blank" rel="noreferrer">docs</a>
  <a id="inplace" href="https://example.com/inplace">inplace</a>
`)}`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  enableExternalLinks(win);
  const click = async (id: string): Promise<void> => {
    await win.webContents.executeJavaScript(`document.getElementById('${id}').click()`);
    // The OS opener is spawned, so give it a moment to have written its line.
    await new Promise((r) => setTimeout(r, 1500));
  };
  try {
    await win.loadURL(PAGE);
    await click('blank');
    say(`windows after target=_blank   ${BrowserWindow.getAllWindows().length}`);
    await click('inplace');
    say(`still showing the app         ${win.webContents.getURL().startsWith('data:') ? 'yes' : 'no'}`);
  } catch (e) {
    say(`error ${(e as Error).message}`);
  }
  fs.writeFileSync(`${STATE}/done`, 'x');
  app.quit();
});
