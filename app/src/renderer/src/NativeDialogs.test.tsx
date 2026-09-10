// The app never opens a native dialog. Both halves of that are pinned here,
// because both are easy to regress by writing the one-liner the platform hands
// you (`confirm(...)`, `alert(...)`) instead of reaching for the app's own
// surfaces (confirm-dialog.tsx and action-error.tsx), which stay inside the
// window, style the destructive answer, and keep the rest of the UI usable.
//
// The comment-delete confirmation, which is where this started, has its own
// coverage in ThreadCard.test.tsx.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import { makeFile, makeReviewOf } from './test-fixtures';

function installApi(over: Record<string, unknown> = {}) {
  const api = {
    getReview: vi.fn().mockImplementation(async () => makeReviewOf([makeFile()])),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    setFileViewed: vi.fn(),
    mergeTask: vi.fn().mockResolvedValue(undefined),
    forceApplyTask: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function installDomStubs() {
  Element.prototype.scrollIntoView = vi.fn();
  (globalThis as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// The dialog's confirm button carries the same label as the bar button that
// opened it, so every click on it is scoped to the dialog.
const confirmButton = (name: string): HTMLElement =>
  within(document.querySelector('.confirm') as HTMLElement).getByRole('button', { name });

const renderReview = () =>
  render(
    <div className="detail">
      <ReviewView
        source={{ kind: 'task', taskId: 't1' }}
        tab="files"
        view="ALL"
        setView={() => {}}
        onOpenCommit={() => {}}
      />
    </div>,
  );

describe('integrating from the review', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('asks before merging in the app, never through a native modal', async () => {
    const nativeConfirm = vi.fn().mockReturnValue(true);
    vi.stubGlobal('confirm', nativeConfirm);
    const api = installApi();
    renderReview();
    await screen.findByText('src/foo.ts');

    await userEvent.click(screen.getByRole('button', { name: 'Merge to main' }));
    expect(nativeConfirm).not.toHaveBeenCalled();
    expect(api.mergeTask, 'the bar button only asks').not.toHaveBeenCalled();
    expect(document.querySelector('.confirm-backdrop')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Merge this work into main?' })).toBeTruthy();

    // Merging reviewed work is the expected path, so its confirm button is not
    // dressed as a destructive one (unlike Force apply's, below).
    expect(document.querySelector('.confirm-actions .primary')).toBeTruthy();
    expect(document.querySelector('.confirm-actions .danger')).toBeNull();
  });

  it('backs out of the merge on Cancel', async () => {
    const api = installApi();
    renderReview();
    await screen.findByText('src/foo.ts');

    await userEvent.click(screen.getByRole('button', { name: 'Merge to main' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.mergeTask).not.toHaveBeenCalled();
    expect(document.querySelector('.confirm-backdrop')).toBeNull();
  });

  it('merges once confirmed', async () => {
    const api = installApi();
    renderReview();
    await screen.findByText('src/foo.ts');

    await userEvent.click(screen.getByRole('button', { name: 'Merge to main' }));
    await userEvent.click(confirmButton('Merge to main'));
    await waitFor(() => expect(api.mergeTask).toHaveBeenCalledWith('t1'));
    await waitFor(() => expect(document.querySelector('.confirm-backdrop')).toBeNull());
  });

  it('reports a failed merge in the review, never through a native alert', async () => {
    const nativeAlert = vi.fn();
    vi.stubGlobal('alert', nativeAlert);
    installApi({ mergeTask: vi.fn().mockRejectedValue(new Error('base is not checked out cleanly')) });
    renderReview();
    await screen.findByText('src/foo.ts');

    await userEvent.click(screen.getByRole('button', { name: 'Merge to main' }));
    await userEvent.click(confirmButton('Merge to main'));

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain('Merge failed.');
    expect(banner.textContent).toContain('base is not checked out cleanly');
    expect(nativeAlert).not.toHaveBeenCalled();

    // And it can be put away again, unlike a native alert, which is gone the
    // moment it is answered whether it has been read or not.
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // The report is only better than an alert if it is read, and it lands at the
  // top of the scroller the action bar sticks to: merging from the bar after
  // scrolling into a long diff used to leave the banner thousands of pixels
  // above the viewport, so the failure looked like nothing having happened.
  // jsdom lays nothing out, so what is pinned here is that the card asks to be
  // scrolled to; `scroll-margin-top` in styles.css keeps the sticky bar off it.
  it('scrolls the failure report into view', async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this);
    });
    installApi({ mergeTask: vi.fn().mockRejectedValue(new Error('main is checked out in your repo')) });
    renderReview();
    await screen.findByText('src/foo.ts');

    await userEvent.click(screen.getByRole('button', { name: 'Merge to main' }));
    await userEvent.click(confirmButton('Merge to main'));

    const banner = await screen.findByRole('alert');
    expect(scrolled).toContain(banner);
  });
});
