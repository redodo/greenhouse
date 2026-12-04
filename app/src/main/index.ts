import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  Notification,
  protocol,
  screen,
  session,
  shell,
} from 'electron';
import { join } from 'path';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import icon from '../../resources/icon.png?asset';
import { DIAGNOSTIC_DIR, OrchestratorClient, ServerExit } from './orchestrator-client';
import { resolveHomeDir } from './home-dir';
import {
  ATTACHMENT_MIME,
  PICKABLE_IMAGE_EXTENSIONS,
  WIDGET_CSP,
  attachmentFile,
  attachmentsDir,
  imageBytes,
  parseRange,
  widgetDocument,
  widgetFile,
} from './attachment-store';
import { launchEditor } from './editor';
import { defaultTerminalCommand, launchTerminal, projectShellArgv } from './terminal';
import { isAllowedExternalUrl, previewOrigin } from './external-url';
import { enableExternalLinks } from './external-links';
import {
  openWindowState,
  type MainWindowState,
  type WindowKind,
  type WindowStateStore,
} from './window-state';
import {
  installNarration,
  narrationStatus,
  removeNarrationVoice,
  speak,
  type NarrationStatus,
} from './narrate';

app.setName('Greenhouse');

// GNOME (and desktop environments generally) don't take a window's icon from
// the pixels the app hands them — under Wayland there's no protocol for a
// client to set its own icon at all, so the per-window `icon` BrowserWindow
// option below is silently ignored there (it only takes effect on X11 and the
// Windows taskbar; macOS uses the dock icon set in whenReady). Instead the
// shell resolves a window's icon by matching its Wayland `app_id` (or X11
// WM_CLASS) to an installed `.desktop` file, reading `Icon=` from that entry.
// A packaged install ships such a file; our unpackaged dev runs don't, and the
// window's app_id defaults to a generic value, so GNOME falls back to its blank
// application icon. Write a best-effort user-level desktop entry pointing at our
// icon and pin the app_id to match it, so the greenhouse shows up in the dock /
// overview for dev runs too. See design note in the commit for the mechanics.
const LINUX_DESKTOP_ID = 'greenhouse';
function installLinuxDesktopEntry(iconPath: string): void {
  if (process.platform !== 'linux' || app.isPackaged) return;
  // Electron derives the Wayland app_id from $CHROME_DESKTOP (minus the
  // `.desktop` suffix) when set, falling back to the productName otherwise;
  // pin it here so the running window's app_id matches the entry we write below
  // (and the X11 WM_CLASS, which Electron lowercases from the app name to the
  // same `greenhouse`). Must be set before any window is created.
  process.env.CHROME_DESKTOP = `${LINUX_DESKTOP_ID}.desktop`;
  const dir = path.join(os.homedir(), '.local', 'share', 'applications');
  const file = path.join(dir, `${LINUX_DESKTOP_ID}.desktop`);
  const exec = [process.execPath, ...process.argv.slice(1)]
    .map((a) => (/\s/.test(a) ? `"${a}"` : a))
    .join(' ');
  const entry = `[Desktop Entry]
Type=Application
Name=Greenhouse
Comment=Greenhouse desktop UI
Exec=${exec}
Icon=${iconPath}
Terminal=false
Categories=Development;
StartupWMClass=${LINUX_DESKTOP_ID}
`;
  try {
    // Rewrite only when the contents actually change (the Exec/icon path can
    // move between checkouts) so we're not touching the file every launch.
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === entry) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, entry);
  } catch {
    // best-effort: a missing dock icon isn't worth failing startup over
  }
}
installLinuxDesktopEntry(icon);

// A macOS app launched from Finder/the Dock inherits launchd's PATH
// (/usr/bin:/bin:/usr/sbin:/sbin), not the login shell's — so the `docker`,
// `git`, `gh`, `rg` a Homebrew user actually has would be invisible to the
// orchestrator and to everything it spawns. Graft the login shell's PATH into
// our environment once, before the orchestrator server (which inherits it) is
// started. Packaged only: a dev run comes from a terminal that already has the
// real PATH, and Linux desktop launches get a full PATH from the session.
function adoptLoginShellPath(): void {
  if (process.platform !== 'darwin' || !app.isPackaged) return;
  try {
    const shell = process.env.SHELL || '/bin/zsh';
    const out = execFileSync(shell, ['-l', '-c', 'printf %s "$PATH"'], {
      encoding: 'utf8',
      timeout: 5_000,
    });
    if (out.trim()) process.env.PATH = out.trim();
  } catch {
    // best-effort: with the default PATH, missing tools still get reported
    // by name where they're needed (git.ts, github.ts) instead of failing here
  }
}
adoptLoginShellPath();

// A second launch (e.g. double-clicking the icon while the first instance is
// still starting up) would otherwise spawn its own orchestrator server against
// the same ~/.greenhouse (or ~/.adoption) SQLite DB — two schedulers racing on the same queued
// turn can both pick it and start two claude sessions on one task. Refuse the
// second instance outright and focus the first one's window instead
// (see the 'second-instance' handler below).
//
// In dev the lock is also contended by our *own* predecessor: `bun run dev`
// (electron-vite --watch) restarts us on every main-process or orchestrator
// edit by SIGTERMing the old process and spawning the replacement immediately,
// without waiting for the old one to exit. The old one holds the lock until its
// orchestrator server has shut down (see the will-quit handler), which is what
// keeps the two servers from overlapping. If the replacement gave up at once,
// the reload would just kill the app: no window at all until you re-ran `bun
// run dev` by hand. So keep asking for longer than the predecessor can take to
// exit before concluding a *real* other instance holds it. A packaged launch has
// no such predecessor and still bails immediately.
const SERVER_STOP_WAIT_MS = 15_000;
const LOCK_WAIT_MS = app.isPackaged ? 0 : SERVER_STOP_WAIT_MS + 5_000;
const LOCK_RETRY_MS = 100;
const singleInstanceLock: Promise<boolean> = new Promise((resolve) => {
  const deadline = Date.now() + LOCK_WAIT_MS;
  const attempt = (): void => {
    if (app.requestSingleInstanceLock()) resolve(true);
    else if (Date.now() >= deadline) resolve(false);
    else setTimeout(attempt, LOCK_RETRY_MS);
  };
  attempt();
});

// The agent's attachments (attachment-store.ts) are served over a privileged
// `attachment:` scheme so the renderer's <img> can load one straight from disk
// under the img-src CSP — no base64 inlined in the DB or the IPC payload. Must
// be registered before app-ready.
//
// `stream` is what lets an audio/video attachment play (mcp-contract.md §7
// "Audio & video"): `<video>`/`<audio>` assume a protocol *buffers* its whole
// response unless told otherwise, and a `protocol.handle` response is a stream —
// so without this flag Chromium hands the media stack something it doesn't
// expect and every clip fails with a bare "Format error", metadata and all,
// however right the file and its Content-Type are.
//
// A **widget demo** (design/widget-demos-spike.md) gets a *second* scheme rather
// than riding on that one, because it is the only stored attachment that is
// executed rather than displayed. It needs to be a real origin for its own CSP
// to apply at all: `srcdoc`, `data:` and `blob:` frames inherit the embedder's
// policy, so under this renderer's `script-src 'self'` a self-contained bundle's
// inline script silently never runs (measured — see the spike's §2). `standard`
// is what gives it an origin; no `stream` (a bundle is one small HTML file, and
// nothing range-requests it).
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'attachment',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
  { scheme: 'widget', privileges: { standard: true, secure: true } },
]);

let client: OrchestratorClient | null = null;

// Set once if the orchestrator server dies on us; nothing clears it, since
// nothing restarts the server (see the crash handler in whenReady below).
let lastServerExit: ServerExit | null = null;

// Configuration modal's Development > "Enable dev mode" setting, mirrored here
// so every window (existing or future) can gate DevTools access live, with no
// restart needed. Kept in sync via getConfig() at startup and config:updated
// thereafter (see below).
let devModeEnabled = false;

