// React entry for the narration harness (harness-narration.html /
// screenshot-narration.sh / serve-narration-demo.sh). Mounts the REAL
// Configuration popout (ConfigSettings.tsx's ConfigWindow) on a stubbed IPC
// layer, opened on the Sounds section where the narration row lives.
//
// Only the IPC layer is stubbed, and only as far as it has to be:
//
//   - `narrate` is answered by the demo server (scripts/serve-narration-demo.sh),
//     which imports the app's own app/src/main/narrate.ts and runs the real
//     Piper against the real Alba voice. So what you hear here is what the app
//     says. Under file:// there is no server, so it answers nothing and the page
//     is silent — which is all a still needs.
//   - `narrationStatus`/`installNarration` report what that server found, so the
//     row shows the state a machine with the voice installed is in.
//   - `saveSettings` keeps the patch and re-broadcasts `config:updated` exactly
//     as the orchestrator does, so switching narration off really does silence
//     the buttons below.
//
// `?fixture=…` overrides the status, for the stills of the states you can't
// reach on a machine that has the voice (missing / mid-download / a failure).
// `?demo=1` adds the trigger buttons: the three moments an agent hands a turn
// back, each calling the same narrate() the app's own call sites do.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigWindow } from '../src/renderer/src/ConfigSettings';
import {
  applyNarrationSettings,
  narrate,
  narrationLine,
  type NarrationKind,
} from '../src/renderer/src/narration';
import { playActionSound } from '../src/renderer/src/sounds';
import { makeConfig, makeSettings } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { AppSettings, Config, NarrationStatus } from '../src/renderer/src/env';

const params = new URLSearchParams(window.location.search);
const demo = params.get('demo') === '1';

// The voice as installed — what the demo server reports back, and what a still
// of the row's normal state shows.
const READY: NarrationStatus = {
  state: 'ready',
  voice: 'Alba (en_GB, medium)',
  downloadMb: 90,
  received: 89_666_644,
  total: 89_666_644,
};

// The states a machine with the voice already downloaded can't show, for the
// stills that have to show them anyway.
const FIXTURES: Record<string, NarrationStatus> = {
  ready: READY,
  missing: { ...READY, state: 'missing', received: 0 },
  installing: { ...READY, state: 'installing', received: 37_400_000 },
  error: { ...READY, state: 'error', received: 0, error: 'getaddrinfo ENOTFOUND huggingface.co' },
};

const fixture = params.get('fixture') ?? '';
let status: NarrationStatus = FIXTURES[fixture] ?? READY;

// Narration on, and the submission sound at its default, since the point of the
// demo is hearing the two in the order the app plays them. 'missing' is the one
// state that goes with the box *unchecked* — it's what you see before switching
// it on, which is what asks for the download.
let settings: AppSettings = makeSettings({
  narrationEnabled: fixture !== 'missing',
  soundReadyForReview: 'jingle',
  soundReadyForReviewEnabled: true,
  soundNewRequest: 'bubble',
  soundNewRequestEnabled: true,
  soundNewComment: 'ping',
  soundNewCommentEnabled: true,
});

const listeners = new Set<(evt: { name: string; data: unknown }) => void>();
const config = (): Config => makeConfig({ settings, defaultModel: 'claude-opus-5' });

installStubApi({
  getConfig: async () => config(),
  saveSettings: async (patch) => {
    settings = { ...settings, ...patch };
    applyNarrationSettings(settings); // as App.tsx does on config:updated
    const c = config();
    for (const l of listeners) l({ name: 'config:updated', data: c });
    return c;
  },
  narrationStatus: async () => status,
  installNarration: async () => {
    // Nothing to install: the server did it at startup (or the fixture says it
    // failed, in which case retrying says so again).
    status = FIXTURES[fixture] ?? READY;
    return status;
  },
  // The one call that leaves the page: real Piper, on the other side of the demo
  // server. A 503 (no voice there) is the same "can't say it" null the app's own
  // main process answers with.
  narrate: async (text: string) => {
    const res = await fetch(`/narrate?text=${encodeURIComponent(text)}`);
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  },
  listAccounts: async () => [],
  listDirs: async () => [],
  defaultTerminalCommand: async () => 'x-terminal-emulator -e',
  onEvent: (cb) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
});

applyNarrationSettings(settings);

// The three moments, with a request title to name — the same shape App.tsx
// passes narrate(): the moment, the request's title, and how long the sound that
// precedes it will take.
const MOMENTS: { kind: NarrationKind; label: string; title: string; soundMs: number }[] = [
  {
    kind: 'readyForReview',
    label: 'An agent submitted for review',
    title: 'Narrator support',
    soundMs: 410, // what the 'jingle' reports
  },
  { kind: 'question', label: 'An agent asked a question', title: 'Sound the three moments', soundMs: 0 },
  { kind: 'failed', label: 'A request failed', title: 'Mark individual hunks as viewed', soundMs: 0 },
];

function Triggers(): React.ReactElement {
  const [said, setSaid] = React.useState<string | null>(null);
  return (
    <div className="harness-triggers">
      <h3>Stand in for the real thing</h3>
      <p>
        Not part of the app — these call the same <code>narrate()</code> the app&apos;s own event
        handler does, with a real request title. The first one plays its sound first, exactly as a
        submission does.
      </p>
      {MOMENTS.map((m) => (
        <button
          key={m.kind}
          type="button"
          onClick={() => {
            // The sound is the app's, played by the same call App.tsx makes; the
            // voice follows the milliseconds it reports.
            const ms = m.soundMs ? playActionSound('readyForReview') : 0;
            narrate(m.kind, m.title, ms);
            setSaid(narrationLine(m.kind, m.title));
          }}
        >
          {m.label}
        </button>
      ))}
      <span className="harness-said">{said ? `“${said}”` : ''}</span>
    </div>
  );
}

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
// The narration row is the last thing in a section taller than the popout, so
// read down to it too — it's the row this harness is about.
const openSounds = (): void => {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('.config-nav-btn')].find(
    (b) => b.textContent === 'Sounds',
  );
  if (!tab) {
    requestAnimationFrame(openSounds);
    return;
  }
  tab.click();
  requestAnimationFrame(() => {
    const pane = document.querySelector('.config-content');
    if (pane) pane.scrollTop = pane.scrollHeight;
  });
};
requestAnimationFrame(openSounds);
