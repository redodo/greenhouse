import React, { useEffect, useState } from 'react';
import type { Config } from './env';
import ClaudeLogin from './ClaudeLogin';
import PathAutocomplete from './PathAutocomplete';
import { useClosing } from './exit-anim';
import { MONO_FONTS, resolveMonoFont } from './monoFonts';
import { MAIN_FONTS, resolveMainFont } from './mainFonts';
import { THEME_OPTIONS, themeSwatch } from './themes';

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
// no-token banner and the usage popover's "Add one" link land.
const SECTIONS: { key: string; label: string }[] = [
  { key: 'login', label: 'Claude login' },
  { key: 'project', label: 'Project settings' },
  { key: 'agent', label: 'Agent settings' },
  { key: 'review', label: 'Code review' },
  { key: 'fonts', label: 'Fonts and theme' },
  { key: 'development', label: 'Development' },
];

// The only sections holding fields that wait for an explicit Save — everything
// else (and Claude login's own buttons) applies as soon as it's touched, so a
// Save button there would only be a second, unrelated primary action.
const SAVE_SECTIONS = new Set(['project', 'agent']);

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
  const [previewIdleTimeoutSec, setPreviewIdleTimeoutSec] = useState('');
  const [additionalPrompt, setAdditionalPrompt] = useState('');
  const [diffLayout, setDiffLayout] = useState('unified');
  const [loadingIndicator, setLoadingIndicator] = useState('morph');
  const [theme, setTheme] = useState('blue');
  const [mode, setMode] = useState('light');
  const [mainFont, setMainFont] = useState('');
  const [monoFont, setMonoFont] = useState('');
  const [monoLigatures, setMonoLigatures] = useState(true);
  const [animateProjectIcon, setAnimateProjectIcon] = useState(true);
  const [devMode, setDevMode] = useState(false);
  const [heapSnapshotOnOom, setHeapSnapshotOnOom] = useState(false);
  const [saved, setSaved] = useState(false);
  const [section, setSection] = useState(SECTIONS[0].key);

  useEffect(() => {
    const apply = (c: Config) => {
      setConfig(c);
      setBaseDir(c.settings.baseDir);
      setModel(c.settings.model);
      setEffort(c.settings.effort);
      setMaxConcurrent(c.settings.maxConcurrent);
      setPreviewIdleTimeoutSec(c.settings.previewIdleTimeoutSec);
      setAdditionalPrompt(c.settings.additionalPrompt || '');
      setDiffLayout(c.settings.diffLayout === 'split' ? 'split' : 'unified');
      setLoadingIndicator(c.settings.loadingIndicator === 'dot' ? 'dot' : 'morph');
      setTheme(c.settings.theme || 'blue');
      setMode(c.settings.mode === 'dark' ? 'dark' : 'light');
      setMainFont(c.settings.mainFont || '');
      setMonoFont(c.settings.monoFont || '');
      setMonoLigatures(c.settings.monoLigatures !== false);
      setAnimateProjectIcon(c.settings.animateProjectIcon !== false);
      setDevMode(c.settings.devMode === true);
      setHeapSnapshotOnOom(c.settings.heapSnapshotOnOom === true);
    };
    window.api.getConfig().then(apply);
    // Keep in sync if saved from another open window (modal + popout at once).
    return window.api.onEvent(({ name, data }) => {
      if (name === 'config:updated') apply(data as Config);
    });
  }, []);

  const save = async () => {
    const c = await window.api.saveSettings({
      baseDir,
      model,
      effort,
      maxConcurrent,
      previewIdleTimeoutSec,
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

  // Apply-immediately: main process reads this on every window's key/context-menu
  // events (see app/src/main/index.ts), so toggling takes effect without a restart.
  const chooseDevMode = async (enabled: boolean) => {
    setDevMode(enabled);
    const c = await window.api.saveSettings({ devMode: enabled });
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
                    <option value="">
                      default{config?.defaultModel ? ` (${config.defaultModel})` : ''}
                    </option>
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
                    <option value="">default (high)</option>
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

              <label className="field-label">Live demo idle timeout (seconds)</label>
              <p className="hint">
                How long a launched live demo&apos;s container stays running with the demo closed
                before it&apos;s automatically stopped. Reopening the demo resets the timer.
              </p>
              <input
                type="number"
                min={1}
                step={1}
                value={previewIdleTimeoutSec}
                onChange={(e) => setPreviewIdleTimeoutSec(e.target.value)}
                placeholder={`default${config ? ` (${config.defaultPreviewIdleTimeoutSec})` : ''}`}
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
                Font for all interface text outside code and diffs. Uses fonts already installed on
                your system — falls back to the default if the chosen one isn&apos;t available.
                Applies immediately.
              </p>
              <label className="field">
                <select
                  value={mainFont}
                  onChange={(e) => chooseMainFont(e.target.value)}
                  style={{ fontFamily: resolveMainFont(mainFont) }}
                >
                  {MAIN_FONTS.map((f) => (
                    <option key={f.label} value={f.stack} style={{ fontFamily: resolveMainFont(f.stack) }}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field-label">Monospace font</label>
              <p className="hint">
                Font for code, diffs, paths, and other monospace text. Uses fonts already installed
                on your system — falls back to the default if the chosen one isn&apos;t available.
                Applies immediately.
              </p>
              <label className="field">
                <select
                  value={monoFont}
                  onChange={(e) => chooseMonoFont(e.target.value)}
                  style={{ fontFamily: resolveMonoFont(monoFont) }}
                >
                  {MONO_FONTS.map((f) => (
                    <option key={f.label} value={f.stack} style={{ fontFamily: resolveMonoFont(f.stack) }}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        requestClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestClose]);

  return (
    <div className={`modal-backdrop${closing ? ' closing' : ''}`} onClick={requestClose}>
      <div
        className={`modal config-modal${closing ? ' closing' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <ConfigForm onClose={requestClose} />
      </div>
    </div>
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
