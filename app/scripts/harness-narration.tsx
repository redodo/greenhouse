// React entry for the narration harness (harness-narration.html /
// screenshot-narration.sh / serve-narration-demo.sh). Mounts the REAL
// Configuration popout (ConfigSettings.tsx's ConfigWindow) on a stubbed IPC
// layer, opened on the Sounds section where the narration row lives.
//
// Only the IPC layer is stubbed, and only as far as it has to be:
//
//   - `narrate` is answered by the demo server (scripts/serve-narration-demo.sh),
//     which imports the app's own app/src/main/narrate.ts and runs real Piper
//     against a real voice — whichever of them the picker is set to, at whatever
//     speed. So what you hear here is what the app says. Under file:// there is no
//     server, so it answers nothing and the page is silent — which is all a still
//     needs.
//   - `narrationStatus`/`installNarration`/`removeNarrationVoice` are that server
//     too, so the picker lists the voices really on that machine, and choosing one
//     it hasn't got really downloads it.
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

// The voices the app offers, as narrate.ts's curated list publishes them —
// restated here because a page has no way to ask a main-process module, and under
// file:// there's no demo server to ask either. The *server* answers with the
// real thing (and with which of them are on this machine), so this list only ever
// stands in for the stills; keep it in step with VOICES there.
const VOICES: NarrationStatus['voices'] = [
  { id: 'en_GB-alba-medium', label: 'Alba (en_GB)', bytes: 63_206_182, installed: true },
  { id: 'en_GB-alan-medium', label: 'Alan (en_GB)', bytes: 63_206_182, installed: false },
  { id: 'en_GB-jenny_dioco-medium', label: 'Jenny (en_GB)', bytes: 63_206_189, installed: false },
  {
    id: 'en_GB-northern_english_male-medium',
    label: 'Northern English male (en_GB)',
    bytes: 63_206_141,
    installed: false,
  },
  { id: 'en_GB-cori-high', label: 'Cori (en_GB, high)', bytes: 114_224_315, installed: false },
  { id: 'en_US-amy-medium', label: 'Amy (en_US)', bytes: 63_206_176, installed: true },
  { id: 'en_US-ryan-medium', label: 'Ryan (en_US)', bytes: 63_206_177, installed: false },
  { id: 'en_US-lessac-medium', label: 'Lessac (en_US)', bytes: 63_206_179, installed: false },
  { id: 'en_US-hfc_female-medium', label: 'HFC female (en_US)', bytes: 63_206_327, installed: false },
];

// The chosen voice as installed — what a still of the row's normal state shows.
const READY: NarrationStatus = {
  state: 'ready',
  voiceId: VOICES[0].id,
  voice: VOICES[0].label,
  voices: VOICES,
  downloadMb: 90,
  received: 89_666_644,
  total: 89_666_644,
};

// The states a machine with the voice already downloaded can't show, for the
// stills that have to show them anyway. The download ones are pitched at a
// *second* voice, since that's what the picker makes the common case: the runtime
// is already there, so it's 63 MB rather than 90.
const SECOND: NarrationStatus = {
  ...READY,
  voiceId: VOICES[5].id,
  voice: VOICES[5].label,
  // Not on disk — it's the one being fetched — so the picker mustn't tick it.
  voices: VOICES.map((v) => (v.id === VOICES[5].id ? { ...v, installed: false } : v)),
  downloadMb: 63,
  total: 63_206_176,
};
const FIXTURES: Record<string, NarrationStatus> = {
  ready: READY,
  // The state of a machine that has never switched this on: nothing on disk, so
  // no voice is ticked and none is offered for deletion either.
  missing: {
    ...READY,
    state: 'missing',
    voices: VOICES.map((v) => ({ ...v, installed: false })),
    received: 0,
  },
  installing: { ...SECOND, state: 'installing', received: 24_800_000 },
  error: { ...SECOND, state: 'error', received: 0, error: 'getaddrinfo ENOTFOUND huggingface.co' },
};

const fixture = params.get('fixture') ?? '';
let status: NarrationStatus = FIXTURES[fixture] ?? READY;

// Ask the demo server (which runs the app's own narrate.ts) about a voice. Under
// file:// there is nothing to ask, so the fixture stands.
const hostStatus = async (voiceId: string | undefined, path = 'status'): Promise<NarrationStatus> => {
  try {
    const res = await fetch(`/${path}?voice=${encodeURIComponent(voiceId ?? '')}`);
    if (res.ok) return (await res.json()) as NarrationStatus;
  } catch {
    /* file://, or no server — the fixture below is the answer */
  }
  const v = VOICES.find((x) => x.id === voiceId);
  return { ...status, voiceId: v?.id ?? status.voiceId, voice: v?.label ?? status.voice };
};

// Narration on, and the submission sound at its default, since the point of the
// demo is hearing the two in the order the app plays them. 'missing' is the one
// state that goes with the box *unchecked* — it's what you see before switching
// it on, which is what asks for the download.
let settings: AppSettings = makeSettings({
  narrationEnabled: fixture !== 'missing',
  narrationVoice: status.voiceId,
  narrationSpeed: 1,
  narrationVolume: 0.8,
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
  narrationStatus: async (voiceId?: string) => {
    status = await hostStatus(voiceId);
    return status;
  },
  // A real download, on the server side, of a voice this machine hasn't got. It
  // answers when it's done, so meanwhile this polls it the way the app's own main
  // process pushes progress — same `narration:status` event, same row.
  installNarration: async (voiceId?: string) => {
    const poll = setInterval(async () => {
      const s = await hostStatus(voiceId);
      for (const l of listeners) l({ name: 'narration:status', data: s });
    }, 250);
    try {
      status = await hostStatus(voiceId, 'install');
    } finally {
      clearInterval(poll);
    }
    return status;
  },
  removeNarrationVoice: async (voiceId: string) => hostStatus(voiceId, 'remove'),
  // The one call that has to leave the page: real Piper, on the other side of the
  // demo server, in the voice and at the speed the row is set to. A 503 (that
  // voice isn't there) is the same "can't say it" null the app's own main process
  // answers with.
  narrate: async (text: string, opts?: { voice?: string; speed?: number }) => {
    const q = new URLSearchParams({
      text,
      voice: opts?.voice ?? '',
      speed: String(opts?.speed ?? ''),
    });
    const res = await fetch(`/narrate?${q}`);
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
    (b) => b.textContent === 'Sounds and narrator',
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