// Ctrl/⌘+= / Ctrl/⌘+- / Ctrl/⌘+0 zoom (the native menu that normally provides
// these accelerators is hidden — and ⌘ is the conventional mac spelling of all
// three), plus Ctrl+scroll, applied per window. Pinch-to-zoom
// (trackpad/touchscreen) is disabled by default in Electron, so it's
// explicitly re-enabled here too — for accessibility, since it's an OS-level
// gesture users may rely on to zoom the whole window, not just page content.
// That one is Chromium's own magnifier over the rendered pixels rather than the
// reflowing zoom the chords below apply; the renderer has to let the gesture
// past for it to happen at all (zoom-wheel.ts).
//
// Windows whose *page* has taken those chords over for the duration: an open
// Excalidraw editor zooms its own canvas on all three, so zooming the window
// under it as well moved everything twice (see the renderer's drawing-input.ts,
// which sends this). A WeakSet keyed by the webContents itself, so a closed
// window drops out of it on its own.
const pageOwnsZoom = new WeakSet<Electron.WebContents>();

// Windows whose zoom belongs to a page the window *frames* rather than to the
// window itself: a Live Revision window is a whole running application behind a
// title strip, and a human zooming in there means that application. Its zoom is
// its own: it starts at 100% however far the app's own zoom has been taken, and
// stepping it leaves this window's chrome, and every other window, exactly where
// it was (the renderer's frame-zoom.ts applies the steps sent below).
//
// The main process answers the gesture because the framed revision is a
// cross-origin iframe: once the pointer and the focus are inside it, neither
// ctrl+wheel nor Ctrl+=/- reaches the window's own document. Both still arrive
// here: the chords in before-input-event, and ctrl+wheel as Chromium's own
// 'zoom-changed' request, which is emitted precisely because Electron leaves
// wheel zoom to the application.
const framedZoom = new WeakSet<Electron.WebContents>();

/** Zoom this window's framed page instead of the window itself, for good. */
function frameOwnsZoom(win: BrowserWindow): void {
  framedZoom.add(win.webContents);
}

// One keyboard chord, and one wheel notch on the wheel path that reports
// direction rather than distance (zoom-changed). The renderer's own ctrl+wheel
// handler scales a touchpad's finer deltas against the same step (zoom-wheel.ts).
const ZOOM_STEP = 0.5;

// How far any zoom may be stepped, in Chromium zoom levels (a level is a factor
// of 1.2, so this is 23%…516%). Applied to the keyboard chords and to the wheel
// alike, which is what keeps a held ctrl+scroll from leaving a window at a zoom
// nothing on it is legible at.
const ZOOM_LEVEL_MIN = -8;
const ZOOM_LEVEL_MAX = 9;

// Step a window's zoom by `delta` levels, or hand the step to the page it frames.
function stepZoom(wc: Electron.WebContents, delta: number): void {
  if (framedZoom.has(wc)) return wc.send('frame-zoom', delta);
  wc.setZoomLevel(Math.max(ZOOM_LEVEL_MIN, Math.min(ZOOM_LEVEL_MAX, wc.getZoomLevel() + delta)));
}

// Ctrl+0: back to 100%, of whichever of the two this window's zoom is.
function resetZoom(wc: Electron.WebContents): void {
  if (framedZoom.has(wc)) wc.send('frame-zoom', null);
  else wc.setZoomLevel(0);
  resetPinchZoom(wc);
}

// How far a pinch may magnify a window (1 = its own pixels, 3 = three times
// them). Despite the API's name these are page *scale* factors, not zoom levels.
const PINCH_MAX = 3;

// Back to 1:1 from a pinch. Chromium keeps that magnification in the compositor
// rather than in a zoom level, and Electron exposes no setter for it, so the way
// back is the limits themselves: pinning the range to exactly 1 makes Blink
// clamp the live scale into it, and widening it again leaves the window at 1:1.
// Ctrl+0 is expected to undo *both* kinds of zoom, the way it does in a browser.
function resetPinchZoom(wc: Electron.WebContents): void {
  wc.setVisualZoomLevelLimits(1, 1);
  wc.setVisualZoomLevelLimits(1, PINCH_MAX);
}

function enableZoom(win: BrowserWindow): void {
  const wc = win.webContents;
  wc.setVisualZoomLevelLimits(1, PINCH_MAX);
  // A reload takes the editor with it, so no page can leave the flag set.
  wc.on('did-start-loading', () => pageOwnsZoom.delete(wc));
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return;
    // Nothing prevented: the chord goes on to the page, whose editor zooms.
    if (pageOwnsZoom.has(wc)) return;
    if (input.key === '=' || input.key === '+') stepZoom(wc, ZOOM_STEP);
    else if (input.key === '-') stepZoom(wc, -ZOOM_STEP);
    else if (input.key === '0') resetZoom(wc);
    else return;
    event.preventDefault();
  });
  // Ctrl+wheel over a page this window frames, which the renderer cannot see
  // (framedZoom above). Chromium asks for the zoom by direction here, and a
  // window that owns its own zoom has already had this gesture answered in the
  // renderer, so only a framing window acts on it.
  wc.on('zoom-changed', (_event, direction) => {
    if (framedZoom.has(wc)) stepZoom(wc, direction === 'in' ? ZOOM_STEP : -ZOOM_STEP);
  });
  // F11 toggles fullscreen for this window.
  wc.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    }
  });
}

// Tear down and re-create the window's keyboard-input focus.
//
// Chromium keeps a text-input client per focused web view — the thing a Linux
// input method (ibus/fcitx, via the GTK IM module) attaches to — and a reload or
// an OS-level dialog leaves the page holding the old one. Blurring and
// re-focusing the web view is what makes Chromium hand out a fresh client, and
// it costs nothing when nothing needs it, so the callers below just do it.
function resetInputFocus(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  win.blurWebView();
  win.focusOnWebView();
}

// Ctrl/⌘+R force-reloads this window's renderer. A backup for when part of the
// UI becomes unresponsive — reloading resets all renderer state and event
// listeners without restarting the whole app, and (per resetInputFocus above)
// gives the fresh page a fresh keyboard-input focus with it.
function enableForceReload(win: BrowserWindow): void {
  const wc = win.webContents;
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return;
    if (input.key.toLowerCase() !== 'r') return;
    event.preventDefault();
    wc.once('did-finish-load', () => resetInputFocus(win));
    wc.reload();
  });
}

// The third fatal failure, and until now the silent one: the renderer *process*
// itself dying. A render throw is caught per pane (ErrorBoundary.tsx) and a dead
// orchestrator server is announced by ServerCrashBanner.tsx, but a renderer that
// is gone unmounts nothing and throws nothing — the window just stands there
// blank, with no way to tell it apart from a click that did nothing. Electron
// reports it as `render-process-gone`, so take that as the cue: reload the window
// (a renderer is stateless — everything on screen comes from the orchestrator)
// and hand the fresh one the reason, which it says in the same crash card as the
// other two (RendererCrashBanner.tsx).
export type RendererCrash = {
  reason: string; // Electron's own: 'crashed' | 'oom' | 'killed' | …
  exitCode: number;
  description: string; // that reason in words, shared with the native dialog below
};

// Reloading is only a way out while the failure was a one-off. A window whose
// replacement renderer dies as fast as the one it replaced (a crash on load) would
// otherwise spin forever, never on screen long enough to read, so a second death
// inside this window of the first goes to a native dialog instead.
const CRASH_LOOP_MS = 10_000;

const RENDERER_GONE_WORDS: Record<string, string> = {
  crashed: 'crashed',
  oom: 'ran out of memory',
  killed: 'was killed',
  'abnormal-exit': 'exited abnormally',
  'launch-failed': 'failed to start',
  'integrity-failure': 'failed its integrity check',
};

// How each window's renderer last died, held for the renderer that replaces it —
// which asks for it on mount (renderer-crash-info) rather than being sent it,
// since it doesn't exist yet at the moment there is something to say.
const rendererCrashes = new Map<number, RendererCrash>();

