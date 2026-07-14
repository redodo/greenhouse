import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { TOKEN_PREFIX } from './token.js';

// Multiple Claude subscriptions ("accounts"), each a labelled long-lived
// setup-token. Stored as a JSON array at ~/.adoption/accounts.json (mode 600 —
// it holds raw tokens, like the single-token file it supersedes). The
// pre-multi-account single token file (config.tokenFile) is migrated in on
// first load; see Orchestrator#loadAccounts.
//
// Shape on disk: [{ id, label, token, savedAt }].

export function readAccounts(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export function writeAccounts(file, accounts) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(accounts, null, 2), { mode: 0o600 });
}

export function newAccountId() {
  return randomUUID().slice(0, 8);
}

// Public view of one account for the UI/config: same present/shape/savedAt
// fields as token.js's tokenStatus, plus id+label, but never the raw token.
export function publicAccount(a) {
  const raw = a.token || '';
  return {
    id: a.id,
    label: a.label || 'Untitled',
    present: true,
    validPrefix: raw.startsWith(TOKEN_PREFIX),
    prefix: raw.slice(0, 14),
    length: raw.length,
    savedAt: a.savedAt,
  };
}
