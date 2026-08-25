import type { Account } from './env';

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
