import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { TOKEN_PREFIX } from './token.ts';
import type { Vendor } from './agent-session.ts';

// The credentials a request can run under ("accounts"), one per subscription.
// Each names the CLI it runs (its `vendor`) and holds that CLI's own credential.
// Stored as a JSON array at config.accountsFile (mode 600, it holds raw
// tokens). The pre-multi-account single token file (config.tokenFile) is
// migrated in on first load; see Orchestrator#loadAccounts.
//
// Three kinds, told apart by `type` (absent = a Claude setup-token, the kind
// that predates the field):
//
//   setup-token (Claude, the default): { id, label, token, savedAt }
//    , a labelled `claude setup-token`, inference-only, the kind a Claude task
//       runs under.
//   login (Claude, usage only): { id, label, type:'login', accessToken,
//       refreshToken, expiresAt, scopes, clientId, savedAt }
//    , a full `claude auth login`, carries `user:profile` so the usage widget
//       can show real numbers; never runs a task (its broader scope has no
//       business inside a sandboxed container).
//   codex (Codex, the credential a Codex task runs under): { id, label,
//       type:'codex', vendor:'codex', accessToken, refreshToken, accountId,
//       planType, expiresAt, savedAt }
//    , the ChatGPT subscription login. The refresh token stays here on the
//       host; only short-lived access tokens ever enter a container
//       (codex-auth.ts, codex-session.ts).
//
// Any account may additionally carry `default: true` (the runnable account a
// request runs under when it names none), and `defaultModel`/`defaultEffort`
// (what the request form pre-fills for that account's vendor).

type Defaults = { defaultModel?: string; defaultEffort?: string };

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

// The kinds a task can actually run under: a Claude setup-token, or a Codex
// login (which IS the credential a Codex task authenticates with). A Claude
// `login` account is usage-only and never runs a task.
export function isRunnable(a: Account): a is ClaudeSetupTokenAccount | CodexLoginAccount {
  return (a.type || 'setup-token') === 'setup-token' || a.type === 'codex';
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
