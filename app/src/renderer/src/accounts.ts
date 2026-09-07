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
  const acc = accountId ? accounts.find((a) => a.id === accountId) : defaultAccount(accounts);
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

// The model and effort to pre-fill for an account: its own per-account defaults
// first; then, for a Claude account, the global Configuration → Agent settings
// default (unchanged from before Codex); for a Codex account, the catalogue's
// default model and that model's default effort.
export function defaultsForAccount(
  config: Config,
  accounts: Account[],
  accountId: string,
): { model: string; effort: string } {
  const vendor = vendorForAccount(accounts, accountId);
  const models = modelsForVendor(config, vendor);
  const acc = accountId ? accounts.find((a) => a.id === accountId) : defaultAccount(accounts);
  const model = acc?.defaultModel || (vendor === 'claude' ? config.settings.model : '') || models[0]?.id || '';
  const chosen = models.find((m) => m.id === model) || models[0];
  const effort = acc?.defaultEffort || (vendor === 'claude' ? config.settings.effort : '') || chosen?.defaultEffort || '';
  return { model, effort };
}