function enableCrashRecovery(win: BrowserWindow): void {
  let lastCrashAt = 0;
  // Set while the human has asked for a reload out of a hung window below: that
  // crash is one we caused on purpose, so it gets the reload without the card.
  let deliberate = false;

  const reloadWith = (crash: RendererCrash | null): void => {
    if (crash) rendererCrashes.set(win.id, crash);
    win.webContents.once('did-finish-load', () => resetInputFocus(win));
    win.reload();
  };

  win.webContents.on('render-process-gone', (_e, details) => {
    // A clean exit is the window on its way out, not a failure.
    if (details.reason === 'clean-exit' || win.isDestroyed()) return;
    console.error(`[main] renderer gone (${details.reason}, exit code ${details.exitCode})`);
    const now = Date.now();
    const looping = now - lastCrashAt < CRASH_LOOP_MS;
    lastCrashAt = now;
    const crash: RendererCrash = {
      reason: details.reason,
      exitCode: details.exitCode,
      description: RENDERER_GONE_WORDS[details.reason] ?? `stopped (${details.reason})`,
    };
    if (deliberate) {
      deliberate = false;
      reloadWith(null);
      return;
    }
    if (!looping) {
      reloadWith(crash);
      return;
    }
    dialog
      .showMessageBox(win, {
        type: 'error',
        title: 'Greenhouse',
        message: `This window's renderer ${crash.description} twice in a row.`,
        detail: `Reloading it landed straight back in the same failure (${crash.reason}, exit code ${crash.exitCode}). Try again, or close this window and keep working in another.`,
        buttons: ['Reload', 'Close window'],
        defaultId: 0,
        cancelId: 1,
      })
      .then(({ response }) => {
        if (win.isDestroyed()) return;
        if (response === 0) {
          lastCrashAt = 0; // the human asked for this one, so it starts the count over
          reloadWith(crash);
        } else {
          win.close();
        }
      });
  });

  // A renderer that is merely wedged (Chromium calls it after ~30s of an
  // unanswered input event) is the same blank-window experience for the human, so
  // say so rather than leaving them to guess. Reloading goes through a forced
  // crash because a reload request queues behind whatever is hanging the page.
  win.on('unresponsive', () => {
    dialog
      .showMessageBox(win, {
        type: 'warning',
        title: 'Greenhouse',
        message: 'This window has stopped responding.',
        detail: 'Give it more time, or reload it — everything on screen is rebuilt from the orchestrator, so nothing is lost.',
        buttons: ['Keep waiting', 'Reload'],
        defaultId: 0,
        cancelId: 0,
      })
      .then(({ response }) => {
        if (win.isDestroyed() || response !== 1) return;
        if (win.webContents.isCrashed()) {
          reloadWith(null);
          return;
        }
        deliberate = true;
        win.webContents.forcefullyCrashRenderer();
      });
  });

  win.on('closed', () => rendererCrashes.delete(win.id));
}

// Ask for a destination and write those bytes there. A cancelled dialog and an
// unwritable path are both just "no file saved" — the alternative is an error
// dialog for something the human can see didn't happen.
async function saveImageAs(win: BrowserWindow, src: string): Promise<void> {
  const image = await imageBytes(src);
  if (!image) return;
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: `image.${image.ext}`,
    filters: [{ name: 'Image', extensions: [image.ext] }],
  });
  if (canceled || !filePath) return;
  try {
    await fs.promises.writeFile(filePath, image.data);
  } catch {
    /* best-effort */
  }
}

// The window's right-click menu. Chromium has no default one (Electron doesn't
// ship a context menu), so every entry is built here, per event — nothing is
// cached, so dev mode toggling and the clicked target both take effect
// immediately, and with nothing applicable no menu pops up at all.
//
// - On an image: **Copy** copies the bitmap itself to the system clipboard, for
//   pasting a screenshot an agent attached (or one a human pasted) into
//   something else. `copyImageAt` takes the *decoded* image at that point, so it
//   works the same for an `attachment://` src and an inline `data:` URI without
//   us having to read either back. **Save image as…** does need the bytes, hence
//   attachment-store.ts's imageBytes.
// - On a link: **Copy link**. Only real `<a href>`s reach this, which in the app
//   means only http(s) ones (markdown.tsx renders every internal reference —
//   doc, drawing, request — as a <button>), so there's no `attachment://` UUID
//   to put on the clipboard by accident.
// - In a text field: the **Cut/Copy/Paste/Select all** the compose box has only
//   had by keyboard until now, as Electron's editing roles, enabled off
//   Chromium's own `editFlags` for the field (a read-only input offers no Paste).
// - Elsewhere with text selected: **Copy** that selection.
// - **Inspect Element** only when dev mode is on — see enableDevToolsGuard —
//   and beside it, in the main window, **Toggle welcome screen**.
function enableContextMenu(win: BrowserWindow): void {
  const wc = win.webContents;
  wc.on('context-menu', (_event, params) => {
    const items: Electron.MenuItemConstructorOptions[] = [];
    const group = (...added: Electron.MenuItemConstructorOptions[]): void => {
      if (items.length) items.push({ type: 'separator' });
      items.push(...added);
    };
    if (params.mediaType === 'image' && params.srcURL) {
      group(
        { label: 'Copy', click: () => wc.copyImageAt(params.x, params.y) },
        { label: 'Save image as…', click: () => void saveImageAs(win, params.srcURL) },
      );
    }
    if (/^https?:\/\//i.test(params.linkURL)) {
      group({ label: 'Copy link', click: () => clipboard.writeText(params.linkURL) });
    }
    const flags = params.editFlags;
    if (params.isEditable) {
      group(
        { role: 'cut', enabled: flags.canCut },
        { role: 'copy', enabled: flags.canCopy },
        { role: 'paste', enabled: flags.canPaste },
        { role: 'selectAll', enabled: flags.canSelectAll },
      );
    } else if (params.selectionText) {
      group({ role: 'copy', enabled: flags.canCopy });
    }
    if (devModeEnabled) {
      const dev: Electron.MenuItemConstructorOptions[] = [];
      // The welcome screen renders only while an install has no projects
      // (App.tsx), so once there is one this is the only way to look at it.
      // Main window only: it is the one that renders App, and the toggle is
      // sent to the window that was right-clicked.
      if (win === mainWin) {
        dev.push({
          label: 'Toggle welcome screen',
          click: () => wc.send('orchestrator:event', { name: 'dev:welcome_screen', data: {} }),
        });
      }
      dev.push({ label: 'Inspect Element', click: () => wc.inspectElement(params.x, params.y) });
      group(...dev);
    }
    if (items.length) Menu.buildFromTemplate(items).popup();
  });
}

// DevTools are off by default (dev mode disabled): block the keyboard
// shortcuts that open them. The matching right-click "Inspect Element" entry
// lives in enableContextMenu above.
// Reads devModeEnabled live on every event, so toggling the setting takes
// effect immediately for already-open windows too.
//
// F12/Ctrl+Shift+I are normally wired up by Electron's default application
// menu (the "Toggle Developer Tools" role's accelerator), but that menu is
// removed app-wide via Menu.setApplicationMenu(null) below (it's what hides
// the native File/Edit/View bar). With no menu, those accelerators no longer
// fire on their own, so this handler has to actually call toggleDevTools()
// itself when dev mode is on rather than just relying on preventDefault()'s
// absence to let a default handler run.
function enableDevToolsGuard(win: BrowserWindow): void {
  const wc = win.webContents;
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const toggleCombo = (input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i';
    if (input.key !== 'F12' && !toggleCombo) return;
    event.preventDefault();
    if (devModeEnabled) wc.toggleDevTools();
  });
}

// In development the renderer's modules come from the Vite dev server over
// http. When the orchestrator's podman commands run while a window loads,
// Chromium reports a network change and cancels every request in flight with
// ERR_NETWORK_CHANGED; the window then has no modules and stays blank, or shows
// "Failed to fetch dynamically imported module". A reload loads them, so a
// window that logs that error is reloaded, at most DEV_RELOADS times. A
// packaged app loads its files from disk and is not affected.
const DEV_RELOADS = 3;
const BLANK_CHECK_MS = 1500;
function reloadOnFailedModules(win: BrowserWindow): void {
  let reloads = 0;
  win.webContents.on('console-message', (details) => {
    if (reloads >= DEV_RELOADS || !details.message.includes('Failed to fetch dynamically imported module')) return;
    reloads++;
    win.webContents.reload();
  });
  // A module the page imports statically fails as a script load, which logs
  // nothing to the console: the page then has rendered nothing into #root by
  // the time a working one has drawn its title bar.
  win.webContents.on('did-finish-load', () => {
    setTimeout(() => {
      if (win.isDestroyed()) return;
      void win.webContents
        .executeJavaScript(`!document.getElementById('root')?.childElementCount`)
        .then((blank: boolean) => {
          if (blank && reloads < DEV_RELOADS) {
            reloads++;
            win.webContents.reload();
          }
        })
        .catch(() => {});
    }, BLANK_CHECK_MS);
  });
}

