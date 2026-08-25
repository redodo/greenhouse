import { describe, expect, it } from 'vitest';
import type { Account } from './env';
import { defaultAccount, defaultAccountSuffix, hasAccountChoice } from './accounts';

function account(over: Partial<Account> & Pick<Account, 'id' | 'label'>): Account {
  return { type: 'setup-token', present: true, validPrefix: true, isDefault: false, ...over };
}

const work = account({ id: 'a1', label: 'Work' });
const personal = account({ id: 'a2', label: 'Personal', isDefault: true });

describe('defaultAccount', () => {
  it('prefers the flagged account', () => {
    expect(defaultAccount([work, personal])).toBe(personal);
  });

  it('falls back to the first for a server that sends no flag', () => {
    expect(defaultAccount([work, account({ id: 'a2', label: 'Personal' })])).toBe(work);
  });

  it('is undefined when nothing is configured', () => {
    expect(defaultAccount([])).toBeUndefined();
    expect(defaultAccountSuffix([])).toBe('');
  });
});

describe('hasAccountChoice', () => {
  it('is false with no account and with exactly one', () => {
    expect(hasAccountChoice([])).toBe(false);
    expect(hasAccountChoice([work])).toBe(false);
  });

  it('is true once a second account exists', () => {
    expect(hasAccountChoice([work, personal])).toBe(true);
  });
});
