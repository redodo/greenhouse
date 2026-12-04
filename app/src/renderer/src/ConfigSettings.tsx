import React, { useEffect, useState } from 'react';
import type { Config, NarrationStatus } from './env';
import ClaudeLogin from './ClaudeLogin';
import ClaudeCodeUpdate from './ClaudeCodeUpdate';
import PathAutocomplete from './PathAutocomplete';
import { useClosing } from './exit-anim';
import FontField from './FontField';
import { THEME_OPTIONS, themeSwatch } from './themes';
import {
  DEFAULT_SOUND_PREFS,
  playSound,
  readSoundPrefs,
  SOUND_ACTIONS,
  SOUND_GROUPS,
  SOUND_OPTIONS,
  type SoundId,
  type SoundPrefs,
} from './sounds';
import {
  clampVolume,
  DEFAULT_NARRATION_VOLUME,
  NARRATION_SAMPLE,
  NARRATION_SPEEDS,
  speakNarration,
} from './narration';
import { SpeakerIcon } from './icons';
import Backdrop from './backdrop';

// Before the main process has answered — the pessimistic guess, so the row
// doesn't flash "ready" at a machine that has nothing downloaded. Its voice is
// the one narrate.ts defaults to, so the picker has a selection to show for the
// tick before the real list arrives.
const UNKNOWN_NARRATION: NarrationStatus = {
  state: 'missing',
  voiceId: 'en_GB-alba-medium',
  voice: 'Alba (en_GB)',
  voices: [{ id: 'en_GB-alba-medium', label: 'Alba (en_GB)', bytes: 63_206_182, installed: false }],
  downloadMb: 90,
  received: 0,
  total: 0,
};

const mb = (bytes: number): number => Math.round(bytes / 1e6);

// The one line under the narration picker: what the chosen voice can say right
// now, or what stands between it and saying anything.
function narrationHint(s: NarrationStatus): string {
  switch (s.state) {
    case 'ready':
      return `${s.voice}, synthesized on this machine by Piper.`;
    case 'installing':
      return `Downloading ${s.voice} — ${mb(s.received)} of ${s.downloadMb} MB…`;
    case 'error':
      return `Download failed: ${s.error ?? 'unknown error'}`;
    case 'unsupported':
      return `No prebuilt Piper for this platform (${s.error ?? 'unsupported'}).`;
    default:
      return `${s.voice} — a one-time ${s.downloadMb} MB download, then it runs offline.`;
  }
}

// What an entry in the picker says beyond its name: whether choosing it costs a
// download, and how big — the picker itself is where "which of these do I already
// have" belongs. Both markers are terse because the closed <select> has one
// voice-name's worth of room and no more.
function voiceOptionLabel(v: NarrationStatus['voices'][number]): string {
  return v.installed ? `${v.label} ✓` : `${v.label} · ${mb(v.bytes)} MB`;
}

const MODE_OPTIONS: { key: string; label: string; hint: string }[] = [
  { key: 'dark', label: 'Dark', hint: 'Dark surfaces' },
  { key: 'light', label: 'Light', hint: 'Light surfaces (default)' },
];

const DIFF_LAYOUT_OPTIONS: { key: string; label: string; hint: string }[] = [
  { key: 'unified', label: 'Unified', hint: 'One column — changes shown inline, GitHub "Unified" style' },
  { key: 'split', label: 'Split', hint: 'Two columns — old on the left, new on the right, GitHub "Split" style' },
];

const LOADING_INDICATOR_OPTIONS: { key: string; label: string; hint: string }[] = [
  { key: 'morph', label: 'Morph shape', hint: 'Material 3 loading indicator — an orange shape that morphs and rotates' },
  { key: 'dot', label: 'Breathing dot', hint: 'The classic pulsing orange dot' },
];

// 'login' first, and the default: without a Claude account nothing here can run
// a task at all, so it's both the first thing a new install needs and where the
// no-token banner and the usage popover's "Add one" link land. 'claude' beside
// it: the CLI those accounts run is the next thing about Claude to settle.
const SECTIONS: { key: string; label: string }[] = [
  { key: 'login', label: 'Accounts' },
  { key: 'claude', label: 'Claude Code' },
  { key: 'project', label: 'Project settings' },
  { key: 'agent', label: 'Agent settings' },
  { key: 'review', label: 'Code review' },
  { key: 'containers', label: 'Containers' },
  { key: 'fonts', label: 'Fonts and theme' },
  { key: 'sounds', label: 'Sounds and narrator' },
  { key: 'development', label: 'Development' },
];

// The only sections holding fields that wait for an explicit Save — everything
// else (and Claude login's own buttons) applies as soon as it's touched, so a
// Save button there would only be a second, unrelated primary action.
const SAVE_SECTIONS = new Set(['project', 'agent', 'containers']);

