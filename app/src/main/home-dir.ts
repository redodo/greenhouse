import fs from 'fs';
import os from 'os';
import path from 'path';

// Mirrors orchestrator/src/config.js's resolveHomeDir: read EVERYTHING from
// ~/.greenhouse if it exists, else EVERYTHING from ~/.adoption if that's what's
// there, else (fresh install) ~/.greenhouse — never a mix. Must resolve
// identically here, since the orchestrator is the process writing into the same
// directory we read attachments, settings and diagnostics out of.
export function resolveHomeDir(): string {
  const greenhouseDir = path.join(os.homedir(), '.greenhouse');
  if (fs.existsSync(greenhouseDir)) return greenhouseDir;
  const adoptionDir = path.join(os.homedir(), '.adoption');
  if (fs.existsSync(adoptionDir)) return adoptionDir;
  return greenhouseDir;
}
