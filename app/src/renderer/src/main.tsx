import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import App from './App';
import TaskWindow from './TaskWindow';
import NewRequestWindow from './NewRequestWindow';
import { ConfigWindow } from './ConfigSettings';
import { installTouchpadScroll } from './touchpad-scroll';
import { installZoomWheel } from './zoom-wheel';
import { installSelectAllGuard } from './select-all-guard';
import './styles.css';

// Touchpad scrolls 1:1; the mouse wheel keeps Chromium's smooth animation.
installTouchpadScroll();
// Ctrl+scroll zooms the window, matching Ctrl+=/Ctrl+-.
installZoomWheel();
// Ctrl/⌘-A "select all" only makes sense inside text fields.
installSelectAllGuard();

// Window routing by URL hash: #new(?project=<id>) = compose window,
// #config = configuration popout, #task=<id> = task popout, otherwise the
// main app (sidebar + detail).
const hash = window.location.hash.replace(/^#/, '');
const taskMatch = hash.match(/^task=([\w-]+)$/);
const newMatch = hash.match(/^new(?:\?project=([\w-]+))?$/);
const root = newMatch ? (
  <NewRequestWindow projectId={newMatch[1] ?? ''} />
) : hash === 'config' ? (
  <ConfigWindow />
) : taskMatch ? (
  <TaskWindow taskId={taskMatch[1]} />
) : (
  <App />
);

createRoot(document.getElementById('root')!).render(<React.StrictMode>{root}</React.StrictMode>);
