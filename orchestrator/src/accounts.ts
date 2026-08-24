import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { TOKEN_PREFIX } from './token.ts';

// Multiple Claude subscriptions ("accounts"), each either a labelled
// long-lived setup-token or a labelled full-login OAuth credential (see
// claude-usage.ts). Stored as a JSON array at config.accountsFile (mode 600 — it
// holds raw tokens, like the single-token file it supersedes). The
// pre-multi-account single token file (config.tokenFile) is migrated in on
// first load; see Orchestrator#loadAccounts.
//
// Shape on disk:
//   setup-token (default when `type` is absent — every account predates the
//   `type` field): { id, label, token, savedAt }
//   login (from Orchestrator#beginLogin):
//   { id, label, type: 'login', accessToken, refreshToken, expiresAt, scopes,
//     clientId, savedAt }
// Either kind may additionally carry `default: true` — the setup-token account
// tasks run under when they don't name one (see defaultAccountId).
// A login account is never baked into a task's sandboxed container (see
// Orchestrator#tokenForTask) — only ever used host-side to fetch usage data,
// to keep its broader-than-inference scope's blast radius down to this
// process alone.

// One account as it sits on disk. The two kinds are told apart by `type`, which
// is absent on every setup-token account written before the field existed —
// hence the optional literal rather than a required one.
export type SetupTokenAccount = {
  id: string;
  label?: string;
  type?: 'setup-token';
  token: string;
  savedAt?: number;
  default?: boolean;
};

export type LoginAccount = {
  id: string;
  label?: string;
  type: 'login';
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes?: string[];
  clientId?: string;
  savedAt?: number;
  default?: boolean;
};

export type Account = SetupTokenAccount | LoginAccount;

// What the UI is told about an account: never a raw credential. The two arms
// carry what is knowable about each kind — a login has scopes, a setup token has
// the shape checks token.ts's tokenStatus reports.
export type PublicAccount =
  | {
      id: string;
      label: string;
      type: 'login';
      isDefault: boolean;
      present: true;
      scopes: string[];
      savedAt: number | undefined;
    }
  | {
      id: string;
      label: string;
      type: 'setup-token';
      isDefault: boolean;
      present: true;
      validPrefix: boolean;
      prefix: string;
      length: number;
      savedAt: number | undefined;
    };

export function readAccounts(file: string): Account[] {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export function writeAccounts(file: string, accounts: Account[]) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(accounts, null, 2), { mode: 0o600 });
}

export function newAccountId(): string {
  return randomUUID().slice(0, 8);
}

// A setup-token account is the only kind a task can run under (a 'login'
// account's broader scope has no business inside a sandboxed container — see
// Orchestrator#tokenForTask).
export function isRunnable(a: Account): a is SetupTokenAccount {
  return (a.type || 'setup-token') === 'setup-token';
}

// Which runnable account a task gets when it names none: the one the human
// marked default (Configuration → Claude login), else — including when that
// account has since been removed — the first runnable one, which is what the
// default was implicitly before it could be picked. Null when there are none.
export function defaultAccountId(accounts: Account[]): string | null {
  const runnable = accounts.filter(isRunnable);
  return (runnable.find((a) => a.default) || runnable[0])?.id ?? null;
}

// Public view of one account for the UI/config: same present/shape/savedAt
// fields as token.ts's tokenStatus, plus id+label+type, but never a raw
// token/accessToken/refreshToken. `defaultId` is defaultAccountId() over the
// whole list, so each account can say whether it's the one.
export function publicAccount(a: Account, defaultId: string | null = null): PublicAccount {
  const isDefault = a.id === defaultId;
  if (a.type === 'login') {
    return {
      id: a.id,
      label: a.label || 'Untitled',
      type: 'login',
      isDefault,
      present: true,
      scopes: a.scopes || [],
      savedAt: a.savedAt,
    };
  }
  const raw = a.token || '';
  return {
    id: a.id,
    label: a.label || 'Untitled',
    type: 'setup-token',
    isDefault,
    present: true,
    validPrefix: raw.startsWith(TOKEN_PREFIX),
    prefix: raw.slice(0, 14),
    length: raw.length,
    savedAt: a.savedAt,
  };
}
