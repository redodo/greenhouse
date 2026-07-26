import fs from 'node:fs';
import path from 'node:path';

// User-configurable app defaults (Configuration modal), persisted as a small
// JSON file — analogous to the token file, but for non-secret preferences.
// lastProjectId/lastProjectPage also live here rather than a DB table: unlike
// scroll positions and last-open-task (which belong to a specific task/project
// row, see task.scroll_top / project.list_scroll / project.last_selected_task_id),
// "which project's nav-rail icon was last active" isn't any one row's data.
const DEFAULTS = {
  baseDir: '',
  model: '',
  effort: '',
  maxConcurrent: '',
  previewIdleTimeoutSec: '',
  diffLayout: 'unified',
  loadingIndicator: 'morph',
  theme: 'blue',
  mode: 'light',
  mainFont: '',
  monoFont: '',
  monoLigatures: true,
  devMode: false,
  lastProjectId: '',
  lastProjectPage: 'requests',
  // Which Claude Code CLI version the sandbox image installs — not a
  // Configuration-modal field, same as lastProjectId/lastProjectPage above.
  // Resolved from npm's `latest` once, the first time an image is built
  // (Orchestrator#claudeCodeVersion), and thereafter changed only by the
  // sidebar's "Update Claude Code" action (Orchestrator#updateClaudeCode): the
  // CLI a task runs is a recorded choice, not whatever `latest` happened to be
  // the last time something rebuilt. Threaded into ensureImage() as the
  // CLAUDE_CODE_VERSION build-arg and stamped on the image as a label, so the
  // layer cache keys on the version itself (podman.js's CACHE_LABELS_FMT).
  // Empty means "not resolved yet" — the build falls back to an unpinned
  // `latest` and the next one retries the resolve.
  claudeCodeVersion: '',
};

export function readSettings(settingsFile) {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    return { ...DEFAULTS, ...raw };
  } catch {
    return { ...DEFAULTS };
  }
}

export function writeSettings(settingsFile, patch) {
  const next = { ...readSettings(settingsFile), ...patch };
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify(next, null, 2));
  return next;
}
