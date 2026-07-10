import { app, BrowserWindow, ipcMain } from 'electron';
import { join } from 'path';
import { OrchestratorClient } from './orchestrator-client';

let win: BrowserWindow | null = null;
let client: OrchestratorClient | null = null;

function createWindow(): void {
  win = new BrowserWindow({
    width: 1100,
    height: 780,
    title: 'Adoption Agent',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  });

  // electron-vite sets ELECTRON_RENDERER_URL in dev; loads the built file in prod.
  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

app.whenReady().then(() => {
  client = new OrchestratorClient();
  client.on('event', (evt) => win?.webContents.send('orchestrator:event', evt));
  client.start();

  ipcMain.handle('orchestrator:cmd', (_e, cmd: string, args: unknown) =>
    client!.request(cmd, args),
  );

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  client?.stop();
  if (process.platform !== 'darwin') app.quit();
});
