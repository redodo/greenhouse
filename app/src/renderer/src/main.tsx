import React, { Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import ErrorBoundary from './ErrorBoundary';
import RendererCrashBanner from './RendererCrashBanner';
import TitleBar from './TitleBar';
import { installOverlayScrollbars } from './overlay-scrollbars';
import { installShiftWheelScroll } from './shift-wheel-scroll';
import { installZoomWheel } from './zoom-wheel';
import { installSelectAllGuard } from './select-all-guard';
import { installLinkStatus } from './link-status';
import { installSounds } from './sounds';
import { installTwoTone } from './two-tone';
import { THEME_KEYS } from './themes';
import { resolveMainFont, resolveMonoFont } from './fonts';
import type { Config, LiveRevisionSource } from './env';
import './styles.css';

// One route per window (see the hash routing below), each its own lazy chunk:
// a window only parses the code it is going to show. Statically importing all
// of them made every window — the compose form, the config popout — pay for the
// whole app on load, and the main window pay for the review view (which pulls
// highlight.js's full grammar set, alone two thirds of the bundle) before it
// could paint its inbox.
const App = React.lazy(() => import('./App'));
const RequestWindow = React.lazy(() => import('./RequestWindow'));
const ConfigWindow = React.lazy(() => import('./ConfigSettings').then((m) => ({ default: m.ConfigWindow })));
const PrWindow = React.lazy(() => import('./PrWindow'));
const LiveRevisionWindow = React.lazy(() => import('./LiveRevisionWindow'));

// Every scrollable box gets a thumb that shows on hover and takes no width.
installOverlayScrollbars();
// Shift+wheel scrolls horizontally; every other wheel scroll is Chromium's own
// smooth scrolling.
installShiftWheelScroll();
// Ctrl+scroll zooms the window, matching Ctrl+=/Ctrl+-.
installZoomWheel();
// Ctrl/⌘-A "select all" only makes sense inside text fields.
installSelectAllGuard();
// A hovered web link shows its URL at the foot of the window, as in a browser.
installLinkStatus();
// Caches the per-action sound settings for this window (Configuration → Sounds),
// so playing one at the moment of the action is a synchronous call.
installSounds();
// A two-toned palette picked in the title bar replaces the theme's layout
// colours in every window, and follows the theme and mode written below.
installTwoTone();

// Theme applies to the whole window chrome, so bootstrap it here — this runs
// in every window (main app + task/config/new-request popouts), unlike the
// App-only cosmetic settings. `data-theme` drives the [data-theme='…'] hue
// overrides in styles.css; :root's purple default covers the pre-load flash.
const applyTheme = (c: Config): void => {
  const t = c.settings.theme;
  document.documentElement.dataset.theme = THEME_KEYS.includes(t) ? t : 'blue';
};
// Light/dark is a separate attribute from theme so either can vary
// independently — `data-theme` still supplies the hue, `data-mode` flips the
// lightness curve (see the [data-mode='light'] block in styles.css).
const applyMode = (c: Config): void => {
  document.documentElement.dataset.mode = c.settings.mode === 'dark' ? 'dark' : 'light';
};
// Same reasoning as theme/mode above: every window has its own `document`, so
// the font vars must be (re)applied per-window rather than relying on App.tsx,
// whose effect only ever runs in the main window — popouts (task, new-request,
// config) were otherwise stuck on the bundled default fonts regardless of what
// the user picked in Configuration.
const applyMonoFont = (c: Config): void => {
  document.documentElement.style.setProperty('--font-mono', resolveMonoFont(c.settings.monoFont));
  document.documentElement.style.setProperty('--mono-ligatures', c.settings.monoLigatures === false ? 'none' : 'normal');
};
const applyMainFont = (c: Config): void => {
  document.documentElement.style.setProperty('--font-sans', resolveMainFont(c.settings.mainFont));
};
window.api.getConfig().then((c) => {
  applyTheme(c);
  applyMode(c);
  applyMonoFont(c);
  applyMainFont(c);
});
window.api.onEvent(({ name, data }) => {
  if (name === 'config:updated') {
    applyTheme(data as Config);
    applyMode(data as Config);
    applyMonoFont(data as Config);
    applyMainFont(data as Config);
  }
});

// Window routing by URL hash: #config = configuration popout, #task=<id> = task
// popout (a DRAFT task there is the compose window: a new request is a draft
// opened in its own window, see openDraftWindow in drafts.ts),
// #pr=<projectId>:<number> = GitHub-PR popout, #live?source=…&label=… = a Live
// Revision building and running in its own window, #project=<id> = the main app
// scoped to one project (no nav rail), otherwise the main app (rail + sidebar +
// detail).
const hash = window.location.hash.replace(/^#/, '');
const taskMatch = hash.match(/^task=([\w-]+)$/);
const prMatch = hash.match(/^pr=([\w-]+):(\d+)$/);
const liveMatch = hash.match(/^live(?:\?(.*))?$/);
const projectMatch = hash.match(/^project=([\w-]+)$/);
const liveParams = new URLSearchParams(liveMatch?.[1] ?? '');
// The live-revision source rides through as JSON rather than as one param per
// field, so the three kinds it can be (env.d.ts's LiveRevisionSource) stay taken
// apart in the one place that knows them, the orchestrator. Parsed here rather
// than in the component so a hand-edited URL can't throw where nothing would
// catch it; the window says so instead.
const liveSource = ((): LiveRevisionSource | null => {
  try {
    return JSON.parse(liveParams.get('source') || 'null');
  } catch {
    return null;
  }
})();
// Whether this window is the main app, which is what the chain below falls
// through to once every popout's hash has been ruled out. It is the one route
// that has anywhere to go back to, so it is the one whose title bar gets the
// back/forward buttons (nav-history.ts).
const appWindow = hash !== 'config' && !taskMatch && !prMatch && !liveMatch;
const root = hash === 'config' ? (
  <ConfigWindow />
) : taskMatch ? (
  <RequestWindow taskId={taskMatch[1]} />
) : prMatch ? (
  <PrWindow projectId={prMatch[1]} number={Number(prMatch[2])} />
) : liveMatch ? (
  <LiveRevisionWindow source={liveSource} label={liveParams.get('label') || 'this revision'} />
) : projectMatch ? (
  <App projectId={projectMatch[1]} />
) : (
  <App />
);

// The outermost boundary, one per window: the panes have their own (see
// ErrorBoundary.tsx), so what reaches this one is a throw in the window's own
// shell — the sidebar, a popout's frame, the compose form. Without it React
// would unmount the root and leave the window blank. It sits *outside* the
// Suspense boundary so a route chunk that fails to load lands in the same card
// as any other shell failure, with the same reload out of it.
//
// The fallback is deliberately empty rather than a spinner: the route chunk is a
// local file read away, and a spinner that flashes for one frame reads as jank.
//
// RendererCrashBanner sits beside the route, not inside it: it belongs to every
// window (a popout is as able to lose its renderer as the main one is) and it
// floats over the layout rather than joining it, so no route has to leave room
// for a card that is almost never there. It sits *inside* the boundary so that a
// throw of its own lands in the card that failure has, rather than in a blank
// window — the very thing both of them exist to prevent.
//
// TitleBar sits beside the route for the same reason as the crash banner: the
// window's own title bar strip belongs to every window rather than to any route
// (design/window-chrome.md), and every route sizes itself to what is left of the
// window under it (--app-h in styles.css). It is inside the boundary so that a
// throw of its own lands in the crash card instead of leaving a window with no
// way to be dragged or closed by anything but the OS's own gestures.
//
// A popout route (Configuration, a request, a pull request, a Live Revision) is
// placed in the same .layout and .workspace boxes App renders for the sidebar
// and the detail pane, so every window has the same 4px band in the title bar's
// colour around one panel with the same rounded corners. App renders its own.
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <TitleBar nav={appWindow} />
      <RendererCrashBanner />
      {appWindow ? (
        <Suspense fallback={null}>{root}</Suspense>
      ) : (
        <div className="layout">
          <div className="workspace">
            <Suspense fallback={null}>{root}</Suspense>
          </div>
        </div>
      )}
    </ErrorBoundary>
  </React.StrictMode>,
);
