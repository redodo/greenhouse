import os from 'node:os';
import path from 'node:path';

const home = os.homedir();

export const config = {
  image: process.env.ADOPTION_IMAGE || 'adoption-agent:real',
  tokenFile: process.env.ADOPTION_TOKEN_FILE || path.join(home, '.adoption/oauth-token'),
  settingsFile: process.env.ADOPTION_SETTINGS_FILE || path.join(home, '.adoption/settings.json'),
  tasksRoot: process.env.ADOPTION_TASKS_ROOT || path.join(home, '.adoption/tasks'),
  dbPath: process.env.ADOPTION_DB || path.join(home, '.adoption/orchestrator.db'),
  maxConcurrent: Number(process.env.ADOPTION_MAX_CONCURRENT || 2),
  signalPollMs: Number(process.env.ADOPTION_SIGNAL_POLL_MS || 200),
  agentName: 'Adoption Agent',
  agentEmail: 'agent@adoption.local',
  protectedBranches: ['master', 'main', 'trunk'],
};
