import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { TOKEN_PREFIX } from './token.ts';
import type { Vendor } from './agent-session.ts';

// Subscription credentials stored in config.accountsFile (mode 600).
// Claude full logins authenticate both requests and usage polling. Codex logins
// authenticate Codex requests. Refresh tokens stay on the host; each CLI gets
// access tokens only. Legacy setup-token records remain readable for removal.
// The default account and per-account model/effort choices apply to both CLIs.

type Defaults = { defaultModel?: string; defaultEffort?: string };

// @deprecated 2026-09-07, inference-only accounts are unsupported. Safe to remove once stored setup-token records no longer need to be displayed for removal.
export type ClaudeSetupTokenAccount = {
  id: string;
  label?: string;
  type?: 'setup-token';
  token: string;
  savedAt?: number;
  default?: boolean;
} & Defaults;

export type ClaudeLoginAccount = {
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
} & Defaults;

export type CodexLoginAccount = {
  id: string;
  label?: string;
  type: 'codex';
  accessToken: string;
  refreshToken: string;
  accountId: string;
  planType?: string | null;
  expiresAt: number;
  savedAt?: number;
  default?: boolean;
} & Defaults;

export type Account = ClaudeSetupTokenAccount | ClaudeLoginAccount | CodexLoginAccount;

// Which CLI an account runs. Its `type` says: a `codex` account runs Codex,
// every other kind (a Claude setup-token or full login, including the ones that
// predate the field) runs Claude.
export function accountVendor(a: Account): Vendor {
  return a.type === 'codex' ? 'codex' : 'claude';
}

// What the UI is told about an account: never a raw credential. Each vendor's
// own facts, plus the fields common to all, the vendor, whether it is the
// default, and its per-account model/effort defaults.
type PublicCommon = {
  id: string;
  label: string;
  vendor: Vendor;
  isDefault: boolean;
  present: true;
  savedAt: number | undefined;
  defaultModel: string | null;
  defaultEffort: string | null;
};

export type PublicAccount =
  | (PublicCommon & { type: 'login'; scopes: string[] })
  | (PublicCommon & { type: 'codex'; planType: string | null })
  | (PublicCommon & { type: 'setup-token'; validPrefix: boolean; prefix: string; length: number });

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

// Only full logins can run requests. Legacy tokens can still be removed in UI.
export function isRunnable(a: Account): a is ClaudeLoginAccount | CodexLoginAccount {
  return a.type === 'login' || a.type === 'codex';
}

// Sign an existing account in again: give `previous` the credentials of `next`
// while keeping what belongs to the account rather than to the credential, which
// is the id every task stores, the default flag, and the per-account model and
// effort choices. (`next` carries the label, which the caller resolves from what
// was typed, falling back to the label already there.)
//
// The record is rewritten rather than swapped for a fresh object because
// Orchestrator#spawnAgentSession hands this object to a running session's
// refresh closure, which has to see the new credential. The old keys are
// deleted first because the record can change shape: a legacy setup-token
// account signed in again becomes a full login and must not keep its `token`.
export function reissueAccount<T extends Account>(previous: Account, next: T): T {
  const kept = {
    id: previous.id,
    default: previous.default,
    defaultModel: previous.defaultModel,
    defaultEffort: previous.defaultEffort,
  };
  for (const key of Object.keys(previous)) delete (previous as unknown as Record<string, unknown>)[key];
  return Object.assign(previous, next, kept) as T;
}

// Which runnable account a task gets when it names none: the one marked default,
// else, including when that account has since been removed, the first runnable
// one. Null when there are none.
export function defaultAccountId(accounts: Account[]): string | null {
  const runnable = accounts.filter(isRunnable);
  return (runnable.find((a) => a.default) || runnable[0])?.id ?? null;
}

export function publicAccount(a: Account, defaultId: string | null = null): PublicAccount {
  const common: PublicCommon = {
    id: a.id,
    label: a.label || 'Untitled',
    vendor: accountVendor(a),
    isDefault: a.id === defaultId,
    present: true,
    savedAt: a.savedAt,
    defaultModel: a.defaultModel ?? null,
    defaultEffort: a.defaultEffort ?? null,
  };
  if (a.type === 'login') return { ...common, type: 'login', scopes: a.scopes || [] };
  if (a.type === 'codex') return { ...common, type: 'codex', planType: a.planType ?? null };
  const raw = a.token || '';
  return {
    ...common,
    type: 'setup-token',
    validPrefix: raw.startsWith(TOKEN_PREFIX),
    prefix: raw.slice(0, 14),
    length: raw.length,
  };
}
