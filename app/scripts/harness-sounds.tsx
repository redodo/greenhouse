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
// `?demo=1` adds those trigger buttons: the three moments that make a sound in
// the app, each firing the same playActionSound() the real call sites do. They
// are NOT part of the app — they stand in for filing a request, posting a
// comment and an agent submitting for review, which is the only way to hear the
// feature without three containers and a review. Left out of the plain page so
// the screenshot shows the settings section and nothing invented.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigWindow } from '../src/renderer/src/ConfigSettings';
import { playActionSound, installSounds, SOUND_ACTIONS } from '../src/renderer/src/sounds';
import { makeConfig, makeSettings } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { AppSettings, Config } from '../src/renderer/src/env';

// Where the section starts from: everything on, each action at its default sound
// (bubble / jingle / ping) — what a fresh install has.
let settings: AppSettings = makeSettings({
  soundNewRequest: 'bubble',
  soundNewRequestEnabled: true,
  soundReadyForReview: 'jingle',
  soundReadyForReviewEnabled: true,
  soundNewComment: 'ping',
  soundNewCommentEnabled: true,
});

const listeners = new Set<(evt: { name: string; data: unknown }) => void>();
const config = (): Config => makeConfig({ settings, defaultModel: 'claude-opus-5' });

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

const demo = new URLSearchParams(window.location.search).get('demo') === '1';

createRoot(document.getElementById('root')!).render(
  <div className="harness-row">
    <ConfigWindow />
    {demo && <Triggers />}
  </div>,
);

// ConfigWindow opens on Claude login (the section a real install needs first),
// so click through to the one this harness is about. Polled rather than done in
// one frame: createRoot().render commits asynchronously, so the nav isn't in the
// DOM yet on the first tick after it returns.
const openSounds = (): void => {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('.config-nav-btn')].find(
    (b) => b.textContent === 'Sounds',
  );
  if (tab) tab.click();
  else requestAnimationFrame(openSounds);
};
requestAnimationFrame(openSounds);
