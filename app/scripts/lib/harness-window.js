// Electron main script for a capture whose subject includes the app's own title
// bar strip. `harness_start_titlebar` in harness.sh runs Electron against this
// file instead of against the harness page; see there for the shell side.
//
// Every other capture points Electron at the page itself, which runs Electron's
// default app and gives that page a window with a normal OS frame. Chromium then
// reports no window-controls overlay, so every `env(titlebar-area-*)` the strip
// is laid out against falls back to the macOS constants in styles.css: the strip's
// left band (`.titlebar-nav`, `.titlebar-action`) is drawn 78px in, where the
// traffic lights would be, rather than at the 0 Windows and Linux report, and the
// title reserves the wrong gap on each side. A shot taken there says nothing true
// about where a window's own controls land.
//
// So this creates the window the way `createWindow`/`spawnWindow` in
// src/main/index.ts do, with the same `titleBarStyle`, the same overlay height and
// the same colors, and loads $HARNESS_TARGET into it. $HARNESS_WINDOW_SIZE ("WxH")
// overrides the size, which defaults to the app's own main-window default.
const { app, BrowserWindow } = require('electron');

const TITLE_BAR_HEIGHT = 34; // TITLE_BAR_HEIGHT in src/main/index.ts

const [width, height] = (process.env.HARNESS_WINDOW_SIZE || '1100x780').split('x').map(Number);

// What the page's own strip is painted in, resolved out of the theme it loaded
// with. The app has TitleBar.tsx report these two colors over IPC because a
// hue-rotated theme's `--nav-rail` is an `hsl()` with `var()` references Electron
// cannot parse; a harness page's `window.api` is a stub, so read the same probe
// element from here instead.
const STRIP_COLORS = `(() => {
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;background-color:var(--nav-rail)';
  document.body.appendChild(probe);
  const color = getComputedStyle(probe).backgroundColor;
  probe.style.backgroundColor = 'var(--text)';
  const symbolColor = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return { color, symbolColor };
})()`;

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width,
    height,
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? {} // the OS draws the traffic lights; there is no overlay to configure
      : { titleBarOverlay: { height: TITLE_BAR_HEIGHT } }),
  });
  win.webContents.on('did-finish-load', () => {
    if (process.platform === 'darwin') return;
    win.webContents
      .executeJavaScript(STRIP_COLORS)
      .then((colors) => win.setTitleBarOverlay({ ...colors, height: TITLE_BAR_HEIGHT }))
      .catch(() => {
        // best effort, as it is in the app: the buttons keep their default color
      });
  });
  win.loadURL(process.env.HARNESS_TARGET);
});

app.on('window-all-closed', () => app.quit());
