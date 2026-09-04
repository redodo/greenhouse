import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PrList from './PrList';
import PrDetail from './PrDetail';
import Backdrop from './backdrop';
import { makeFile, makeProject, makeReview } from './test-fixtures';
import type { PullRequest } from './env';

// The GitHub PRs page. What's worth pinning is
// the read-only-ness and the honest failures: the list must say what `gh` said
// rather than spin, "Load more" must not silently truncate, and the PR view must
// offer Commits and Files changed and nothing else.

afterEach(cleanup);

function pr(over: Partial<PullRequest> = {}): PullRequest {
  return {
    number: 7,
    title: 'Rename two',
    state: 'OPEN',
    isDraft: false,
    createdAt: Date.parse('2026-07-01T10:00:00Z'),
    updatedAt: Date.parse('2026-07-02T10:00:00Z'),
    url: 'https://github.com/acme/widgets/pull/7',
    author: 'someone',
    headRefName: 'rename-two',
    headRefOid: 'head1',
    baseRefName: 'main',
    baseRefOid: 'base1',
    isCrossRepository: false,
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    ...over,
  };
}

function installApi(over: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    listProjectPrs: vi.fn().mockResolvedValue({ prs: [pr()], limit: 50, enabled: true, error: null }),
    savePrListScroll: vi.fn(),
    saveLastSelectedPr: vi.fn(),
    getReview: vi.fn().mockResolvedValue(makeReview({ task: null, pr: pr(), adopted: true })),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    getDiff: vi.fn().mockResolvedValue({ ref: 'ALL', files: [] }),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    openExternal: vi.fn(),
    onEvent: vi.fn(() => () => {}),
    // The PR header's Live Revision button (decision 6) — nothing to launch for
    // a project whose PR head commits no live-revision bundle.
    liveRevisionAvailability: vi.fn().mockResolvedValue({
      key: 'pr:p1:7',
      available: false,
      reason: 'this project commits no .greenhouse/live-revision/Containerfile',
      phase: 'idle',
    }),
    ...over,
  } as Record<string, ReturnType<typeof vi.fn>>;
  (window as unknown as { api: unknown }).api = api;
  return api;
}

