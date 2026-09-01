// A request forked off a tip branch can force-apply to that branch as well as
// to base. Both halves matter: the extra option must be there when the request
// has a tip, and must be absent when it hasn't, since force-applying to a
// branch discards whatever is on it.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import { makeFile, makeReviewOf, makeTask } from './test-fixtures';

function installApi(tip: string | null) {
  const api = {
    getReview: vi
      .fn()
      .mockImplementation(async () => makeReviewOf([makeFile()], { task: makeTask({ tip }) })),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    setFileViewed: vi.fn(),
    mergeTask: vi.fn().mockResolvedValue(undefined),
    forceApplyTask: vi.fn().mockResolvedValue(undefined),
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

const openMergeMenu = async () => {
  await screen.findByText('src/foo.ts');
  // The caret's accessible name is its own glyph, so it is addressed by class.
  await userEvent.click(document.querySelector('.split-caret') as HTMLElement);
};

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

describe('force applying to a tip branch', () => {
  beforeEach(installDomStubs);
  afterEach(() => localStorage.clear());

  it('offers the tip only when the request was forked off one', async () => {
    installApi(null);
    renderReview();
    await openMergeMenu();
    expect(screen.getByRole('menuitem', { name: /Force apply to main/ })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /Force apply to feature\/x/ })).toBeNull();
  });

  it('overwrites the tip branch, not base, once confirmed', async () => {
    const api = installApi('feature/x');
    renderReview();
    await openMergeMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: /Force apply to feature\/x/ }));

    // Naming both branches in the question is the point of the second dialog:
    // this one leaves base where it is.
    const dialog = document.querySelector('.confirm') as HTMLElement;
    expect(dialog.textContent).toContain('feature/x');
    expect(dialog.textContent).toContain('main');
    expect(api.forceApplyTask, 'the menu item only asks').not.toHaveBeenCalled();

    await userEvent.click(confirmButton('Force apply'));
    await waitFor(() => expect(api.forceApplyTask).toHaveBeenCalledWith('t1', 'tip'));
  });

  it('still force-applies to base from the base option', async () => {
    const api = installApi('feature/x');
    renderReview();
    await openMergeMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: /Force apply to main/ }));
    await userEvent.click(confirmButton('Force apply'));
    await waitFor(() => expect(api.forceApplyTask).toHaveBeenCalledWith('t1', 'base'));
  });
});
