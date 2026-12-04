// React entry for the Sounds harness (harness-sounds.html /
// screenshot-sounds.sh / serve-sounds-demo.sh). Mounts the REAL Configuration
// popout (ConfigSettings.tsx's ConfigWindow) on a stubbed IPC layer, opened on
// its new Sounds section.
//
// The stub is *live*, the same way harness-abandon.tsx's is: saveSettings keeps
// the patch and broadcasts `config:updated` exactly as the orchestrator does, so
// installSounds() — the very call main.tsx makes in every window — re-reads it
// and the trigger buttons below immediately honor what was just toggled.
//
// `?demo=1` adds two things that are NOT part of the app: the trigger buttons —
// the four moments that make a sound, each firing the same playActionSound()
// the real call sites do, which is the only way to hear the feature without
// three containers and a review — and a board of every sound in the palette,
// each firing playSound() so the whole set can be auditioned in one pass
// without picking each one in the settings first. Left out of the plain page so
// the screenshot shows the settings section and nothing invented.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigWindow } from '../src/renderer/src/ConfigSettings';
import {
  playActionSound,
  playSound,
  installSounds,
  SOUND_ACTIONS,
  SOUND_GROUPS,
  type SoundId,
} from '../src/renderer/src/sounds';
import { makeConfig, makeSettings } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { AppSettings, Config } from '../src/renderer/src/env';

// Where the section starts from: everything on, each action at its default sound
// (bubble / jingle / ping / shutter) — what a fresh install has.
let settings: AppSettings = makeSettings({
  soundNewRequest: 'bubble',
  soundNewRequestEnabled: true,
  soundReadyForReview: 'jingle',
  soundReadyForReviewEnabled: true,
  soundNewComment: 'ping',
  soundNewCommentEnabled: true,
  soundWidgetScreenshot: 'shutter',
  soundWidgetScreenshotEnabled: true,
});

const listeners = new Set<(evt: { name: string; data: unknown }) => void>();
const config = (): Config => makeConfig({ settings });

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

// Per-window install, as in main.tsx: it's what caches the settings the trigger
// buttons play by.
installSounds();

function Triggers(): React.ReactElement {
  return (
    <div className="harness-triggers">
      <h3>Stand in for the real thing</h3>
      <p>
        Not part of the app — these fire the same <code>playActionSound()</code> the app&apos;s own
        call sites do, so whatever you set on the left is what you hear.
      </p>
      {SOUND_ACTIONS.map((a) => (
        <button key={a.key} type="button" onClick={() => playActionSound(a.key)}>
          {a.label}
        </button>
      ))}
    </div>
  );
}

// The palette itself, family by family: 26 buttons that each play one sound.
// The last one pressed stays marked so you can tell where you got to.
function Board(): React.ReactElement {
  const [last, setLast] = React.useState<SoundId | null>(null);
  return (
    <div className="harness-board">
      <h3>Every sound</h3>
      <p>
        The whole palette, straight from <code>SOUND_GROUPS</code> — the same families the picker
        on the left offers. Press one to hear it.
      </p>
      {SOUND_GROUPS.map((g) => (
        <div className="harness-family" key={g.label}>
          <h4>{g.label}</h4>
          <div className="harness-chips">
            {g.options.map((o) => (
              <button
                key={o.key}
                type="button"
                className={o.key === last ? 'is-last' : undefined}
                onClick={() => {
                  playSound(o.key);
                  setLast(o.key);
                }}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const demo = new URLSearchParams(window.location.search).get('demo') === '1';

createRoot(document.getElementById('root')!).render(
  <div className="harness-row">
    <ConfigWindow />
    {demo && <Triggers />}
    {demo && <Board />}
  </div>,
);

// ConfigWindow opens on Claude login (the section a real install needs first),
// so click through to the one this harness is about. Polled rather than done in
// one frame: createRoot().render commits asynchronously, so the nav isn't in the
// DOM yet on the first tick after it returns.
const openSounds = (): void => {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('.config-nav-btn')].find(
    (b) => b.textContent === 'Sounds and narrator',
  );
  if (tab) tab.click();
  else requestAnimationFrame(openSounds);
};
requestAnimationFrame(openSounds);