function loadRenderer(win: BrowserWindow, hash = ''): void {
  // electron-vite sets ELECTRON_RENDERER_URL in dev; loads the built file in prod.
  if (process.env.ELECTRON_RENDERER_URL) {
    reloadOnFailedModules(win);
    win.loadURL(process.env.ELECTRON_RENDERER_URL + (hash ? `#${hash}` : ''));
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'), hash ? { hash } : undefined);
  }
}

// Directory autocomplete for the new-request form's path fields: given a
// (possibly partial) path, list sibling/child directories whose name matches
// what's typed after the last slash. Never throws — an unreadable/nonexistent
// dir just yields no suggestions.
function listDirs(partial: string): string[] {
  const expanded = partial.startsWith('~') ? partial.replace(/^~/, os.homedir()) : partial;
  const endsWithSep = expanded.endsWith(path.sep) || expanded === '';
  const base = endsWithSep ? expanded || os.homedir() : expanded;
  const dir = path.resolve(endsWithSep ? base : path.dirname(base));
  const prefix = endsWithSep ? '' : path.basename(base);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => (prefix ? n.toLowerCase().startsWith(prefix.toLowerCase()) : !n.startsWith('.')))
    .filter((n) => {
      try {
        return fs.statSync(path.join(dir, n)).isDirectory();
      } catch {
        return false;
      }
    })
    .sort()
    .slice(0, 50)
    .map((n) => path.join(dir, n));
}

// The compose forms' check for a typed context-directory path (run when Add
// commits it): expand `~` the way listDirs does, resolve to an absolute path,
// and verify what the orchestrator will require of it when the request is
// filed — the path exists, is a directory, and contains no colon (it becomes a
// podman `-v` mount, which splits on colons). Answers the resolved path so the
// form can store what will actually be mounted rather than the spelling typed.
function checkDir(p: string): { dir?: string; error?: string } {
  const typed = String(p || '').trim();
  if (!typed) return { error: 'directory path required' };
  const expanded = typed.startsWith('~') ? typed.replace(/^~/, os.homedir()) : typed;
  const dir = path.resolve(expanded);
  if (dir.includes(':')) return { dir, error: 'the path contains ":", which cannot be mounted' };
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch {
    return { dir, error: 'no such directory' };
  }
  if (!stat.isDirectory()) return { dir, error: 'not a directory' };
  return { dir };
}

let mainWin: BrowserWindow | null = null;

// Every window gets these. `spellcheck: false` keeps Chromium from marking up
// prose typed into a request, a comment or any other field with red squiggles
// (paired with the empty spellchecker language list set in whenReady, below).
const WEB_PREFERENCES: Electron.WebPreferences = {
  preload: join(__dirname, '../preload/index.js'),
  sandbox: false,
  spellcheck: false,
};

// No window may open smaller than this, whether the size comes from a default
// below, from what the human last dragged a window of that kind to, or from the
// clamp to the display in spawnWindow.
const MIN_WIDTH = 600;
const MIN_HEIGHT = 300;

// window-state.json, read on first use and written back through the same store
// by everything that remembers geometry (see window-state.ts). `app.getPath`
// answers a different directory before `app.setName` has run, hence the lazy
// open rather than a module-level constant.
let windowStateStore: WindowStateStore | null = null;
const windowState = (): WindowStateStore =>
  (windowStateStore ??= openWindowState(path.join(app.getPath('userData'), 'window-state.json')));

function loadMainWindowState(): MainWindowState | null {
  const state = windowState().mainWindow();
  if (!state) return null;
  // Discard a saved position that no longer lands on any connected display
  // (e.g. a monitor was unplugged) so Electron falls back to centering it.
  if (typeof state.x === 'number' && typeof state.y === 'number') {
    const onScreen = screen.getAllDisplays().some((d) => {
      const b = d.bounds;
      return state.x! >= b.x && state.y! >= b.y && state.x! < b.x + b.width && state.y! < b.y + b.height;
    });
    if (!onScreen) {
      delete state.x;
      delete state.y;
    }
  }
  return state;
}

function saveMainWindowState(win: BrowserWindow): void {
  // getNormalBounds() gives the restored (non-maximized/minimized) geometry
  // even while the window is currently maximized or minimized.
  const bounds = win.getNormalBounds();
  windowState().rememberMainWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    isMaximized: win.isMaximized(),
    isMinimized: win.isMinimized(),
  });
  windowState().persist();
}

// A secondary window's size is remembered per kind (window-state.ts), and it is
// recorded while the human is still dragging: a window opened before they let go
// of the edge should already open at the new size. `resize` fires for every
// frame of that drag, so the store is updated on each one and the write to disk
// is left on a timer, restarted per event and per kind.
const SIZE_WRITE_DELAY_MS = 400;
const pendingSizeWrites = new Map<WindowKind, ReturnType<typeof setTimeout>>();

function rememberWindowSize(kind: WindowKind, win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  // getNormalBounds() again, so maximizing a popout doesn't make every later
  // window of its kind open at the size of the screen.
  const { width, height } = win.getNormalBounds();
  if (!windowState().rememberSize(kind, { width, height })) return;
  const pending = pendingSizeWrites.get(kind);
  if (pending) clearTimeout(pending);
  pendingSizeWrites.set(kind, setTimeout(() => flushWindowSize(kind), SIZE_WRITE_DELAY_MS));
}

// Write a size that changed inside the last SIZE_WRITE_DELAY_MS when the window
// is closing (or the app quitting, which closes every window) before its timer
// fires. Only a pending write is flushed: a window that is merely being closed
// has no size of its own to contribute, so quitting with two popouts open can't
// have the untouched one overwrite the size the human just gave the other.
function flushWindowSize(kind: WindowKind): void {
  const pending = pendingSizeWrites.get(kind);
  if (!pending) return;
  clearTimeout(pending);
  pendingSizeWrites.delete(kind);
  windowState().persist();
}

// The app paints its own title bar strip (design/window-chrome.md), so every
// window is created with the operating system's hidden. On macOS that keeps the
// traffic lights, which the system goes on drawing over our content. On Windows
// and Linux nothing would be drawn, so Electron is asked for the window-controls
// overlay instead: it paints the minimize/maximize/close cluster over the strip
// and defines the env(titlebar-area-*) CSS variables the renderer sizes the
// strip from. TITLE_BAR_HEIGHT is the fallback the renderer's CSS uses where
// those variables do not exist, which is macOS.
const TITLE_BAR_HEIGHT = 34;

// The overlay's colors have to match what the renderer paints behind them, or
// the cluster reads as a differently colored block in the corner. Only the
// renderer can resolve them, since the palette is CSS (28 themes x 2 modes), so
// it reports them per window and they are remembered here for the *next* window
// to be created with. The literals are the default theme's rail color, used
// only until the first page reports.
let titleBarColors = { color: '#e9e7f2', symbolColor: '#3a3450' };

function titleBarOptions(): Electron.BrowserWindowConstructorOptions {
  if (process.platform === 'darwin') return { titleBarStyle: 'hidden' };
  return {
    titleBarStyle: 'hidden',
    titleBarOverlay: { ...titleBarColors, height: TITLE_BAR_HEIGHT },
  };
}

// Fullscreen stops the window controls being drawn on every platform, and no
// platform says so in a way CSS can rely on: macOS has no overlay to report at
// all, and the Electron this app pins goes on reporting a title bar area in
// fullscreen while painting no buttons in it (design/window-chrome.md's table).
// So the page is told here instead, and its strip collapses off this event
// rather than off the environment variables.
function enableTitleBar(win: BrowserWindow): void {
  const send = (on: boolean): void => win.webContents.send('window:fullscreen', on);
  win.on('enter-full-screen', () => send(true));
  win.on('leave-full-screen', () => send(false));
}

function createWindow(): void {
  const saved = loadMainWindowState();
  mainWin = new BrowserWindow({
    x: saved?.x,
    y: saved?.y,
    width: saved?.width ?? 1100,
    height: saved?.height ?? 780,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: 'Greenhouse',
    icon,
    ...titleBarOptions(),
    webPreferences: WEB_PREFERENCES,
  });
  if (saved?.isMaximized) mainWin.maximize();
  else if (saved?.isMinimized) mainWin.minimize();
  enableTitleBar(mainWin);
  enableZoom(mainWin);
  enableContextMenu(mainWin);
  enableDevToolsGuard(mainWin);
  enableForceReload(mainWin);
  enableCrashRecovery(mainWin);
  enableExternalLinks(mainWin);
  loadRenderer(mainWin);
  mainWin.on('close', () => saveMainWindowState(mainWin!));
  // Closing the main window closes all spawned (popout/compose) windows too.
  mainWin.on('closed', () => {
    mainWin = null;
    for (const w of BrowserWindow.getAllWindows()) w.close();
  });
}

