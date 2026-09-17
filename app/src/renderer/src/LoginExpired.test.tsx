// A request that failed because its account's refresh token no longer works.
// Retry alone cannot fix that: the credential has to be replaced first, in
// Configuration's Accounts section, so the banner that reports the failure
// offers a way there. Any other failure keeps the banner it always had, since
// Configuration has nothing to do with it.
//
// Where the human is sent from the other two places that say the same thing is
// pinned beside those components: UsageBars.test.tsx for the status bar's usage
// popover, ClaudeLogin.test.tsx for the account row itself.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RequestDetail from './RequestDetail';
import { isLoginExpired } from './accounts';
import { makeConfig, makeProject, makeReview, makeTask } from './test-fixtures';

function installApi(): Record<string, any> {
  const api: Record<string, any> = {
    getReview: vi.fn().mockResolvedValue(makeReview()),
    getConversation: vi.fn().mockResolvedValue({ messages: [], previews: [], widgets: [], suggestions: [] }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
    getConfig: vi.fn().mockResolvedValue(makeConfig()),
    getProject: vi.fn().mockResolvedValue(makeProject()),
    listSideQuestions: vi.fn().mockResolvedValue([]),
    listBranches: vi.fn().mockResolvedValue([]),
    openConfigWindow: vi.fn(),
    onEvent: vi.fn(() => () => {}),
  };
  (window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (target, prop: string) => (target[prop] ??= vi.fn().mockResolvedValue(undefined)),
  });
  return api;
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  (globalThis as any).IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});
afterEach(() => {
  cleanup();
  delete (window as any).api;
});

describe('isLoginExpired', () => {
  it('matches what either vendor reports for a refresh token that stopped working', () => {
    expect(isLoginExpired('login expired — sign in again')).toBe(true);
    expect(isLoginExpired('Codex login expired; sign in again')).toBe(true);
  });

  it('matches the same failure however the orchestrator wrapped it', () => {
    // A refresh that fails while the session is being spawned arrives as
    // `String(e)` on the thrown Error; one that fails mid-turn arrives as the
    // turn's own "agent error:" prefix. Both keep the message's own last words,
    // which is why those are what this matches on.
    expect(isLoginExpired('Error: login expired — sign in again')).toBe(true);
    expect(isLoginExpired('agent error: login expired — sign in again')).toBe(true);
  });

  it('does not match a failure Configuration cannot fix', () => {
    expect(isLoginExpired('usage fetch failed: HTTP 500')).toBe(false);
    expect(isLoginExpired('container exited with code 1')).toBe(false);
    expect(isLoginExpired(null)).toBe(false);
  });
});

describe('a request that failed on an expired login', () => {
  const failed = (error: string) =>
    makeTask({ id: 'r1', lifecycle: 'FAILED', title: 'Retry a truncated signal line', error });

  it('offers Accounts beside Retry, and opens it', async () => {
    const api = installApi();
    render(<RequestDetail task={failed('Error: login expired — sign in again')} />);

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open Accounts' }));
    expect(api.openConfigWindow).toHaveBeenCalled();
  });

  it('leaves any other failure with Retry alone', async () => {
    installApi();
    render(<RequestDetail task={failed('container exited with code 137')} />);

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open Accounts' })).toBeNull();
  });
});