// Shared form content for the Configuration modal/popout: app-level defaults
// that prefill (but never lock in) fields on the new-request form.
function ConfigForm({
  onClose,
  showClose = true,
}: {
  onClose: () => void;
  showClose?: boolean;
}): React.ReactElement {
  const [config, setConfig] = useState<Config | null>(null);
  const [baseDir, setBaseDir] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [maxConcurrent, setMaxConcurrent] = useState('');
  const [agentCpus, setAgentCpus] = useState('');
  const [agentMemoryGib, setAgentMemoryGib] = useState('');
  const [gpuDevices, setGpuDevices] = useState('');
  const [agentDisplay, setAgentDisplay] = useState(false);
  const [agentDesktop, setAgentDesktop] = useState(false);
  const [previewIdleTimeoutSec, setPreviewIdleTimeoutSec] = useState('');
  const [containerIdleTimeoutSec, setContainerIdleTimeoutSec] = useState('');
  const [lspIdleTimeoutSec, setLspIdleTimeoutSec] = useState('');
  const [liveRevisionImageTimeoutSec, setLiveRevisionImageTimeoutSec] = useState('');
  const [desktopSoundLatencyMs, setDesktopSoundLatencyMs] = useState('');
  const [additionalPrompt, setAdditionalPrompt] = useState('');
  const [diffLayout, setDiffLayout] = useState('unified');
  const [loadingIndicator, setLoadingIndicator] = useState('morph');
  const [theme, setTheme] = useState('blue');
  const [mode, setMode] = useState('light');
  const [mainFont, setMainFont] = useState('');
  const [monoFont, setMonoFont] = useState('');
  const [terminalCommand, setTerminalCommand] = useState('');
  const [editorCommand, setEditorCommand] = useState('');
  const [defaultTerminal, setDefaultTerminal] = useState('');
  const [monoLigatures, setMonoLigatures] = useState(true);
  const [animateProjectIcon, setAnimateProjectIcon] = useState(true);
  const [sounds, setSounds] = useState<SoundPrefs>(DEFAULT_SOUND_PREFS);
  const [narration, setNarration] = useState(false);
  const [narrationVoice, setNarrationVoice] = useState('');
  const [narrationSpeed, setNarrationSpeed] = useState(1);
  const [narrationVolume, setNarrationVolume] = useState(DEFAULT_NARRATION_VOLUME);
  // What the host can currently say *in the chosen voice*, straight from the main
  // process — a download's state, not a setting. 'missing' until it answers.
  const [narrationStatus, setNarrationStatus] = useState<NarrationStatus>(UNKNOWN_NARRATION);
  const [devMode, setDevMode] = useState(false);
  const [apiEnabled, setApiEnabled] = useState(false);
  const [heapSnapshotOnOom, setHeapSnapshotOnOom] = useState(false);
  const [claudeAutoUpdate, setClaudeAutoUpdate] = useState(true);
  const [saved, setSaved] = useState(false);
  const [section, setSection] = useState(SECTIONS[0].key);

  // The selection the picker shows, falling back — before the settings have
  // landed, or for a machine that never picked one — to whatever the host
  // resolved an unset voice to.
  const voiceId = narrationVoice || narrationStatus.voiceId;
  // Voices on disk that aren't the chosen one — auditioned and not kept, and the
  // only ones worth offering to delete: deleting the chosen one would just
  // download it again.
  const kept = narrationStatus.voices.filter((v) => v.installed && v.id !== voiceId);

  useEffect(() => {
    const apply = (c: Config) => {
      setConfig(c);
      setBaseDir(c.settings.baseDir);
      setModel(c.settings.model);
      setEffort(c.settings.effort);
      setMaxConcurrent(c.settings.maxConcurrent);
      setAgentCpus(c.settings.agentCpus);
      setAgentMemoryGib(c.settings.agentMemoryGib);
      setGpuDevices(c.settings.gpuDevices);
      setAgentDisplay(c.settings.agentDisplay === true);
      setAgentDesktop(c.settings.agentDesktop === true);
      setPreviewIdleTimeoutSec(c.settings.previewIdleTimeoutSec);
      setContainerIdleTimeoutSec(c.settings.containerIdleTimeoutSec);
      setLspIdleTimeoutSec(c.settings.lspIdleTimeoutSec);
      setLiveRevisionImageTimeoutSec(c.settings.liveRevisionImageTimeoutSec);
      setDesktopSoundLatencyMs(c.settings.desktopSoundLatencyMs);
      setAdditionalPrompt(c.settings.additionalPrompt || '');
      setDiffLayout(c.settings.diffLayout === 'split' ? 'split' : 'unified');
      setLoadingIndicator(c.settings.loadingIndicator === 'dot' ? 'dot' : 'morph');
      setTheme(c.settings.theme || 'blue');
      setMode(c.settings.mode === 'dark' ? 'dark' : 'light');
      setMainFont(c.settings.mainFont || '');
      setMonoFont(c.settings.monoFont || '');
      setTerminalCommand(c.settings.terminalCommand || '');
      setEditorCommand(c.settings.editorCommand || '');
      setMonoLigatures(c.settings.monoLigatures !== false);
      setSounds(readSoundPrefs(c.settings));
      setNarration(c.settings.narrationEnabled === true);
      setNarrationVoice(c.settings.narrationVoice || '');
      setNarrationSpeed(Number(c.settings.narrationSpeed) || 1);
      setNarrationVolume(clampVolume(c.settings.narrationVolume));
      setAnimateProjectIcon(c.settings.animateProjectIcon !== false);
      setDevMode(c.settings.devMode === true);
      setApiEnabled(c.settings.apiEnabled === true);
      setHeapSnapshotOnOom(c.settings.heapSnapshotOnOom === true);
      setClaudeAutoUpdate(c.settings.claudeAutoUpdate !== false);
    };
    window.api.getConfig().then(apply);
    // Only the main process knows the platform, so the placeholder for an unset
    // emulator comes from there (app/src/main/terminal.ts).
    Promise.resolve(window.api.defaultTerminalCommand?.())
      .then((d) => setDefaultTerminal(d || ''))
      .catch(() => {});
    // Keep in sync if saved from another open window (modal + popout at once).
    return window.api.onEvent(({ name, data }) => {
      if (name === 'config:updated') apply(data as Config);
      // Progress of a download this window (or another one) started — for the
      // voice this row is showing, which may not be the one being fetched.
      else if (name === 'narration:status') {
        const s = data as NarrationStatus;
        setNarrationStatus((prev) => (s.voiceId === prev.voiceId ? s : prev));
      }
    });
  }, []);

  // Whether a voice is downloaded is the host's business, not a setting
  // (app/src/main/narrate.ts) — so ask it again whenever the chosen one changes,
  // including when the change came from the other open window. Asking never
  // downloads: that's chooseNarration/chooseNarrationVoice's doing.
  useEffect(() => {
    let live = true;
    Promise.resolve(window.api.narrationStatus?.(narrationVoice || undefined))
      .then((s) => {
        if (!s || !live) return;
        // Don't undo an install this window just started: it knows about that
        // before the host's own status does.
        setNarrationStatus((prev) =>
          prev.state === 'installing' && prev.voiceId === s.voiceId ? prev : s,
        );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [narrationVoice]);

  const save = async () => {
    const c = await window.api.saveSettings({
      baseDir,
      model,
      effort,
      maxConcurrent,
      agentCpus,
      agentMemoryGib,
      gpuDevices,
      agentDisplay,
      agentDesktop,
      previewIdleTimeoutSec,
      containerIdleTimeoutSec,
      lspIdleTimeoutSec,
      liveRevisionImageTimeoutSec,
      desktopSoundLatencyMs,
      additionalPrompt,
    });
    setConfig(c);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  // Cosmetic + apply-immediately: the review view listens for config:updated
  // and re-renders its diff in the chosen layout right away.
  const chooseDiffLayout = async (v: string) => {
    setDiffLayout(v);
    const c = await window.api.saveSettings({ diffLayout: v });
    setConfig(c);
  };

  // Cosmetic + apply-immediately: App.tsx flips the data-loading-indicator
  // attribute on config:updated, swapping the spinner style live.
  const chooseLoadingIndicator = async (v: string) => {
    setLoadingIndicator(v);
    const c = await window.api.saveSettings({ loadingIndicator: v });
    setConfig(c);
  };

  // Applies to the next Terminal launch — nothing to re-render, so it saves on
  // blur/Enter rather than needing this section's (absent) Save button.
  const saveTerminalCommand = async (v: string) => {
    const c = await window.api.saveSettings({ terminalCommand: v });
    setConfig(c);
  };

  // Same for the editor "Open in editor" launches, saved the same way.
  const saveEditorCommand = async (v: string) => {
    const c = await window.api.saveSettings({ editorCommand: v });
    setConfig(c);
  };

  // Cosmetic + apply-immediately: main.tsx flips the document's data-theme
  // attribute on config:updated, rotating the whole surface palette live.
  const chooseTheme = async (v: string) => {
    setTheme(v);
    const c = await window.api.saveSettings({ theme: v });
    setConfig(c);
  };

  // Cosmetic + apply-immediately: main.tsx flips the document's data-mode
  // attribute on config:updated, independent of the theme's hue.
  const chooseMode = async (v: string) => {
    setMode(v);
    const c = await window.api.saveSettings({ mode: v });
    setConfig(c);
  };

  // Also cosmetic + apply-immediately: the global --font-mono var updates as
  // soon as the orchestrator broadcasts config:updated (see App.tsx).
  const chooseMonoFont = async (f: string) => {
    setMonoFont(f);
    const c = await window.api.saveSettings({ monoFont: f });
    setConfig(c);
  };

  // Cosmetic + apply-immediately: toggles the global --mono-ligatures var so
  // ligatures (e.g. Fira Code's `=>`, `!=`) can be turned off in mono text.
  const chooseMonoLigatures = async (enabled: boolean) => {
    setMonoLigatures(enabled);
    const c = await window.api.saveSettings({ monoLigatures: enabled });
    setConfig(c);
  };

  // Cosmetic + apply-immediately: toggles the data-project-icon-anim attribute
  // App.tsx sets, which the .rail-avatar.working CSS is gated on.
  const chooseAnimateProjectIcon = async (enabled: boolean) => {
    setAnimateProjectIcon(enabled);
    const c = await window.api.saveSettings({ animateProjectIcon: enabled });
    setConfig(c);
  };

  // Likewise cosmetic + apply-immediately: updates the global --font-sans var.
  const chooseMainFont = async (f: string) => {
    setMainFont(f);
    const c = await window.api.saveSettings({ mainFont: f });
    setConfig(c);
  };

  // Apply-immediately: every window caches these on config:updated (sounds.ts's
  // installSounds), so the next request/comment/submission already sounds like
  // this. `preview` plays what was just picked — the only way to know what a
  // name means is to hear it.
  const chooseSound = async (patch: Partial<SoundPrefs>, preview?: SoundId) => {
    setSounds((prev) => ({ ...prev, ...patch }));
    if (preview) playSound(preview);
    const c = await window.api.saveSettings(patch);
    setConfig(c);
  };

  // Download whatever `id` still needs — the Piper runtime the first time, that
  // voice's own files after. Progress arrives as `narration:status` events the
  // effect above is already listening for (see the main process's
  // broadcastNarrationStatus); this only sets the optimistic 'installing' state
  // up front and the final one at the end.
  const installNarration = async (id: string) => {
    if (!window.api.installNarration) return;
    setNarrationStatus((prev) => {
      // Nothing to install if it's already there — checking the box on a machine
      // that has the voice shouldn't flash a download at it.
      if (prev.voiceId === id && prev.state === 'ready') return prev;
      // A different voice than the row is showing: take its name and size from
      // the list, so the line says which one is being fetched.
      const v = prev.voices.find((x) => x.id === id);
      return {
        ...prev,
        state: 'installing',
        voiceId: id,
        voice: v?.label ?? prev.voice,
        downloadMb: v ? mb(v.bytes) : prev.downloadMb,
        received: 0,
        total: v ? v.bytes : prev.total,
      };
    });
    setNarrationStatus(await window.api.installNarration(id));
  };

  // Checking the box is what asks for that ~90 MB (nothing is fetched before
  // it), so it both saves the setting and starts the install if it isn't already
  // there. The setting and the download stay independent: a failed download
  // leaves narration switched on and retryable rather than silently unchecking
  // itself.
  const chooseNarration = async (enabled: boolean) => {
    setNarration(enabled);
    const c = await window.api.saveSettings({ narrationEnabled: enabled });
    setConfig(c);
    if (enabled) void installNarration(voiceId);
  };

  // Which voice says it. Same deal as the box: choosing one is what asks for its
  // ~63 MB — but only while narration is actually on, since nothing is going to
  // speak otherwise. A voice set while it's off is remembered, not fetched, and
  // downloads when the box is checked.
  const chooseNarrationVoice = async (id: string) => {
    setNarrationVoice(id);
    const c = await window.api.saveSettings({ narrationVoice: id });
    setConfig(c);
    if (narration) await installNarration(id);
  };

  // Costs nothing and needs no download — piper takes the rate per invocation
  // (--length_scale), so the next line already comes out at this pace. Speaks the
  // sample at it, the same way choosing a sound plays it.
  const chooseNarrationSpeed = async (rate: number) => {
    setNarrationSpeed(rate);
    const c = await window.api.saveSettings({ narrationSpeed: rate });
    setConfig(c);
    if (narrationStatus.state === 'ready') {
      void speakNarration(NARRATION_SAMPLE, 0, {
        voice: voiceId,
        speed: rate,
        volume: narrationVolume,
      });
    }
  };

  // How loud the voice is — the renderer's own gain on the speech (narration.ts),
  // so like the speed it costs nothing and needs no download. Dragging only moves
  // the slider; this runs when the drag is let go, which is what saves it and
  // speaks the sample at the new level — one sample per gesture rather than one
  // per step of it.
  const chooseNarrationVolume = async (level: number) => {
    const volume = clampVolume(level);
    if (volume === clampVolume(config?.settings.narrationVolume)) return;
    const c = await window.api.saveSettings({ narrationVolume: volume });
    setConfig(c);
    if (narrationStatus.state === 'ready') {
      void speakNarration(NARRATION_SAMPLE, 0, { voice: voiceId, speed: narrationSpeed, volume });
    }
  };

  // Give back the 63 MB of a voice that was auditioned and not kept. Only the
  // `voices` list can have changed for the row's own voice, so that's all that is
  // taken from the answer.
  const removeNarrationVoice = async (id: string) => {
    if (!window.api.removeNarrationVoice) return;
    const s = await window.api.removeNarrationVoice(id);
    setNarrationStatus((prev) => (s ? { ...prev, voices: s.voices } : prev));
  };

  // Apply-immediately: main process reads this on every window's key/context-menu
  // events (see app/src/main/index.ts), so toggling takes effect without a restart.
  const chooseDevMode = async (enabled: boolean) => {
    setDevMode(enabled);
    const c = await window.api.saveSettings({ devMode: enabled });
    setConfig(c);
  };

  // Apply-immediately: the orchestrator server hears its own config:updated and
  // starts or stops the socket there and then (orchestrator/src/api-server.ts's
  // serveApiWhileEnabled), so a client can connect as soon as this is ticked.
  const chooseApiEnabled = async (enabled: boolean) => {
    setApiEnabled(enabled);
    const c = await window.api.saveSettings({ apiEnabled: enabled });
    setConfig(c);
  };

  // Read by the app when it *spawns* the orchestrator server (see
  // orchestrator-client.ts), so unlike everything else on this tab it can only
  // take effect on the next launch — the hint says so.
  const chooseHeapSnapshotOnOom = async (enabled: boolean) => {
    setHeapSnapshotOnOom(enabled);
    const c = await window.api.saveSettings({ heapSnapshotOnOom: enabled });
    setConfig(c);
  };

  // Apply-immediately: the orchestrator reads it at its next version check, and
  // switching it on runs that check there and then (Orchestrator#saveSettings),
  // so an update it already found is installed without waiting for the poll.
  const chooseClaudeAutoUpdate = async (enabled: boolean) => {
    setClaudeAutoUpdate(enabled);
    const c = await window.api.saveSettings({ claudeAutoUpdate: enabled });
    setConfig(c);
  };

  return (
    <>
      <div className="modal-head">
        <h2>Configuration</h2>
        {showClose && <button onClick={onClose}>✕</button>}
      </div>

      <div className="config-layout">
        <div className="config-nav" role="tablist" aria-label="Settings sections" aria-orientation="vertical">
          {SECTIONS.map((s) => (
            <button
              key={s.key}
              type="button"
              role="tab"
              aria-selected={section === s.key}
              className={`config-nav-btn ${section === s.key ? 'active' : ''}`}
              onClick={() => setSection(s.key)}
            >
              {s.label}
            </button>
          ))}
        </div>

        <div className="config-content">
          {section === 'login' && <ClaudeLogin />}

          {section === 'claude' && (
            <>
              <label className="field-label">Claude Code in the sandbox image</label>
              <ClaudeCodeUpdate />

              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={claudeAutoUpdate}
                  onChange={(e) => chooseClaudeAutoUpdate(e.target.checked)}
                />
                <span>
                  Update automatically
                  <span className="hint">
                    Rebuild the sandbox image onto a newer release as soon as the check finds
                    one. Off leaves that to the button above. Applies immediately.
                  </span>
                </span>
              </label>
            </>
          )}

          {section === 'project' && (
            <>
              <label className="field-label">Default base directory</label>
              <p className="hint">
                Prefills the repository path on a new project — you can still change it there.
              </p>
              <PathAutocomplete value={baseDir} onChange={setBaseDir} placeholder="/home/you/proj" />
            </>
          )}

          {section === 'agent' && (
            <>
              <div className="grid">
                <label className="field">
                  <span>Default model</span>
                  <select value={model} onChange={(e) => setModel(e.target.value)}>
                    {config?.models.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Default effort</span>
                  <select value={effort} onChange={(e) => setEffort(e.target.value)}>
                    {config?.efforts.map((e2) => (
                      <option key={e2} value={e2}>
                        {e2}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="field-label">Additional instructions</label>
              <p className="hint">
                House rules added to every request&apos;s prompt, in every project — e.g.
                &ldquo;apply the Boy Scout Rule when making changes&rdquo;. The agent&apos;s
                guardrails still win where they conflict. Applies to turns started after you save.
              </p>
              <textarea
                rows={4}
                value={additionalPrompt}
                onChange={(e) => setAdditionalPrompt(e.target.value)}
                placeholder="Apply the Boy Scout Rule: leave the code a little better than you found it."
              />

              <label className="field-label">Maximum concurrent agents</label>
              <p className="hint">How many task turns the orchestrator will run at the same time.</p>
              <input
                type="number"
                min={1}
                step={1}
                value={maxConcurrent}
                onChange={(e) => setMaxConcurrent(e.target.value)}
                placeholder={`default${config ? ` (${config.defaultMaxConcurrent})` : ''}`}
              />

              <label className="field-label">CPU cores per agent</label>
              <p className="hint">
                How much CPU one request&apos;s container may use, as a number of cores.
                Fractions are allowed, so <code>1.5</code> gives it one and a half cores&apos;
                worth of runtime. The allowance covers everything the agent starts, its own
                containers included. Applies when a request&apos;s container is created, and to the next turn
                of one that is already running.
              </p>
              <input
                type="number"
                min={0.1}
                step="any"
                value={agentCpus}
                onChange={(e) => setAgentCpus(e.target.value)}
                placeholder={`all cores${config ? ` (${config.hostCpuCount})` : ''}`}
              />

              <label className="field-label">Memory per agent (GiB)</label>
              <p className="hint">
                How much memory one request&apos;s container may use, everything the agent
                starts included. On a host with swap it may swap out the same amount again.
                When both run out, the kernel kills a process inside the container. Applies
                when a request&apos;s container is created, and to the next turn of one that is
                already running.
              </p>
              <input
                type="number"
                min={0.5}
                step="any"
                value={agentMemoryGib}
                onChange={(e) => setAgentMemoryGib(e.target.value)}
                placeholder={`all memory${config ? ` (${config.hostMemoryGib} GiB)` : ''}`}
              />

              <label className="field-label">GPU passthrough</label>
              <p className="hint">
                GPUs to hand to a request&apos;s container and to a Live Revision, as the
                devices podman takes, separated by commas. <code>nvidia.com/gpu=all</code>{' '}
                passes every NVIDIA GPU through with its driver libraries, and{' '}
                <code>nvidia.com/gpu=0</code> one of them (those are the CDI names
                nvidia-container-toolkit writes on the host); <code>/dev/dri</code> is
                the render node an AMD or Intel GPU uses. Applies when a container is
                created, so a request that is already running picks it up once its container
                is recreated.
              </p>
              <input
                type="text"
                value={gpuDevices}
                onChange={(e) => setGpuDevices(e.target.value)}
                placeholder="no GPU"
              />

              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={agentDisplay}
                  onChange={(e) => setAgentDisplay(e.target.checked)}
                />
                <span>
                  Show the agent display
                  <span className="hint">
                    Run a virtual display in each request&apos;s container, ask the agent to run
                    the programs it starts with a window there (the app it is changing, a browser
                    it drives), and show that display live in the request&apos;s activity box while
                    a turn runs. The display is captured twice a second while a turn runs.
                    Applies to turns started after you save.
                  </span>
                </span>
              </label>

              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={agentDesktop}
                  disabled={!agentDisplay}
                  onChange={(e) => setAgentDesktop(e.target.checked)}
                />
                <span>
                  Give the agent a desktop
                  <span className="hint">
                    Run a GNOME desktop with Chromium and Firefox on that display, so the agent
                    works in windows the way you would. Requests then run in a larger image
                    that is built the first time a turn needs it, and a request whose
                    container was made without the desktop has its container recreated at its
                    next turn.
                  </span>
                </span>
              </label>
            </>
          )}

          {/* Every "how long does this stick around" in one place — three
              containers and one image. They used to be split between Agent
              settings and a section called "LSP settings" that was one field and
              never really about language servers
              (design/live-revision-spike.md §3.3). */}
          {section === 'containers' && (
            <>
              <label className="field-label">Container idle timeout (seconds)</label>
              <p className="hint">
                How long a request&apos;s container stays frozen between turns before it&apos;s
                stopped. Freezing keeps the agent&apos;s session warm, but holds the whole
                container in memory; the prompt cache that buys expires within the hour anyway.
                Stopping keeps the clone, the branch and the session; the next turn just reloads
                them. The clock starts when a turn ends, and stops while one is running.
              </p>
              <input
                type="number"
                min={1}
                step={1}
                value={containerIdleTimeoutSec}
                onChange={(e) => setContainerIdleTimeoutSec(e.target.value)}
                placeholder={`default${config ? ` (${config.defaultContainerIdleTimeoutSec})` : ''}`}
              />

              <label className="field-label">Live demo idle timeout (seconds)</label>
              <p className="hint">
                How long a launched live demo&apos;s container stays running with the demo closed
                before it&apos;s automatically stopped. Reopening the demo resets the timer. A
                closed <strong>Live Revision</strong>&apos;s container is stopped on this same
                clock.
              </p>
              <input
                type="number"
                min={1}
                step={1}
                value={previewIdleTimeoutSec}
                onChange={(e) => setPreviewIdleTimeoutSec(e.target.value)}
                placeholder={`default${config ? ` (${config.defaultPreviewIdleTimeoutSec})` : ''}`}
              />

              <label className="field-label">Language server idle timeout (seconds)</label>
              <p className="hint">
                How long the container running a project&apos;s language servers stays up after the
                last code peek. It keeps its own clock, separate from the request container&apos;s
                above: you can be reading a request&apos;s code long after its agent stopped. Every
                peek resets it, and the servers&apos; index cache survives, so the next one costs a
                container start rather than a reindex.
              </p>
              <input
                type="number"
                min={1}
                step={1}
                value={lspIdleTimeoutSec}
                onChange={(e) => setLspIdleTimeoutSec(e.target.value)}
                placeholder={`default${config ? ` (${config.defaultLspIdleTimeoutSec})` : ''}`}
              />

              <label className="field-label">Live Revision image retention (seconds)</label>
              <p className="hint">
                How long a closed Live Revision&apos;s <em>image</em> is kept before it&apos;s
                deleted. The container above goes first; this is the disk. Keeping it is what makes
                reopening the same revision take a second instead of a whole rebuild — at the cost
                of one image per revision you launched (a couple of GB each, for an app the size of
                this one).
              </p>
              <input
                type="number"
                min={1}
                step={1}
                value={liveRevisionImageTimeoutSec}
                onChange={(e) => setLiveRevisionImageTimeoutSec(e.target.value)}
                placeholder={`default${config ? ` (${config.defaultLiveRevisionImageTimeoutSec})` : ''}`}
              />

              <label className="field-label">Desktop Live Revision sound delay (milliseconds)</label>
              <p className="hint">
                A Live Revision that runs on your desktop, such as a game, plays its sound through a
                sound server that cannot record. That server buffers this long before your desktop
                plays the sound, so this is how much later the sound is than the picture. Lower
                values can crackle when the CPU is busy. Applies at the next launch.
              </p>
              <input
                type="number"
                min={1}
                step={1}
                value={desktopSoundLatencyMs}
                onChange={(e) => setDesktopSoundLatencyMs(e.target.value)}
                placeholder={`default${config ? ` (${config.defaultDesktopSoundLatencyMs})` : ''}`}
              />
            </>
          )}

          {section === 'review' && (
            <>
              <label className="field-label">Diff layout</label>
              <p className="hint">
                How file diffs are shown in the review — one inline column (Unified) or old and new
                side by side (Split). Can also be switched from the review bar. Applies immediately.
              </p>
              <div className="density-row" role="tablist" aria-label="Diff layout">
                {DIFF_LAYOUT_OPTIONS.map((o) => (
                  <button
                    key={o.key}
                    type="button"
                    className={`density-btn ${diffLayout === o.key ? 'active' : ''}`}
                    title={o.hint}
                    onClick={() => chooseDiffLayout(o.key)}
                  >
                    {o.label}
                  </button>
                ))}
              </div>

              <label className="field-label">Terminal emulator</label>
              <p className="hint">
                Command the <strong>Terminal</strong> action on a request uses to open a shell in
                its container — e.g. <code>alacritty -e</code>, <code>kitty -e</code>,{' '}
                <code>wezterm start --</code>. The <code>podman exec</code> command is appended to
                it, or substituted for <code>{'{}'}</code> if the template contains that. Leave
                empty for this platform&apos;s default
                {defaultTerminal ? (
                  <>
                    {' '}
                    (<code>{defaultTerminal}</code>)
                  </>
                ) : null}
                . The container stays thawed until the shell exits — as long as the command runs in
                the foreground for that long, which a launcher that hands off to an
                already-running app can&apos;t.
              </p>
              <input
                type="text"
                value={terminalCommand}
                placeholder={defaultTerminal}
                onChange={(e) => setTerminalCommand(e.target.value)}
                onBlur={() => saveTerminalCommand(terminalCommand)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') saveTerminalCommand(terminalCommand);
                }}
              />

              <label className="field-label">Editor</label>
              <p className="hint">
                Command the <strong>Open in editor</strong> button on a file uses — in a diff&apos;s
                file header, a file sheet, and the Codebase tab. <code>{'{file}'}</code> stands for
                the file&apos;s path and <code>{'{line}'}</code> for the line to land on, e.g.{' '}
                <code>code -g {'{file}:{line}'}</code>, <code>subl {'{file}:{line}'}</code>,{' '}
                <code>idea --line {'{line}'} {'{file}'}</code>. A command naming neither gets the
                path appended, which is what <code>zed</code> or <code>gedit</code> want. Leave
                empty to hand the file to this platform&apos;s own handler for its type.
              </p>
              <input
                type="text"
                value={editorCommand}
                placeholder="this platform's default application"
                onChange={(e) => setEditorCommand(e.target.value)}
                onBlur={() => saveEditorCommand(editorCommand)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') saveEditorCommand(editorCommand);
                }}
              />
            </>
          )}

          {section === 'fonts' && (
            <>
              <label className="field-label">Theme</label>
              <p className="hint">
                Accent hue for the app&apos;s surfaces and chrome. Applies immediately.
              </p>
              <div className="theme-row" role="tablist" aria-label="Theme">
                {THEME_OPTIONS.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    className={`theme-btn ${theme === t.key ? 'active' : ''}`}
                    title={t.label}
                    aria-label={t.label}
                    aria-selected={theme === t.key}
                    onClick={() => chooseTheme(t.key)}
                  >
                    <span className="theme-swatch" style={{ background: themeSwatch(t) }} />
                    {t.label}
                  </button>
                ))}
              </div>

              <label className="field-label">Mode</label>
              <p className="hint">
                Light or dark surfaces, independent of the theme above. Applies immediately.
              </p>
              <div className="density-row" role="tablist" aria-label="Mode">
                {MODE_OPTIONS.map((o) => (
                  <button
                    key={o.key}
                    type="button"
                    className={`density-btn ${mode === o.key ? 'active' : ''}`}
                    title={o.hint}
                    aria-selected={mode === o.key}
                    onClick={() => chooseMode(o.key)}
                  >
                    {o.label}
                  </button>
                ))}
              </div>

              <label className="field-label">Main font</label>
              <p className="hint">
                Font for all interface text outside code and diffs. Pick from the fonts installed on
                this computer, or type any CSS font-family list to name one yourself. Applies
                immediately.
              </p>
              <FontField value={mainFont} onChange={chooseMainFont} mono={false} label="Main font" />

              <label className="field-label">Monospace font</label>
              <p className="hint">
                Font for code, diffs, paths, and other monospace text. The list holds the fixed-pitch
                fonts installed on this computer. Install the one you like (a Nerd Font, JetBrains
                Mono, whatever your terminal uses) and it shows up here. Applies immediately.
              </p>
              <FontField value={monoFont} onChange={chooseMonoFont} mono label="Monospace font" />

              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={monoLigatures}
                  onChange={(e) => chooseMonoLigatures(e.target.checked)}
                />
                <span>
                  Monospace ligatures
                  <span className="hint">
                    Combine sequences like <code>=&gt;</code> or <code>!=</code> into single glyphs
                    in code and diffs (only in fonts that provide them). Uncheck to show every
                    character separately. Applies immediately.
                  </span>
                </span>
              </label>

              <label className="field-label">Loading indicator</label>
              <p className="hint">
                Style of the spinner shown while an agent is working. Applies immediately.
              </p>
              <div className="density-row" role="tablist" aria-label="Loading indicator style">
                {LOADING_INDICATOR_OPTIONS.map((o) => (
                  <button
                    key={o.key}
                    type="button"
                    className={`density-btn ${loadingIndicator === o.key ? 'active' : ''}`}
                    title={o.hint}
                    onClick={() => chooseLoadingIndicator(o.key)}
                  >
                    {o.label}
                  </button>
                ))}
              </div>

              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={animateProjectIcon}
                  onChange={(e) => chooseAnimateProjectIcon(e.target.checked)}
                />
                <span>
                  Animate project icon while working
                  <span className="hint">
                    When a request is being worked on, morph its sidebar avatar into the loading
                    indicator. Uncheck to keep the avatar still. Applies immediately.
                  </span>
                </span>
              </label>
            </>
          )}

          {section === 'sounds' && (
            <>
              <p className="hint">
                A sound at the moments worth hearing about — uncheck one to silence just that
                action, or pick a different sound for it from the {SOUND_OPTIONS.length} on offer, grouped by family
                and running from a 20ms click to a whole little tune. Applies immediately;
                choosing a sound plays it.
              </p>
              {SOUND_ACTIONS.map((a) => {
                const enabled = sounds[a.enabledKey];
                const id = sounds[a.soundKey];
                return (
                  <div className="sound-row" key={a.key}>
                    <label className="sound-toggle">
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) =>
                          chooseSound(
                            { [a.enabledKey]: e.target.checked } as Partial<SoundPrefs>,
                            e.target.checked ? id : undefined,
                          )
                        }
                      />
                      <span>
                        {a.label}
                        <span className="hint">{a.hint}</span>
                      </span>
                    </label>
                    <select
                      value={id}
                      disabled={!enabled}
                      aria-label={`Sound for ${a.label.toLowerCase()}`}
                      onChange={(e) =>
                        chooseSound(
                          { [a.soundKey]: e.target.value as SoundId } as Partial<SoundPrefs>,
                          e.target.value as SoundId,
                        )
                      }
                    >
                      {SOUND_GROUPS.map((g) => (
                        <optgroup key={g.label} label={g.label}>
                          {g.options.map((o) => (
                            <option key={o.key} value={o.key}>
                              {o.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="sound-play"
                      disabled={!enabled}
                      title="Play"
                      aria-label={`Play ${a.label.toLowerCase()} sound`}
                      onClick={() => playSound(id)}
                    >
                      <SpeakerIcon />
                    </button>
                  </div>
                );
              })}

              <div className="sound-row narration-row">
                <label className="sound-toggle">
                  <input
                    type="checkbox"
                    checked={narration}
                    disabled={narrationStatus.state === 'unsupported'}
                    onChange={(e) => chooseNarration(e.target.checked)}
                  />
                  <span>
                    Narrator
                    <span className="hint">
                      A voice after the sound, whenever an agent hands a turn back — “{'{'}name{'}'}{' '}
                      request is ready for review”, or that it has a question, or that it failed.
                    </span>
                  </span>
                </label>
                <div className="narration-picker">
                  <select
                    className="narration-voice"
                    value={voiceId}
                    disabled={narrationStatus.state === 'unsupported'}
                    aria-label="Narration voice"
                    onChange={(e) => chooseNarrationVoice(e.target.value)}
                  >
                    {narrationStatus.voices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {voiceOptionLabel(v)}
                      </option>
                    ))}
                  </select>
                  <select
                    className="narration-speed"
                    value={narrationSpeed}
                    disabled={narrationStatus.state === 'unsupported'}
                    aria-label="Narration speed"
                    onChange={(e) => chooseNarrationSpeed(Number(e.target.value))}
                  >
                    {NARRATION_SPEEDS.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <input
                    className="narration-volume"
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={narrationVolume}
                    disabled={narrationStatus.state === 'unsupported'}
                    aria-label="Narration volume"
                    title={`Volume ${Math.round(narrationVolume * 100)}%`}
                    onChange={(e) => setNarrationVolume(Number(e.target.value))}
                    onPointerUp={() => void chooseNarrationVolume(narrationVolume)}
                    onKeyUp={() => void chooseNarrationVolume(narrationVolume)}
                  />
                  <button
                    type="button"
                    className="sound-play"
                    disabled={narrationStatus.state !== 'ready'}
                    title="Play"
                    aria-label="Play a sample narration"
                    onClick={() =>
                      void speakNarration(NARRATION_SAMPLE, 0, {
                        voice: voiceId,
                        speed: narrationSpeed,
                        volume: narrationVolume,
                      })
                    }
                  >
                    <SpeakerIcon />
                  </button>
                </div>
                <span className={`hint narration-state is-${narrationStatus.state}`}>
                  {narrationHint(narrationStatus)}
                  {/* Beside the failure it's about, rather than up in the picker row —
                      which needs its width for a voice's name. */}
                  {narrationStatus.state === 'error' && (
                    <button
                      type="button"
                      className="narration-retry"
                      onClick={() => installNarration(voiceId)}
                    >
                      Retry
                    </button>
                  )}
                  {narrationStatus.state === 'installing' && (
                    <span className="narration-bar" aria-hidden="true">
                      <span
                        style={{
                          width: `${Math.min(
                            100,
                            Math.round((narrationStatus.received / (narrationStatus.total || 1)) * 100),
                          )}%`,
                        }}
                      />
                    </span>
                  )}
                </span>
                {kept.length > 0 && (
                  <span className="hint narration-kept">
                    Also downloaded:{' '}
                    {/* The separator is a real text node between the entries, not a
                        ::after on them: adjacent inline spans with no whitespace
                        between them give the line nowhere to wrap. */}
                    {kept.map((v, i) => (
                      <React.Fragment key={v.id}>
                        {i > 0 ? ', ' : ''}
                        <span className="narration-kept-voice">
                          {v.label}
                          <button
                            type="button"
                            title={`Delete ${v.label} (${mb(v.bytes)} MB)`}
                            aria-label={`Delete ${v.label}`}
                            onClick={() => removeNarrationVoice(v.id)}
                          >
                            ✕
                          </button>
                        </span>
                      </React.Fragment>
                    ))}
                  </span>
                )}
              </div>
            </>
          )}

          {section === 'development' && (
            <>
              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={devMode}
                  onChange={(e) => chooseDevMode(e.target.checked)}
                />
                <span>
                  Enable dev mode
                  <span className="hint">
                    Allow opening DevTools (F12 / Ctrl+Shift+I) and right-click &quot;Inspect
                    Element&quot; in every app window, for debugging the UI itself. Off by default.
                    Applies immediately.
                  </span>
                </span>
              </label>

              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={apiEnabled}
                  onChange={(e) => chooseApiEnabled(e.target.checked)}
                />
                <span>
                  Serve the Greenhouse API
                  <span className="hint">
                    Let another program on this machine (a launcher, a status bar, an editor
                    plugin, a script) list, file, send and integrate this install&apos;s requests,
                    and follow what an agent is doing, over a unix socket
                    {config?.apiSocket ? (
                      <>
                        {' '}
                        at <code>{config.apiSocket}</code>.
                      </>
                    ) : (
                      '.'
                    )}{' '}
                    Only your own user account can open it and it never leaves this machine, but
                    nothing that ships with Greenhouse uses one, so it stays off until something
                    you run wants it. Applies immediately.
                  </span>
                </span>
              </label>

              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={heapSnapshotOnOom}
                  onChange={(e) => chooseHeapSnapshotOnOom(e.target.checked)}
                />
                <span>
                  Write a heap snapshot when the heap runs out
                  <span className="hint">
                    If the orchestrator server dies of &quot;JavaScript heap out of memory&quot;, have
                    V8 dump the whole heap to a .heapsnapshot first — the only artifact that names
                    what was <em>holding</em> the memory. Costly: serializing a full heap takes
                    minutes and several times the heap in memory, so it&apos;s off unless you&apos;re
                    chasing a specific crash. The crash report naming the process, its stack and its
                    heap is always written either way. Takes effect the next time the app starts.
                  </span>
                </span>
              </label>
            </>
          )}

          {SAVE_SECTIONS.has(section) && (
            <div className="compose-actions">
              {saved && <span className="note">Saved.</span>}
              <button className="primary" onClick={save}>
                Save
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// In-app modal, opened from the nav rail's Configuration button. Closing goes
// through requestClose so the exit animation plays before App.tsx unmounts us
// (the popout below has no backdrop to animate — the OS window is the frame).
export default function ConfigSettings({ onClose }: { onClose: () => void }): React.ReactElement {
  const [closing, requestClose] = useClosing(onClose);

  return (
    <Backdrop
      className="modal-backdrop"
      closing={closing}
      onEscape={requestClose}
      onDismiss={requestClose}
    >
      <div
        className={`modal config-modal${closing ? ' closing' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <ConfigForm onClose={requestClose} />
      </div>
    </Backdrop>
  );
}

// Standalone popout window — opened via ctrl/⌘-click or middle-click on the
// nav-rail button. Same form, no backdrop (the OS window is the frame).
export function ConfigWindow(): React.ReactElement {
  useEffect(() => {
    document.title = 'Configuration';
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'w') {
        e.preventDefault();
        window.close();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        window.close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="config-window">
      <ConfigForm onClose={() => window.close()} showClose={false} />
    </div>
  );
}
