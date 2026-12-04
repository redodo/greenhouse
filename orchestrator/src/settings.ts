import fs from 'node:fs';
import path from 'node:path';

// User-configurable app defaults (Configuration modal), persisted as a small
// JSON file — analogous to the token file, but for non-secret preferences.
// lastProjectId also lives here rather than a DB table: unlike scroll positions,
// last-open-task and last-open-page (which belong to a specific task/project row,
// see task.scroll_top / project.list_scroll / project.last_selected_task_id /
// project.last_selected_page), "which project's nav-rail icon was last active"
// isn't any one row's data.
const DEFAULTS = {
  baseDir: '',
  // The model and the reasoning effort a request runs at unless it picks its
  // own (Orchestrator#createTask). Both name a real choice rather than a
  // deferral to something downstream: the pickers used to offer an entry
  // labelled "default", meaning Claude Code's own configured model and the
  // API's own effort default, and a choice named "default" sitting next to
  // named models read as one more model rather than as "whatever is
  // configured elsewhere". That entry is gone, so these two are what a
  // request gets when it names nothing.
  model: 'opus',
  effort: 'medium',
  maxConcurrent: '',
  // How many CPUs one agent container may use, as podman's own `--cpus` figure
  // (a cgroup cpu.max quota, so fractions are allowed: '1.5' means one and a
  // half cores' worth of runtime, spread over whatever cores the scheduler
  // picks). Empty resolves to every core the host has. Applied when a task's
  // container is created and re-applied on each turn with `podman update`, so an
  // edit reaches the next turn of a task that already has a container.
  agentCpus: '',
  // How much memory one agent container may use, in GiB (fractions allowed),
  // as podman's `--memory`: a cgroup memory.max covering everything the agent
  // starts. Podman sets the swap allowance to the same figure. Empty resolves
  // to all of the host's memory. Applied and re-applied the same way as
  // agentCpus.
  agentMemoryGib: '',
  // GPUs handed to an agent container and to a Live Revision container, as the
  // values podman's own `--device` takes, separated by commas or whitespace:
  // `nvidia.com/gpu=all` for a CDI device (which injects the driver libraries
  // too, so a container can really run CUDA), `/dev/dri` for the render nodes an
  // AMD or Intel GPU uses. Empty means neither container asks for a GPU.
  //
  // Nothing here invents a syntax: these strings go to podman verbatim, and the
  // `nvidia.com/gpu=<all|0|1:0>` form is the Container Device Interface name
  // nvidia-container-toolkit writes into /etc/cdi (NVIDIA's own docs give
  // `podman run --device nvidia.com/gpu=all` as the example), which is why the
  // field is free text rather than a checkbox: the vendor and the machine decide
  // what a GPU is called there.
  // Applied when the container is created, so switching it on reaches a task
  // whose container already exists once that container is recreated.
  gpuDevices: '',
  // Give every request's container a virtual display that the agent is told to
  // run windowed programs on, and show that display live in the request's
  // activity box while a turn runs (agent-display.ts). Off by default: the
  // capture grabs the screen twice a second for as long as a turn runs. Read
  // when a turn starts, so switching it reaches the next turn of every request.
  agentDisplay: false,
  // With the agent display on, run each request in the `-desktop` variant of
  // its agent image, which has GNOME, Chromium and Firefox installed, and start
  // a GNOME session on the display (agent-display.ts). Off by default: the
  // variant is a second, much larger image build. Read when a turn
  // starts; a request whose container was created without the desktop gets its
  // container recreated from the desktop image at its next turn.
  agentDesktop: false,
  previewIdleTimeoutSec: '',
  containerIdleTimeoutSec: '',
  lspIdleTimeoutSec: '',
  liveRevisionImageTimeoutSec: '',
  desktopSoundLatencyMs: '',
  // Free-text house rules appended to every work turn's prompt, after the
  // guardrails (Orchestrator#turnPrompt → prompts.ts's `standing` block) —
  // e.g. "apply the Boy Scout Rule". Global and live: it applies to every
  // project's requests, and is read per turn rather than snapshotted onto a
  // task, so editing it steers the turns enqueued after the edit.
  additionalPrompt: '',
  diffLayout: 'unified',
  loadingIndicator: 'morph',
  // A preset's key (app/src/renderer/src/themes.ts), or 'custom' for the
  // palette in themePalette, which the app writes and reads as it is.
  theme: 'slate',
  themePalette: null as Record<string, unknown> | null,
  mode: 'light',
  mainFont: '',
  monoFont: '',
  // Terminal emulator the app launches for a request's "Terminal" action, as a
  // command template (`alacritty -e`, `kitty -e`, `wezterm start --`, or with a
  // `{}` placeholder for the shell command). Empty means "this platform's
  // default" — resolved in the app, which is the side that knows the platform
  // and does the spawning (app/src/main/terminal.ts).
  terminalCommand: '',
  // Editor the app launches for "Open in editor" on a file (a diff's file
  // header, a file sheet, the Codebase tab), as a command template with `{file}`
  // and `{line}` placeholders — `code -g {file}:{line}`, `subl {file}:{line}`.
  // Empty means the platform's own handler for that file type, opened by the app
  // (app/src/main/editor.ts), which is the side that does the spawning.
  editorCommand: '',
  monoLigatures: true,
  // UI sounds, one pair per action (app/src/renderer/src/sounds.ts): whether it
  // makes a sound, and which of the synthesized set it plays. Two keys rather
  // than "'' means off" so switching one off keeps the sound it was set to. The
  // sounds themselves are the renderer's business — nothing here plays them.
  soundNewRequest: 'bubble',
  soundNewRequestEnabled: true,
  soundReadyForReview: 'jingle',
  soundReadyForReviewEnabled: true,
  soundNewComment: 'ping',
  soundNewCommentEnabled: true,
  soundWidgetScreenshot: 'shutter',
  soundWidgetScreenshotEnabled: true,
  // Spoken narration of the moments an agent hands a turn back ("<request> is
  // ready for review"), played after that moment's sound — see
  // app/src/renderer/src/narration.ts. Synthesized on the host by Piper TTS,
  // which the app downloads on demand (app/src/main/narrate.ts); off by default
  // because switching it on is what asks for that ~90 MB. Nothing here speaks
  // or downloads anything — this is only the human's answer to "should it".
  //
  // The voice and the speaking rate sit beside the switch rather than inside it,
  // the same two-keys shape as the sounds above: switching narration off
  // remembers the voice it was set to. The id is one of narrate.ts's curated
  // list — it owns which voices are offered, and falls back to its own default
  // (this one) for an id it doesn't know, so this staying still while that list
  // moves is safe. The rate is a multiplier piper takes as its inverse
  // (--length_scale); 1 is the voice's own pacing. The volume is a 0–1 slider
  // position the renderer tapers into the speech's own gain (not piper's
  // business, and not the UI sounds' level): 0.8 is about what narration shipped
  // at, and 0 is silent.
  narrationEnabled: false,
  narrationVoice: 'en_GB-alba-medium',
  narrationSpeed: 1,
  narrationVolume: 0.8,
  devMode: false,
  // Serve the Greenhouse API (src/api-server.ts, design/greenhouse-api.md): the
  // unix socket at config.apiSocket that another program on this machine drives
  // this install's requests through. Off by default because nothing in this repo
  // consumes it: it is there for the tools *around* an install, so an install
  // running none of them is better off with no socket at all. Read by
  // bin/server.ts, which listens for the save and starts or stops the socket
  // there and then; no restart either way.
  apiEnabled: false,
  // Spawn the orchestrator server with --heapsnapshot-near-heap-limit=1, so a
  // "JavaScript heap out of memory" death leaves a .heapsnapshot naming what held
  // the heap. Off by default because writing one costs minutes of stall and
  // several times the heap in resident memory — the always-on fatal-error report
  // covers "which process, which stack" (design/heap-diagnostics.md).
  // Read by the app at spawn time — it decides how to start the very process that
  // would otherwise serve this setting — not by the orchestrator itself, and so
  // it only takes effect on the next launch.
  heapSnapshotOnOom: false,
  lastProjectId: '',
  // Which Claude Code CLI version the sandbox image installs — not a
  // Configuration-modal field, same as lastProjectId above.
  // Resolved from npm's `latest` once, the first time an image is built
  // (Orchestrator#claudeCodeVersion), and thereafter changed only by an update
  // (Orchestrator#installClaudeCode: Configuration → Claude Code's Update
  // button, or the automatic update below): the CLI a task runs is a recorded
  // choice, not whatever `latest` happened to be the last time something
  // rebuilt. Threaded into ensureImage() as the CLAUDE_CODE_VERSION build-arg,
  // which lands in the `npm install -g` step's own instruction text, so
  // podman's layer cache rebuilds that step when the pin changes and reuses it
  // when it hasn't. Empty means "not resolved yet": the build falls back to an
  // unpinned `latest` and the next one retries.
  claudeCodeVersion: '',
  // The Codex CLI version the sandbox image installs, resolved and updated the
  // same way as claudeCodeVersion above (Orchestrator#cliVersion), threaded into
  // ensureImage() as the CODEX_VERSION build-arg. Empty means not resolved yet.
  codexVersion: '',
  // Move the pin to npm's `latest` and rebuild the sandbox image as soon as the
  // periodic version check finds a newer release, instead of waiting for the
  // Update button to be pressed (Orchestrator#refreshClaudeUpdate). On by
  // default: a request's container runs whatever the image holds, and a stale
  // CLI is the one thing about the image the human would otherwise have to keep
  // checking on. Off keeps the pin where it is until the button is pressed.
  claudeAutoUpdate: true,
  // The same automatic-update switch for the Codex CLI, on by default like
  // Claude Code's above.
  codexAutoUpdate: true,
};

// The settings object every reader gets: DEFAULTS's own keys, typed by what each
// default is, plus whatever else is on disk. The open-ended part is what lets a
// settings key be added by the app in one release and read by an older
// orchestrator without either of them lying about the shape.
export type Settings = typeof DEFAULTS & Record<string, unknown>;

export function readSettings(settingsFile: string): Settings {
  let stored: Settings;
  try {
    stored = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) };
  } catch {
    stored = { ...DEFAULTS };
  }
  // An install made before the model/effort pickers dropped their "default"
  // entry has an empty string stored for whichever of the two the human left on
  // it. There is no such choice to make any more, so read it as the default
  // above rather than handing a reader an empty model to pass to `claude`.
  return {
    ...stored,
    model: stored.model || DEFAULTS.model,
    effort: stored.effort || DEFAULTS.effort,
  };
}

export function writeSettings(settingsFile: string, patch: Partial<Settings>): Settings {
  const next = { ...readSettings(settingsFile), ...patch };
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify(next, null, 2));
  return next;
}