// jsdom has neither observer the review view's layout uses; the diff itself isn't
// what these tests are about, so they're stubbed rather than emulated.
beforeEach(() => {
  installApi();
  Element.prototype.scrollIntoView = vi.fn();
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

it('groups by state in the order Draft > Open > Merged > Closed', async () => {
  installApi({
    listProjectPrs: vi.fn().mockResolvedValue({
      prs: [pr({ number: 2, state: 'DRAFT', title: 'A draft' }), pr({ number: 3, state: 'MERGED', title: 'Landed' }), pr({ number: 1, state: 'OPEN', title: 'In flight' })],
      limit: 50,
      enabled: true,
      error: null,
    }),
  });
  render(<PrList project={makeProject()} selected={null} onSelect={() => {}} />);
  await waitFor(() => expect(screen.getByText('A draft')).toBeTruthy());
  const headers = [...document.querySelectorAll('.task-group-header')].map((h) => h.textContent);
  // The sections present, in the asked-for order — Closed has no PRs here, and an
  // empty section isn't rendered at all.
  expect(headers).toEqual(['Draft', 'Open', 'Merged']);
});

it('says what gh said instead of spinning, and still lists what was cached', async () => {
  installApi({
    listProjectPrs: vi.fn().mockResolvedValue({
      prs: [pr({ title: 'Seen before' })],
      limit: 50,
      enabled: true,
      error: 'gh: To get started with GitHub CLI, please run: gh auth login',
    }),
  });
  render(<PrList project={makeProject()} selected={null} onSelect={() => {}} />);
  await waitFor(() => expect(screen.getByText(/gh auth login/)).toBeTruthy());
  // The error is shown *alongside* the cache, not instead of it.
  expect(screen.getByText('Seen before')).toBeTruthy();
});

it('j/k step the selection, except while an overlay holds the keyboard', async () => {
  installApi({
    listProjectPrs: vi
      .fn()
      .mockResolvedValue({ prs: [pr(), pr({ number: 8, title: 'Rename three' })], limit: 50, enabled: true, error: null }),
  });
  const onSelect = vi.fn();
  render(<PrList project={makeProject()} selected={7} onSelect={onSelect} />);
  await screen.findByText('Rename two');

  // Stepping the PR would swap out the review pane behind an open sheet or
  // lightbox, so the press belongs to the overlay.
  const overlay = render(
    <Backdrop className="modal-backdrop" onEscape={() => {}}>
      <div className="modal">over the review</div>
    </Backdrop>,
  );
  await userEvent.keyboard('j');
  expect(onSelect).not.toHaveBeenCalled();

  overlay.unmount();
  await userEvent.keyboard('j');
  expect(onSelect).toHaveBeenCalledWith(8);
});

it('ctrl-click and middle-click open a PR in its own window, plain click selects', async () => {
  const api = installApi({ openPrWindow: vi.fn() });
  const onSelect = vi.fn();
  render(<PrList project={makeProject()} selected={null} onSelect={onSelect} />);
  const row = await screen.findByText('Rename two');
  fireEvent.click(row, { ctrlKey: true });
  expect(api.openPrWindow).toHaveBeenLastCalledWith('p1', 7);
  // No fireEvent.auxClick in this Testing Library — build the event by hand.
  fireEvent(row, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
  expect(api.openPrWindow).toHaveBeenCalledTimes(2);
  // Neither gesture moves the list's selection...
  expect(onSelect).not.toHaveBeenCalled();
  // ...and a plain click still does, without popping a window.
  await userEvent.click(row);
  expect(onSelect).toHaveBeenCalledWith(7);
  expect(api.openPrWindow).toHaveBeenCalledTimes(2);
});

it('right-clicking a PR row offers the two ways to open it, and nothing that writes', async () => {
  const api = installApi({ openPrWindow: vi.fn() });
  render(<PrList project={makeProject()} selected={null} onSelect={() => {}} />);
  const row = await screen.findByText('Rename two');
  fireEvent.contextMenu(row);
  const items = [...document.querySelectorAll('.ctx-menu-pop .mm-item')].map((i) => i.getAttribute('aria-label'));
  expect(items).toEqual(['Open in new window', 'Open on GitHub']);
  // The accelerators the request row's menu uses for the same two actions.
  await userEvent.keyboard('g');
  expect(api.openExternal).toHaveBeenCalledWith('https://github.com/acme/widgets/pull/7');
  fireEvent.contextMenu(row);
  await userEvent.keyboard('w');
  expect(api.openPrWindow).toHaveBeenCalledWith('p1', 7);
});

it('leaves out Open on GitHub for a PR gh reported without a URL', async () => {
  installApi({ listProjectPrs: vi.fn().mockResolvedValue({ prs: [pr({ url: null })], limit: 50, enabled: true, error: null }) });
  render(<PrList project={makeProject()} selected={null} onSelect={() => {}} />);
  fireEvent.contextMenu(await screen.findByText('Rename two'));
  const items = [...document.querySelectorAll('.ctx-menu-pop .mm-item')].map((i) => i.getAttribute('aria-label'));
  expect(items).toEqual(['Open in new window']);
});

it('offers Load more when the page came back full, asking for a longer one', async () => {
  const api = installApi({
    listProjectPrs: vi.fn().mockResolvedValue({
      prs: Array.from({ length: 50 }, (_, i) => pr({ number: i + 1, title: `PR ${i + 1}` })),
      limit: 50,
      enabled: true,
      error: null,
      hasMore: true,
    }),
  });
  render(<PrList project={makeProject()} selected={null} onSelect={() => {}} />);
  const more = await screen.findByRole('button', { name: /Load more/ });
  await userEvent.click(more);
  // gh has no cursor, so the next page is a bigger page (never a silent cap).
  expect(api.listProjectPrs).toHaveBeenLastCalledWith('p1', { limit: 100, refresh: true });
});

it('shows no Load more when the newest-first page came back short', async () => {
  render(<PrList project={makeProject()} selected={null} onSelect={() => {}} />);
  await waitFor(() => expect(screen.getByText('Rename two')).toBeTruthy());
  expect(screen.queryByRole('button', { name: /Load more/ })).toBeNull();
});

it('names its project in the popout window, where there is no sidebar to', async () => {
  const { rerender } = render(<PrDetail project={makeProject({ name: 'widgets' })} number={7} />);
  await waitFor(() => expect(screen.getByText('Rename two')).toBeTruthy());
  // On the page the sidebar header already says which project this is.
  expect(document.querySelector('.project-badge')).toBeNull();
  rerender(<PrDetail project={makeProject({ name: 'widgets' })} number={7} standalone />);
  expect(document.querySelector('.project-badge')?.textContent).toBe('widgets');
});

it('the PR view has Commits and Files changed, and nothing that writes', async () => {
  render(<PrDetail project={makeProject()} number={7} />);
  await waitFor(() => expect(screen.getByText('Rename two')).toBeTruthy());
  const tabs = [...document.querySelectorAll('.req-tab')].map((t) => t.textContent);
  expect(tabs.some((t) => t?.startsWith('Commits'))).toBe(true);
  expect(tabs.some((t) => t?.startsWith('Files changed'))).toBe(true);
  // Conversation and Checks are absent, not disabled — there is nothing behind them.
  expect(tabs.some((t) => t?.includes('Conversation'))).toBe(false);
  expect(tabs.some((t) => t?.includes('Checks'))).toBe(false);
  // And the review is read-only: no submit, no merge, no adopt.
  expect(screen.queryByRole('button', { name: /Submit review/i })).toBeNull();
  expect(screen.queryByRole('button', { name: /Merge/i })).toBeNull();
  expect(screen.queryByRole('button', { name: /Adopt/i })).toBeNull();
  // The header says whose PR it is and where it goes.
  expect(screen.getByText('#7')).toBeTruthy();
  expect(screen.getByText('by someone')).toBeTruthy();
  // Named twice: by the badge at rest and by the chip the compact header shows
  // in its place (HeaderChip.tsx; which one is visible is the stylesheet's).
  expect(screen.getAllByText('main ← rename-two').length).toBe(2);
});

it('ticks a PR file as viewed, with no reload event to bring the mark back', async () => {
  const viewedFiles: Record<string, string> = {};
  const api = installApi({
    // Mirrors the orchestrator's PR write: it persists, and deliberately emits
    // nothing (nothing else watches a PR). So the tick can only come from the
    // click itself — it used to only fold the file and leave the box empty.
    setFileViewed: vi.fn((_source: unknown, file: string, hash: string | null) => {
      if (hash) viewedFiles[file] = hash;
      else delete viewedFiles[file];
    }),
    getReview: vi.fn(async () =>
      makeReview({
        task: null,
        pr: pr(),
        adopted: true,
        diff: { files: [makeFile()] },
        viewedFiles: { ...viewedFiles },
      }),
    ),
  });
  render(<PrDetail project={makeProject()} number={7} />);
  const file = (await screen.findByText('src/foo.ts')).closest('.file') as HTMLElement;
  const box = file.querySelector('.viewed-toggle input') as HTMLInputElement;
  await userEvent.click(box);
  expect(api.setFileViewed).toHaveBeenCalledWith({ kind: 'pr', projectId: 'p1', number: 7 }, 'src/foo.ts', expect.any(String));
  expect(box.checked, 'the checkbox ticks').toBe(true);
  expect(file.classList.contains('viewed'), 'and the file reads as viewed').toBe(true);
});

// A PR's diff is the request review's, so its sticky layers — the review bar, a
// file header, a hunk's boundary row — stack under this header by reading the
// --head-h it measures onto the pane (styles.css). Without it they all pin at
// the scroller's top edge and disappear behind the header, which is exactly what
// this page used to do. jsdom lays nothing out, so the height is 0 and what's
// worth pinning is that the pane is measured at all — and that the spacer the
// shrink is compensated with is there to be sized.
it('measures its header above the tab’s own scroller', async () => {
  render(
    // The pane the header sits in: the review tab it heads scrolls in a box of
    // its own under it (.tab-body, tab-body.tsx), which the hook finds inside
    // this pane. App.tsx and PrWindow.tsx both wrap the pane in `.detail`.
    <div className="detail">
      <PrDetail project={makeProject()} number={7} />
    </div>,
  );
  await waitFor(() => expect(screen.getByText('Rename two')).toBeTruthy());
  // The header measured and sized its spacer (0px in jsdom, which lays nothing
  // out, but set rather than left blank), and the spacer is in the tab's box.
  const spacer = document.querySelector('.tab-body > .head-spacer') as HTMLElement | null;
  expect(spacer).toBeTruthy();
  expect(spacer!.style.height).not.toBe('');
  expect(document.querySelector('.detail-sticky .detail-head .detail-subhead')).toBeTruthy();
});

it('links out to the PR on GitHub rather than trying to be it', async () => {
  const api = installApi();
  render(<PrDetail project={makeProject()} number={7} />);
  const out = await screen.findByRole('button', { name: /Open on GitHub/ });
  await userEvent.click(out);
  expect(api.openExternal).toHaveBeenCalledWith('https://github.com/acme/widgets/pull/7');
});
