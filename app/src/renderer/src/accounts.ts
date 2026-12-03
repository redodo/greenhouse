import { useEffect, useState } from 'react';
import type { Account, Config, ModelChoice } from './env';

// The account a request runs under when it doesn't name one. The orchestrator
// decides (accounts.ts's defaultAccountId) and flags it; the `?? accounts[0]`
// is the same fallback it uses, kept here for a list from an older server that
// doesn't send the flag yet.
export function defaultAccount(accounts: Account[]): Account | undefined {
  return accounts.find((a) => a.isDefault) ?? accounts[0];
}

// " (Work)" for the account picker's "Default" button, naming which account
// that resolves to right now; empty when the list is.
export function defaultAccountSuffix(accounts: Account[]): string {
  const a = defaultAccount(accounts);
  return a ? ` (${a.label})` : '';
}

// Whether a usage error means the account's refresh token no longer works, so
// the only fix is signing that account in again. Both refresh paths report it
// with a message ending in those words: orchestrator/src/claude-usage.ts throws
// "login expired — sign in again" and codex-auth.ts throws "Codex login
// expired; sign in again". Usage polling is what runs into them, so an
// account's usage entry is where the renderer finds out. Matched so that the
// usage popover can offer a way in and Configuration → Accounts can mark the row
// that needs one, without every other failure (an unreachable network, an HTTP
// 500) getting the same treatment.
export function isLoginExpired(error: string | null | undefined): boolean {
  return !!error && error.endsWith('sign in again');
}

// Whether the human has an account choice to make at all. With one account
// configured (or none), every request runs under it whatever the picker says,
// so the picker and the request header's "account: X" badge are noise; both
// appear only once a second account exists.
export function hasAccountChoice(accounts: Account[]): boolean {
  return accounts.length > 1;
}

// The CLI a request runs given the account it named (the default account's when
// none is named). Its vendor decides which model/effort options the form shows.
export function vendorForAccount(accounts: Account[], accountId: string): 'claude' | 'codex' {
  const acc = accounts.find((a) => a.id === accountId) ?? defaultAccount(accounts);
  return acc?.vendor ?? 'claude';
}

// The model choices a vendor offers, from getConfig's per-vendor `agents` table,
// falling back to the flat Claude lists an older server sends.
export function modelsForVendor(config: Config, vendor: 'claude' | 'codex'): ModelChoice[] {
  return (
    config.agents?.[vendor]?.models ??
    config.models.map((id) => ({ id, label: id, efforts: config.efforts, defaultEffort: 'medium' }))
  );
}

// The effort ladder the chosen model accepts (Codex's differs per model), else
// the vendor's whole set as a fallback.
export function effortsForModel(models: ModelChoice[], modelId: string): string[] {
  return models.find((m) => m.id === modelId)?.efforts ?? models[0]?.efforts ?? [];
}

// The advisors Claude Code accepts for each model alias the form offers. The
// CLI only enables an advisor whose rank in its model catalogue is at least the
// working model's, and runs with no advisor, saying so only in its debug log,
// when the pair is invalid; so the form lists only the valid ones. Ranks as of
// Claude Code 2.1.296: Haiku 4, Sonnet 6, Opus 7, Fable 9
// (design/advisor-spike.md §2). Update this when a new model changes the order.
// A model not listed here (an explicit model id) gets every advisor.
export const ADVISORS = ['sonnet', 'opus', 'fable'];
const ADVISORS_FOR_MODEL: Record<string, string[]> = {
  haiku: ['sonnet', 'opus', 'fable'],
  sonnet: ['sonnet', 'opus', 'fable'],
  opus: ['opus', 'fable'],
  'opus (fast mode)': ['opus', 'fable'],
  fable: ['fable'],
};

export function advisorsForModel(modelId: string): string[] {
  return ADVISORS_FOR_MODEL[modelId] ?? ADVISORS;
}

// The advisor shown in the dropdown for a model: the picked one while the
// model accepts it, else Opus where it can advise, else the first valid one.
export function advisorForModel(modelId: string, picked: string): string {
  const valid = advisorsForModel(modelId);
  if (valid.includes(picked)) return picked;
  return valid.includes('opus') ? 'opus' : valid[0];
}

// The model and effort to pre-fill for an account: its own per-account defaults
// first; then, for a Claude account, the global Configuration → Agent settings
// default (unchanged from before Codex); for a Codex account, the catalogue's
// default model and that model's default effort.
export function defaultsForAccount(
  config: Config,
  accounts: Account[],
  accountId: string,
): { model: string; effort: string } {
  return choiceForAccount(config, accounts, accountId);
}

// Use this result for both the controls and the submitted values. Stored
// defaults and earlier selections may no longer belong to the account's menu.
export function choiceForAccount(
  config: Config,
  accounts: Account[],
  accountId: string,
  model?: string,
  effort?: string,
): { model: string; effort: string } {
  const vendor = vendorForAccount(accounts, accountId);
  const models = modelsForVendor(config, vendor);
  const acc = accounts.find((a) => a.id === accountId) ?? defaultAccount(accounts);
  const candidates = [model, acc?.defaultModel, vendor === 'claude' ? config.settings.model : ''];
  const chosen = candidates.map((id) => models.find((m) => m.id === id)).find(Boolean) ?? models[0];
  const efforts = [effort, acc?.defaultEffort, vendor === 'claude' ? config.settings.effort : '', chosen?.defaultEffort];
  return {
    model: chosen?.id ?? '',
    effort: efforts.find((e) => e && chosen?.efforts.includes(e)) ?? chosen?.efforts[0] ?? '',
  };
}

// Request forms remain open while another window changes accounts or settings.
// Account events can arrive before the initial configuration read completes.
export function useRequestConfig(): Config | null {
  const [config, setConfig] = useState<Config | null>(null);
  useEffect(() => {
    let cancelled = false;
    let configUpdated = false;
    let accounts: Account[] | undefined;
    const unsubscribe = window.api.onEvent(({ name, data }) => {
      if (name === 'config:updated') {
        configUpdated = true;
        setConfig(data as Config);
      } else if (name === 'accounts:updated') {
        const runnable = (data as Account[]).filter((a) => a.type === 'login' || a.type === 'codex');
        accounts = runnable;
        setConfig((c) => c ? { ...c, accounts: runnable } : c);
      }
    });
    window.api.getConfig().then((c) => {
      if (!cancelled && !configUpdated) setConfig(accounts ? { ...c, accounts } : c);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);
  return config;
}