// How long after a popout's page has loaded spawnWindow shows it if
// ready-to-show has not (see there): long enough for the first frame under X11,
// short enough not to read as a window that failed to open.
const REVEAL_FALLBACK_MS = 300;

// Open a secondary window cascaded on top of the currently-focused window (or
// OS-centered if there isn't one), then show + focus it so it appears on top.
// `centerOnMain` instead centers it over the main window (still just an
// initial position — the user can move it afterward); `contentSize` makes
// width/height describe the web content area rather than the outer frame, so
// callers can size a window to fit specific content regardless of OS chrome.
//
// `kind` is which remembered size this window opens at and which one it updates
// when the human resizes it (window-state.ts). The width/height a caller passes
// are only the default for a kind nothing has been dragged to yet.
function spawnWindow(
  kind: WindowKind,
  width: number,
  height: number,
  title: string,
  hash: string,
  opts: { centerOnMain?: boolean; contentSize?: boolean } = {},
): BrowserWindow {
  const parent = BrowserWindow.getFocusedWindow();
  const remembered = windowState().size(kind);
  // Clamp to the display this window is about to open on: the one it is being
  // positioned against rather than the primary one, which on a second monitor
  // is a different size. Both a remembered size, which may come from a larger
  // monitor that is no longer attached, and a default bigger than a small
  // screen would otherwise open a window with its own header off the bottom.
  const near = (opts.centerOnMain ? mainWin : parent) ?? mainWin ?? parent;
  const area = (near ? screen.getDisplayMatching(near.getBounds()) : screen.getPrimaryDisplay())
    .workAreaSize;
  const fit = (want: number, min: number, available: number): number =>
    Math.max(min, Math.min(want, available - 60));
  const w = fit(remembered?.width ?? width, MIN_WIDTH, area.width);
  // A caller sizing by content asked for room for its form, and our own title
  // bar strip is inside that content area, so it needs the strip's height on
  // top or the form opens that much shorter than it was measured to be.
  const wanted = remembered?.height ?? (opts.contentSize ? height + TITLE_BAR_HEIGHT : height);
  const h = fit(wanted, MIN_HEIGHT, area.height);
  const winOpts: Electron.BrowserWindowConstructorOptions = {
    width: w,
    height: h,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title,
    show: false,
    icon,
    // A remembered size is the outer size the human dragged the window to, so
    // it must not be read as a content size: that would add the frame back on
    // every reopen and the window would creep larger each time.
    useContentSize: remembered ? false : opts.contentSize,
    ...titleBarOptions(),
    webPreferences: WEB_PREFERENCES,
  };
  if (opts.centerOnMain && mainWin) {
    const b = mainWin.getBounds();
    winOpts.x = Math.round(b.x + (b.width - w) / 2);
    winOpts.y = Math.round(b.y + (b.height - h) / 2);
  } else if (parent) {
    const b = parent.getBounds();
    winOpts.x = b.x + 40;
    winOpts.y = b.y + 40;
  } else {
    winOpts.center = true;
  }
  const win = new BrowserWindow(winOpts);
  enableTitleBar(win);
  enableZoom(win);
  enableContextMenu(win);
  enableDevToolsGuard(win);
  enableForceReload(win);
  enableCrashRecovery(win);
  enableExternalLinks(win);
  win.on('resize', () => rememberWindowSize(kind, win));
  win.on('close', () => flushWindowSize(kind));
  const reveal = (): void => {
    if (win.isDestroyed() || win.isVisible()) return;
    win.show();
    win.focus();
  };
  win.once('ready-to-show', reveal);
  // Under Wayland a window created hidden never draws a frame, so Electron
  // never emits ready-to-show and the window would stay hidden. The page has
  // loaded by did-finish-load; show it a moment later if ready-to-show has not
  // already. Under X11, macOS and Windows ready-to-show comes first and this
  // does nothing.
  win.webContents.once('did-finish-load', () => setTimeout(reveal, REVEAL_FALLBACK_MS));
  loadRenderer(win, hash);
  return win;
}

// Slack-style popout: a standalone window showing just one task (no sidebar).
//
// `form` is the same window opened on a draft to compose it in (the renderer's
// openDraftWindow): sized to fit the request form without scrollbars (its rows
// at the pane's own insets, with one account and no context directory added:
// the pane needs 683px, and spawnWindow adds the title bar strip on top),
// centred over the main window, and remembered apart from the popouts of
// requests under way, since a form is narrow and fixed in what it has to fit
// where a diff is wide. Sized as content size, so OS window-frame chrome
// doesn't eat into it.
// The base size fits the form at zoom level 0; scale it by the current zoom
// factor (shared across windows via Electron's per-origin zoom) so a zoomed-in
// user doesn't get a window too small for its own (zoomed) content. Both the
// content sizing and the zoom scaling apply only until the human resizes a form
// window: after that spawnWindow opens the next one at the outer size they
// picked, zoom included, since they chose it at their own zoom level.
function openTaskWindow(taskId: string, form = false): void {
  if (!form) {
    spawnWindow('other', 920, 800, 'Request', `task=${taskId}`);
    return;
  }
  const zoomFactor = (BrowserWindow.getFocusedWindow() ?? mainWin)?.webContents.getZoomFactor() ?? 1;
  spawnWindow(
    'request-form',
    Math.round(640 * zoomFactor),
    Math.round(690 * zoomFactor),
    'New request',
    `task=${taskId}`,
    { centerOnMain: true, contentSize: true },
  );
}

// The same popout for a GitHub pull request, off the PRs list's rows. Wider than
// a request's, since a PR window is all diff and has no conversation column.
function openPrWindow(projectId: string, number: number): void {
  spawnWindow('other', 1100, 800, `#${number}`, `pr=${projectId}:${number}`);
}

// A whole project in its own window (ctrl/middle-click its nav-rail item):
// the same App, scoped to that project and without the rail. Sized like the
// main window, minus the rail it doesn't have.
function openProjectWindow(projectId: string, name: string): void {
  spawnWindow('other', 1020, 780, name || 'Project', `project=${projectId}`);
}

// Configuration modal, popped out into its own window (ctrl/middle-click on
// the nav-rail button).
function openConfigWindow(): void {
  spawnWindow('config', 600, 520, 'Configuration', 'config');
}

// A Live Revision, in the window that builds and then frames it
// (design/live-revision-spike.md §5.3 — LiveRevisionWindow.tsx does the launch).
// Bigger than the other popouts because what it frames is a whole application
// rather than a view of ours (spawnWindow clamps that to the display, so a
// small screen still gets a window whose header is on it).
//
// One window per revision, reopened by focusing rather than by spawning a
// second: two windows on one revision would both be framing the same container,
// and closing either would start the countdowns that reclaim it under the other.
const liveRevisionWindows = new Map<string, BrowserWindow>();

function openLiveRevisionWindow(source: unknown, label: string): void {
  const key = JSON.stringify(source);
  const existing = liveRevisionWindows.get(key);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return;
  }
  const win = spawnWindow(
    'other',
    1280,
    900,
    `Live Revision — ${label}`,
    `live?${new URLSearchParams({ source: key, label })}`,
  );
  // The revision this window frames has its own zoom, starting at 100%: the
  // window's Ctrl+=/-/0 and ctrl+scroll move that rather than Greenhouse's own
  // chrome, here or in any other window (frameOwnsZoom above).
  frameOwnsZoom(win);
  liveRevisionWindows.set(key, win);
  // Closing the window is what closes the Live Revision: the container's stop
  // and its image's removal are counted from here (Orchestrator#closeLiveRevision),
  // and reopening inside either countdown cancels it. Main answers for this
  // rather than the page, because a window can also be closed by the OS, by
  // ⌘W or by the app quitting, and none of those is a click the page hears.
  win.on('closed', () => {
    liveRevisionWindows.delete(key);
    client?.request('closeLiveRevision', { source }).catch(() => {
      // best-effort: a server that is already gone has nothing left to reclaim
    });
  });
}

