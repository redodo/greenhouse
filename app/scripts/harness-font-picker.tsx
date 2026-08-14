// React entry for the font-picker harness (harness-font-picker.html /
// screenshot-font-picker.sh). Mounts the REAL Configuration popout
// (ConfigSettings.tsx's ConfigWindow) on a stubbed IPC layer, opened on the
// "Fonts and theme" section.
//
// Only the IPC layer is stubbed, and only as far as this section reaches:
// `saveSettings` keeps the patch and re-broadcasts `config:updated` exactly as
// the orchestrator does. The fonts themselves stay real: the picker calls
// Chromium's own `queryLocalFonts()`, so what the dropdown lists is whatever is
// really installed on the machine running the capture, each row set in the face
// it names.
//
// The specimen column beside it is harness furniture: `--font-sans` and
// `--font-mono` are applied to the page the way main.tsx applies them per
// window, so the panel shows the setting landing on real interface text and a
// real code block rather than only on the field itself.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigWindow } from '../src/renderer/src/ConfigSettings';
import { resolveMainFont, resolveMonoFont } from '../src/renderer/src/fonts';
import { makeConfig, makeSettings } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { AppSettings, Config } from '../src/renderer/src/env';

let settings: AppSettings = makeSettings({
  mainFont: '',
  monoFont: '',
  monoLigatures: true,
  // The capture is read in the review's dark surface, and this is the setting
  // the section's own Mode control reads. Set it here too, so the buttons agree
  // with the page rather than showing Light over a dark one.
  mode: 'dark',
});

const listeners = new Set<(evt: { name: string; data: unknown }) => void>();
const config = (): Config => makeConfig({ settings, defaultModel: 'claude-opus-5' });

// main.tsx's applyMonoFont/applyMainFont/applyMode, which every window runs for
// itself.
const applyFonts = (c: Config): void => {
  const root = document.documentElement;
  root.style.setProperty('--font-sans', resolveMainFont(c.settings.mainFont));
  root.style.setProperty('--font-mono', resolveMonoFont(c.settings.monoFont));
  root.style.setProperty('--mono-ligatures', c.settings.monoLigatures === false ? 'none' : 'normal');
  root.dataset.mode = c.settings.mode === 'dark' ? 'dark' : 'light';
};

installStubApi({
  getConfig: async () => config(),
  saveSettings: async (patch) => {
    settings = { ...settings, ...patch };
    const c = config();
    for (const l of listeners) l({ name: 'config:updated', data: c });
    return c;
  },
  listAccounts: async () => [],
  listDirs: async () => [],
  defaultTerminalCommand: async () => 'x-terminal-emulator -e',
  onEvent: (cb) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
});

listeners.add(({ name, data }) => {
  if (name === 'config:updated') applyFonts(data as Config);
});
applyFonts(config());

const SNIPPET = `export function resolveMonoFont(stack?: string): string {
  // 0 => O, 1 != l, i vs I: a specimen worth reading
  return stack?.trim() ? stack : DEFAULT_MONO;
}`;

function Specimen(): React.ReactElement {
  return (
    <div className="harness-specimen">
      <h3>Where it lands</h3>
      <p>
        Interface text takes the main font. Code, diffs, paths and the agent&apos;s output take the
        monospace one.
      </p>
      <pre>{SNIPPET}</pre>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <div className="harness-row">
    <ConfigWindow />
    <Specimen />
  </div>,
);

// ConfigWindow opens on Claude login (the section a real install needs first),
// so click through to the one this harness is about. Polled rather than done in
// one frame: createRoot().render commits asynchronously, so the nav isn't in the
// DOM yet on the first tick after it returns.
const openFonts = (): void => {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('.config-nav-btn')].find(
    (b) => b.textContent === 'Fonts and theme',
  );
  if (!tab) {
    requestAnimationFrame(openFonts);
    return;
  }
  tab.click();
};
requestAnimationFrame(openFonts);
