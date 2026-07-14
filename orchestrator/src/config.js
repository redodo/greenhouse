import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const home = os.homedir();

// This monorepo's own sandbox image lives in ../sandbox relative to this
// file; ADOPTION_IMAGE_DIR overrides it for deployments that vendor the
// Containerfile elsewhere. When neither resolves to a real directory,
// ensureImage() is skipped and the image is assumed to be pre-built.
const defaultImageDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sandbox');

export const config = {
  image: process.env.ADOPTION_IMAGE || 'adoption-agent:real',
  imageDir: process.env.ADOPTION_IMAGE_DIR || defaultImageDir,
  tokenFile: process.env.ADOPTION_TOKEN_FILE || path.join(home, '.adoption/oauth-token'),
  accountsFile: process.env.ADOPTION_ACCOUNTS_FILE || path.join(home, '.adoption/accounts.json'),
  settingsFile: process.env.ADOPTION_SETTINGS_FILE || path.join(home, '.adoption/settings.json'),
  tasksRoot: process.env.ADOPTION_TASKS_ROOT || path.join(home, '.adoption/tasks'),
  dbPath: process.env.ADOPTION_DB || path.join(home, '.adoption/orchestrator.db'),
  maxConcurrent: Number(process.env.ADOPTION_MAX_CONCURRENT || 2),
  signalPollMs: Number(process.env.ADOPTION_SIGNAL_POLL_MS || 200),
  agentName: 'Adoption Agent',
  agentEmail: 'agent@adoption.local',
  protectedBranches: ['master', 'main', 'trunk'],
};
