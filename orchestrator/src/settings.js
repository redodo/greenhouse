import fs from 'node:fs';
import path from 'node:path';

// User-configurable app defaults (Configuration modal), persisted as a small
// JSON file — analogous to the token file, but for non-secret preferences.
const DEFAULTS = { baseDir: '', model: '', effort: '', maxConcurrent: '', inboxDensity: 'cozy' };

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
