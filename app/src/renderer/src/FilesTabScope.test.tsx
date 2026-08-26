// Clicking a commit scopes Files changed to that commit; clicking the Files
// changed *tab* means the whole diff again.
//
// Those two share one piece of state (the review's `view`: 'ALL' or a sha), and
// the tab used to leave whatever the last commit click had put there. So a human
// who opened a commit, went back to Conversation and then pressed Files changed
// got that commit's diff again under a tab whose count says how many files the
// branch changed — pinned here for the request view and the pull-request view,
// the two places that own that state.
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PrDetail from './PrDetail';
import RequestDetail from './RequestDetail';
import type { PullRequest } from './env';
import { makeCommit, makeConfig, makeFile, makeProject, makeReview } from './test-fixtures';

const commits = [makeCommit({ sha: 'aaa1111', shortSha: 'aaa1111', subject: 'app: first' })];

function pr(): PullRequest {
  return {
    number: 7,
    title: 'Rename two',
    state: 'OPEN',
    isDraft: false,
    createdAt: 0,
    updatedAt: 0,
    url: null,
    author: 'someone',
    headRefName: 'rename-two',
    headRefOid: 'head1',
    baseRefName: 'main',
    baseRefOid: 'base1',
    isCrossRepository: false,
    additions: 1,
    deletions: 1,
    changedFiles: 1,
  };
}

function installApi(over: Record<string, unknown> = {}): Record<string, any> {
  const api: Record<string, any> = {
    getReview: vi.fn().mockResolvedValue(makeReview({ diff: { files: [makeFile()] }, commits })),
    getDiff: vi.fn(async (_source: unknown, ref: string) => ({ ref, files: [makeFile()] })),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    getConversation: vi.fn().mockResolvedValue({ messages: [], previews: [], widgets: [], suggestions: [] }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
    getConfig: vi.fn().mockResolvedValue(makeConfig()),
    getProject: vi.fn().mockResolvedValue(makeProject()),
    listSideQuestions: vi.fn().mockResolvedValue([]),
    listBranches: vi.fn().mockResolvedValue([]),
    liveRevisionAvailability: vi.fn().mockResolvedValue({
      key: 'k',
      available: false,
      reason: 'no live revision',
      phase: 'idle',
    }),
    onEvent: vi.fn(() => () => {}),
    ...over,
  };
  (window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (target, prop: string) => (target[prop] ??= vi.fn().mockResolvedValue(undefined)),
  });
  return api;
}

beforeEach(() => {
  installApi();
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
  localStorage.clear();
  delete (window as any).api;
});

const tab = (label: RegExp): HTMLElement => {
  const found = [...document.querySelectorAll('.req-tab')].find((t) => label.test(t.textContent ?? ''));
  if (!found) throw new Error(`no tab matching ${label}`);
  return found as HTMLElement;
};

// The commit card only renders in the one-commit view, so it stands in for
// "this diff is scoped to a commit".
const scopedToCommit = (): boolean => !!document.querySelector('.commit-head-card');

it('a request’s Files changed tab shows the whole diff again after a commit', async () => {
  render(<RequestDetail task={makeReview().task} />);
  await waitFor(() => expect(document.querySelector('.req-tabs')).toBeTruthy());

  await userEvent.click(tab(/Commits/));
  await userEvent.click(await screen.findByTitle("View this commit's changes"));
  await waitFor(() => expect(scopedToCommit()).toBe(true));

  await userEvent.click(tab(/Conversation/));
  await userEvent.click(tab(/Files changed/));
  await waitFor(() => expect(document.querySelector('.diff')).toBeTruthy());
  expect(scopedToCommit()).toBe(false);
});

it('the request view keeps the commit while the human stays in its diff', async () => {
  render(<RequestDetail task={makeReview().task} />);
  await waitFor(() => expect(document.querySelector('.req-tabs')).toBeTruthy());

  await userEvent.click(tab(/Commits/));
  await userEvent.click(await screen.findByTitle("View this commit's changes"));
  await waitFor(() => expect(scopedToCommit()).toBe(true));
  // Nothing here says "show me everything": the commit's own Prev/Next and the
  // ← All changes button are how that view is left.
  expect(document.querySelector('.chc-all')).toBeTruthy();
  expect(scopedToCommit()).toBe(true);
});

it('a pull request’s Files changed tab does the same', async () => {
  installApi({ getReview: vi.fn().mockResolvedValue(makeReview({ task: null, pr: pr(), adopted: true, commits })) });
  render(<PrDetail project={makeProject()} number={7} />);
  await waitFor(() => expect(document.querySelector('.req-tabs')).toBeTruthy());

  await userEvent.click(tab(/Commits/));
  await userEvent.click(await screen.findByTitle("View this commit's changes"));
  await waitFor(() => expect(scopedToCommit()).toBe(true));

  await userEvent.click(tab(/Files changed/));
  await waitFor(() => expect(scopedToCommit()).toBe(false));
});