// Fire a native OS notification when a request transitions to AWAITING_REVIEW.
// The orchestrator re-emits task:ready_for_review after every submit (initial,
// addressed-comments, rebased), so this fires each time a request is waiting on
// the human. Clicking it pops the task open in its own window.
async function notifyReadyForReview(taskId: string): Promise<void> {
  if (!Notification.isSupported()) return;
  let title = 'A request';
  try {
    const task = (await client!.request('getTask', { id: taskId })) as { title?: string } | null;
    if (task?.title) title = task.title;
  } catch {
    // best-effort: fall back to the generic title if the lookup fails
  }
  const n = new Notification({
    title: 'Ready for review',
    body: `${title} is ready for review.`,
  });
  n.on('click', () => openTaskWindow(taskId));
  n.show();
}

// The hosts the human's own projects have a GitHub remote at (`remote.origin.url`,
// parsed by the orchestrator and carried on every project row) — what makes
// open-external's second allowance "their forge" rather than "the web". Read per
// click rather than cached: it's one in-memory orchestrator call, and a project
// can be added while the app is open.
async function projectGitHubHosts(): Promise<Set<string>> {
  try {
    const projects = (await client!.request('listProjects', {})) as {
      github?: { host?: string } | null;
    }[];
    return new Set(projects.map((p) => p.github?.host).filter((h): h is string => !!h));
  } catch {
    return new Set();
  }
}

// How long the `open-project-folder` handler below waits for shell.openPath to
// answer before it treats the folder as launched. See that handler for why the
// wait is bounded at all.
const OPEN_PATH_GRACE_MS = 1_500;

// Push a narration install's progress to every window, down the same channel as
// orchestrator events (under a `narration:` name, since it's ours rather than
// from the server — as `server:exited` is). Throttled: the download reports every
// chunk, which is some 1400 events for 90 MB, and nobody can read that.
const NARRATION_STATUS_INTERVAL_MS = 250;
let lastNarrationStatusAt = 0;
function broadcastNarrationStatus(status: NarrationStatus): void {
  const now = Date.now();
  if (status.state === 'installing' && now - lastNarrationStatusAt < NARRATION_STATUS_INTERVAL_MS) return;
  lastNarrationStatusAt = now;
  for (const w of BrowserWindow.getAllWindows()) {
    w.webContents.send('orchestrator:event', { name: 'narration:status', data: status });
  }
}

app.on('second-instance', () => {
  if (mainWin) {
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.focus();
  }
});

