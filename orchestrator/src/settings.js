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
  // Bumped by Orchestrator#updateClaudeCode (the sidebar's "Update Claude
  // Code" action) — not itself a Configuration-modal field, same as
  // lastProjectId/lastProjectPage above. Threaded into ensureImage() as a
  // podman.js build-arg so it can bust the Containerfile's npm-install layer
  // cache on demand; see podman.js's CACHE_LABELS_FMT comment.
  claudeCodeNonce: 0,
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