app.whenReady().then(async () => {
  // Losing the lock has to short-circuit the whole of startup, not just skip
  // the window: everything below spawns an orchestrator server and starts
  // handing out IPC against the shared DB, which is the exact thing the lock
  // exists to keep single.
  if (!(await singleInstanceLock)) {
    app.quit();
    return;
  }

  Menu.setApplicationMenu(null); // hide the default File/Edit/View… menu

  // The other half of switching spell checking off (see WEB_PREFERENCES): with
  // no languages to check against, Chromium never fetches its ~450 KB hunspell
  // dictionary into userData at startup, which it otherwise does regardless of
  // any window's `spellcheck` flag. No-op on macOS, which uses the OS
  // spellchecker and downloads nothing.
  session.defaultSession.setSpellCheckerLanguages([]);

  // macOS ignores the per-window `icon` option (the dock/app icon comes from the
  // bundle), so set it explicitly for dev/unpackaged runs. Best-effort: setIcon
  // throws if the file will not load, and a decorative icon is never worth
  // failing a launch over. The `files` entry in electron-builder.yml is what
  // keeps it present in a packaged build; this is the belt to its braces.
  try {
    app.dock?.setIcon(icon);
  } catch (e) {
    console.error('[main] could not set the dock icon:', e);
  }

  // Serve attachment://<bucket>/<name> off disk — out of the attachments store,
  // or out of a request's workspace for the one bucket kept there (attachmentFile
  // resolves either, and is what keeps a URL from escaping what it resolved to),
  // streamed and honouring a byte range — which is what an audio/video
  // attachment's player needs to know a clip's duration and to seek in it
  // (parseRange). An <img> never sends a Range and just gets the whole file, as
  // it always did.
  protocol.handle('attachment', async (request) => {
    try {
      const file = attachmentFile(request.url);
      if (!file) return new Response(null, { status: 400 });
      const mime = ATTACHMENT_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      const { size } = await fs.promises.stat(file);
      const range = parseRange(request.headers.get('Range'), size);
      const body = Readable.toWeb(
        fs.createReadStream(file, range ? { start: range.start, end: range.end } : {}),
      ) as ReadableStream<Uint8Array>;
      return new Response(body, {
        status: range ? 206 : 200,
        headers: {
          'Content-Type': mime,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(range ? range.end - range.start + 1 : size),
          ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${size}` } : {}),
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });

  // Serve widget://<uuid>/… from the same store, as the bundle it names plus the
  // strict CSP that keeps it in its box (WIDGET_CSP). Everything a widget could
  // reach — the network, the loopback ports live previews publish, other
  // attachments — is denied by that header, and the frame itself is sandboxed
  // without `allow-same-origin` on the renderer side, so the origin this scheme
  // gives it is opaque in practice.
  //
  // Each read prepends widgetDocument's prelude, which is what an opaque origin
  // costs a bundle that never asked for one: the two storage globals throw on
  // access there rather than being absent, and an uncaught error of any kind
  // renders as nothing at all. Doing it here rather than at copy-out time keeps
  // the stored file exactly as the agent wrote it, and applies to every bundle
  // attached before the prelude existed.
  protocol.handle('widget', async (request) => {
    try {
      const file = widgetFile(request.url);
      if (!file) return new Response(null, { status: 400 });
      const html = widgetDocument(await fs.promises.readFile(file, 'utf8'));
      return new Response(html, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': WIDGET_CSP,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });

  client = new OrchestratorClient();
  // broadcast orchestrator events to every open window
  client.on('event', (evt) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('orchestrator:event', evt);
    if (evt.name === 'task:ready_for_review' && evt.data?.taskId) {
      notifyReadyForReview(evt.data.taskId);
    }
    if (evt.name === 'config:updated') {
      devModeEnabled = (evt.data as { settings?: { devMode?: boolean } })?.settings?.devMode === true;
    }
  });
  // A dead server means nothing in the app works any more, and until now that
  // was only visible as an unresponsive UI plus a V8 dump in whatever terminal
  // launched us (nothing at all for a packaged launch). Push it down the same
  // channel as orchestrator events — under a `server:` name, since it's about
  // the process rather than from it — so every window can show it
  // (ServerCrashBanner.tsx). An expected exit is our own SIGTERM on quit.
  client.on('server-exit', (info: ServerExit) => {
    if (info.expected) return;
    lastServerExit = info;
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send('orchestrator:event', { name: 'server:exited', data: info });
    }
  });
  // …and held, because the event alone would be missed by exactly the windows
  // that need it: one opened after the crash, and one the human force-reloaded
  // (Ctrl+R) *because* the app had gone unresponsive. Every window asks for this
  // on mount (ServerCrashBanner).
  ipcMain.handle('server-exit-info', () => lastServerExit);
  // The renderer half of the same question, asked by the page that replaced a
  // dead one (RendererCrashBanner). Handed over once: whoever asks next is a
  // window the human has reloaded themselves, which is a fresh start.
  ipcMain.handle('renderer-crash-info', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return null;
    const crash = rendererCrashes.get(win.id) ?? null;
    rendererCrashes.delete(win.id);
    return crash;
  });
  client.start();
  client
    .request('getConfig', {})
    .then((cfg) => {
      devModeEnabled = (cfg as { settings?: { devMode?: boolean } })?.settings?.devMode === true;
    })
    .catch(() => {
      // best-effort: dev mode simply stays disabled if the initial fetch fails
    });

  ipcMain.handle('orchestrator:cmd', (_e, cmd: string, args: unknown) => client!.request(cmd, args));
  ipcMain.on('open-task-window', (_e, taskId: string, opts?: { form?: boolean }) =>
    openTaskWindow(taskId, !!opts?.form),
  );
  ipcMain.on('open-pr-window', (_e, projectId: string, number: number) => openPrWindow(projectId, number));
  ipcMain.on('open-project-window', (_e, projectId: string, name: string) => openProjectWindow(projectId, name));
  ipcMain.on('open-config-window', () => openConfigWindow());
  ipcMain.on('open-live-revision', (_e, source: unknown, label: string) =>
    openLiveRevisionWindow(source, label),
  );
  // The colors the window-controls overlay is painted in, resolved from the
  // current theme by the page that is painting the strip behind it (TitleBar.tsx).
  // Applied to the window that reported them and kept for the next window created.
  ipcMain.on('set-title-bar-colors', (e, colors: { color: string; symbolColor: string }) => {
    titleBarColors = { color: colors.color, symbolColor: colors.symbolColor };
    if (process.platform === 'darwin') return; // the OS draws the lights; there is no overlay to color
    try {
      BrowserWindow.fromWebContents(e.sender)?.setTitleBarOverlay({
        ...titleBarColors,
        height: TITLE_BAR_HEIGHT,
      });
    } catch {
      // A platform that ignored titleBarOverlay at creation rejects this too;
      // the strip is still painted, only the buttons keep their old color.
    }
  });
  // Ctrl+scroll zoom: the renderer detects ctrl+wheel (see zoom-wheel.ts) and
  // reports a step here, mirroring enableZoom's Ctrl+=/- keyboard handling. In a
  // window that frames a page of its own, both go to that page instead
  // (framedZoom above).
  ipcMain.on('zoom-by', (e, delta: number) => stepZoom(e.sender, delta));
  // …and the other direction: the page says it is zooming something of its own
  // (an open drawing), so the window's Ctrl+=/-/0 stop firing until it says
  // otherwise — see pageOwnsZoom above.
  ipcMain.on('suspend-zoom', (e, on: boolean) => {
    if (on) pageOwnsZoom.add(e.sender);
    else pageOwnsZoom.delete(e.sender);
  });
  ipcMain.handle('list-dirs', (_e, partial: string) => listDirs(partial));
  ipcMain.handle('check-dir', (_e, p: string) => checkDir(p));
  // Read a *text* attachment back as a string, for the three surfaces that need
  // the bytes rather than a `src`: a Markdown attachment
  // (`attachment://doc/<uuid>.md`, written by the orchestrator's doc-reference
  // copy-out — see attachments.ts) rendered in the doc side sheet
  // (DocSheet.tsx), a `.excalidraw` scene opened in the drawing editor
  // (drawing.tsx), and a `.cast` terminal recording replayed in the conversation
  // (CastPlayer.tsx — a recording is the program's output, so the player needs
  // the text rather than a URL a media element could stream).
  // Not served over the `attachment:` protocol like an image:
  // that scheme is only in the renderer's img-src CSP, and a fetch of it would
  // need connect-src too. Same `<uuid>.<ext>` name check as the protocol
  // handler, narrowed to those types so this can't be used to slurp any other
  // attachment's bytes as text.
  // The ceiling this hands back: the largest copy-out any of these three kinds
  // has (a terminal recording's 2 MB — orchestrator attachments.ts), so nothing
  // that was allowed in is unreadable here.
  const MAX_TEXT_ATTACHMENT = 2 * 1024 * 1024;
  ipcMain.handle('read-attachment-text', async (_e, url: string) => {
    const file = attachmentFile(url, /^[a-f0-9-]+\.(md|markdown|excalidraw|cast)$/i);
    if (!file) throw new Error('not a readable text attachment');
    const text = await fs.promises.readFile(file, 'utf8');
    // The copy-out already caps a doc at 1 MB and a recording at 2 MB;
    // belt-and-braces so a hand-placed file can't wedge the renderer with tens of
    // MB of Markdown. A drawing and a recording are both parsed wholesale, so the
    // same clamp would hand back something that reads as garbage — they fail
    // loudly instead, and the editor/player says the file couldn't be read.
    if (text.length <= MAX_TEXT_ATTACHMENT) return text;
    if (/\.(excalidraw|cast)$/i.test(file)) throw new Error('this attachment is too large to open');
    return text.slice(0, MAX_TEXT_ATTACHMENT);
  });
  // Persist something the human attached — a pasted screenshot, a dropped file,
  // a drawing — into the same attachmentsDir store the agent's copy-out writes
  // to, returning an `attachment://<bucket>/<uuid>.<ext>` URL. Only this small
  // URL then rides in the message text/DB — the (possibly large, verbatim) bytes
  // stay out of it, just like an agent attachment. The `<uuid>.<ext>` shape
  // matches what the `attachment:` protocol handler above will serve.
  //
  // The bucket is read off the extension, which is the same thing that decides
  // it for an agent's attachment (orchestrator attachments.ts): a picture lands
  // in `img/` beside the agent's screenshots, everything else in `file/`. It
  // tells the two apart for the one reader that treats them differently —
  // mountEmbeddedAttachments, which gives a screenshot a keyed name in the clone
  // and keeps a regular file's own filename so the agent can refer to it.
  const storeAttachment = (ext: string, bytes: Uint8Array): string => {
    const file = `${randomUUID()}${ext}`;
    fs.mkdirSync(attachmentsDir, { recursive: true });
    fs.writeFileSync(path.join(attachmentsDir, file), Buffer.from(bytes));
    return `attachment://${ATTACHMENT_MIME[ext]?.startsWith('image/') ? 'img' : 'file'}/${file}`;
  };
  ipcMain.handle('save-attachment', (_e, name: string, bytes: Uint8Array) => {
    const m = /\.([a-z0-9]+)$/i.exec(name || '');
    return storeAttachment(m ? `.${m[1].toLowerCase()}` : '.bin', bytes);
  });
  // Screenshot a rectangle of the calling window into the same store, for a
  // widget's "Attach screenshot" button (WidgetCard). The widget frame runs at
  // an opaque origin, so the renderer cannot read its pixels; the window's own
  // composited output is the only place they can be read from. The rect arrives
  // in CSS pixels from getBoundingClientRect, and capturePage takes DIPs, which
  // differ by the page zoom the human set with the zoom shortcuts.
  ipcMain.handle(
    'capture-attachment',
    async (e, rect: { x: number; y: number; width: number; height: number }) => {
      const zoom = e.sender.getZoomFactor();
      const x = Math.max(0, Math.round(rect.x * zoom));
      const y = Math.max(0, Math.round(rect.y * zoom));
      const width = Math.round((rect.x + rect.width) * zoom) - x;
      const height = Math.round((rect.y + rect.height) * zoom) - y;
      if (!(width > 0 && height > 0)) throw new Error('nothing on screen to capture');
      const image = await e.sender.capturePage({ x, y, width, height });
      return storeAttachment('.png', image.toPNG());
    },
  );
  // Open a URL in the human's real browser, under external-url.ts's policy:
  // loopback preview origins, plus https on a host one of their projects has a
  // GitHub remote at (the PR page's "Open on GitHub", which the loopback-only
  // rule used to drop silently).
  ipcMain.handle('open-external', async (_e, url: string) => {
    if (!isAllowedExternalUrl(url, await projectGitHubHosts())) return false;
    shell.openExternal(url);
    return true;
  });
  // Drop everything Chromium remembers about a loopback preview origin, so the
  // frame about to load it shows what is serving there now rather than what the
  // cache kept from the app that held the port before (external-url.ts's
  // previewOrigin says why an origin here is shared, preview-modal.tsx is the one
  // caller). One origin at a time, and only ever one of ours: nothing of the
  // app's own or of a project's real site is in the filter.
  ipcMain.handle('forget-preview-origin', async (_e, url: string) => {
    const origin = previewOrigin(url);
    if (!origin) return false;
    await session.defaultSession.clearData({ origins: [origin] });
    return true;
  });
  // Reveal a crash artifact in the OS file manager, for the crash banner's
  // "Show file" on a .heapsnapshot. Confined to the diagnostics dir so a path
  // arriving from the renderer can't point the file manager at anything else.
  ipcMain.handle('show-in-folder', (_e, file: string) => {
    const resolved = path.resolve(file);
    if (path.dirname(resolved) !== path.resolve(DIAGNOSTIC_DIR)) return false;
    if (!fs.existsSync(resolved)) return false;
    shell.showItemInFolder(resolved);
    return true;
  });
  // Open a project's local-configuration folder in the OS file manager (Project
  // settings → Local configuration). The path comes from the orchestrator rather
  // than the renderer — it is the one side that knows where a project's overlay
  // lives and confines the name to it (project-config.ts's localConfigPath) — so
  // what arrives here is already ours, the way show-in-folder above confines a
  // crash artifact to the diagnostics dir.
  ipcMain.handle('open-config-folder', async (_e, projectId: string, name: string) => {
    const dir = (await client!.request('projectConfigEditDir', { projectId, name })) as string;
    const err = await shell.openPath(dir);
    return err ? false : true;
  });
  // Open a project's repo in the OS file manager (the nav rail's project menu →
  // Open folder). Which directory that is comes from the orchestrator, the one
  // side that resolves a project's stored git path to the working tree above it
  // (projectRepoDir), so the renderer names a project rather than a path, the
  // same split as open-config-folder above. A failure throws rather than
  // returning false, so the rail can say why nothing opened.
  ipcMain.handle('open-project-folder', async (_e, projectId: string) => {
    const dir = (await client!.request('projectRepoDir', { projectId })) as string;
    // shell.openPath answers with '' or a reason, but only where the desktop
    // answers back. With no dbus session its promise stays pending indefinitely
    // (measured at 6s and still going, both with an `xdg-open` on PATH and
    // without one, though in the first case the launcher really did run), and an
    // invoke whose handler never settles is eventually rejected by Electron with
    // "reply was never sent" — which would put a nonsense reason in front of the
    // human about a folder that did open. So wait only long enough to catch a
    // reason it does give, and read still-pending as launched.
    const err = await Promise.race([
      shell.openPath(dir),
      new Promise<string>((resolve) => setTimeout(() => resolve(''), OPEN_PATH_GRACE_MS)),
    ]);
    if (err) throw new Error(err);
    return true;
  });
  // Open a shell in a request's container in the human's own terminal emulator.
  // Thawing and re-freezing are the orchestrator's (it owns the container's
  // frozen state); the spawn is ours, the way show-in-folder above hands a path
  // to the platform's file manager. The container stays thawed for as long as the
  // launched shell lives — endTerminal is called from launchTerminal's exit
  // handler, not here.
  ipcMain.handle('open-terminal', async (_e, taskId: string) => {
    const { argv } = (await client!.request('beginTerminal', { taskId })) as { argv: string[] };
    const config = (await client!.request('getConfig', {})) as { settings: { terminalCommand?: string } };
    const template = (config.settings.terminalCommand || '').trim() || defaultTerminalCommand();
    try {
      await launchTerminal(template, ['podman', ...argv], () => {
        client?.request('endTerminal', { taskId }).catch(() => {});
      });
    } catch (e) {
      await client!.request('endTerminal', { taskId }).catch(() => {});
      throw e;
    }
    return true;
  });
  // Open a shell in a project's repo directory in the same emulator (the nav
  // rail project menu → Open in terminal). No container is involved, so there is
  // nothing to thaw and nothing to release: which directory it is comes from the
  // orchestrator the way open-project-folder above gets it, and the spawn is
  // ours.
  ipcMain.handle('open-project-terminal', async (_e, projectId: string) => {
    const dir = (await client!.request('projectRepoDir', { projectId })) as string;
    const config = (await client!.request('getConfig', {})) as { settings: { terminalCommand?: string } };
    const template = (config.settings.terminalCommand || '').trim() || defaultTerminalCommand();
    await launchTerminal(template, projectShellArgv(dir), () => {});
    return true;
  });
  // The emulator default this platform falls back to, for the Configuration
  // field's placeholder — the renderer has no business knowing the platform.
  ipcMain.handle('default-terminal-command', () => defaultTerminalCommand());
  // Open a file from a code surface in the human's own editor. Which tree the
  // file is in is the orchestrator's to say (sourceFilePath, which confines the
  // renderer's path to that tree), the spawn is ours — the same split as
  // open-terminal above. With no editor configured the platform's own handler
  // for that file type gets it, the way open-config-folder hands a directory to
  // the file manager.
  ipcMain.handle(
    'open-in-editor',
    async (_e, source: unknown, filePath: string, line?: number | null) => {
      const abs = (await client!.request('sourceFilePath', { source, filePath })) as string;
      const config = (await client!.request('getConfig', {})) as { settings: { editorCommand?: string } };
      const template = (config.settings.editorCommand || '').trim();
      if (!template) {
        const err = await shell.openPath(abs);
        if (err) throw new Error(err);
        return true;
      }
      await launchEditor(template, abs, line);
      return true;
    },
  );
  // Spoken narration (narrate.ts): the host half — is Piper installed, install
  // it, and synthesize one line. The renderer decides what is said and plays it,
  // since the audio output is a window's, not ours.
  // Which voice is asked about (and installed, and removed) is the renderer's —
  // it holds the setting; the list of voices there are to pick from is ours.
  ipcMain.handle('narration-status', (_e, voiceId?: string) => narrationStatus(voiceId));
  ipcMain.handle('narration-install', (_e, voiceId?: string) =>
    installNarration(voiceId, broadcastNarrationStatus),
  );
  ipcMain.handle('narration-remove', (_e, voiceId: string) => removeNarrationVoice(voiceId));
  ipcMain.handle('narrate', (_e, text: string, opts?: { voice?: string; speed?: number }) =>
    speak(text, opts),
  );
  // Pick a picture for a project's icon (Project settings -> Icon -> "Choose
  // image..."). This is a native dialog rather than the renderer's own
  // <input type="file"> because only a native one can be told where to open: it
  // starts in the project's repository directory, which is where a project's own
  // logo is kept when it has one, instead of wherever the OS last left a file
  // dialog. The directory is the orchestrator's answer (projectRepoDir), the same
  // one open-project-folder above hands to the file manager.
  //
  // The bytes come back with the file, since the renderer has no way to read a
  // path off the human's disk and it downscales the picture itself before the
  // store ever sees it (project-icon.tsx). `type` is the MIME the extension
  // names, which is what that downscale reads to decide whether the result stays
  // a PNG.
  ipcMain.handle('pick-project-image', async (e, projectId: string) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const dir = (await client!.request('projectRepoDir', { projectId })) as string;
    const options: Electron.OpenDialogOptions = {
      defaultPath: dir,
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: PICKABLE_IMAGE_EXTENSIONS }],
    };
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (win) resetInputFocus(win);
    const file = result.canceled ? null : (result.filePaths[0] ?? null);
    if (!file) return null;
    const name = path.basename(file);
    const ext = path.extname(name).toLowerCase();
    return { name, type: ATTACHMENT_MIME[ext] ?? '', bytes: fs.readFileSync(file) };
  });
  ipcMain.handle('pick-directory', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const result = win
      ? await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    // This is an OS-level dialog, so hand the web view a fresh input focus on
    // the way out.
    if (win) resetInputFocus(win);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((err) => {
  // Everything above runs inside one async callback, and createWindow() is its
  // last statement, so anything that throws on the way there leaves the app
  // running with no window and nothing said: processes appear, the orchestrator
  // server starts, and the human sees nothing at all. (That is exactly how a
  // packaged macOS build failed when the dock icon was missing from the asar.)
  // Say what happened in a native dialog, since there is no window left to
  // render it in and a packaged launch has no terminal to print to, then quit
  // rather than linger as an invisible process the human has to hunt down.
  console.error('[main] startup failed:', err);
  try {
    dialog.showErrorBox('Greenhouse failed to start', String((err as Error)?.stack || err));
  } finally {
    // In a `finally` so a dialog that cannot be shown still leaves the app in a
    // state the human can act on, rather than back where this started.
    app.quit();
  }
});

app.on('window-all-closed', () => {
  client?.stop();
  if (process.platform !== 'darwin') app.quit();
});

// Exit only once the orchestrator server has finished its shutdown (pausing the
// containers of running turns so the next server resumes them, and removing
// Live Revision containers). Exiting first left that shutdown running in an
// orphan while the next launch's server started on the same database: in dev,
// where every orchestrator edit restarts the app, the new server could reconcile
// a turn before the old one had paused its container. Bounded, so a server that
// hangs on the way down cannot hold the quit, and the single-instance lock with
// it, for longer than the next dev launch waits for that lock.
let serverStopped = false;
app.on('will-quit', (e) => {
  if (serverStopped || !client?.running) return;
  e.preventDefault();
  const exit = (): void => {
    if (serverStopped) return;
    serverStopped = true;
    app.exit(0);
  };
  client.once('server-exit', exit);
  setTimeout(exit, SERVER_STOP_WAIT_MS);
  client.stop();
});
