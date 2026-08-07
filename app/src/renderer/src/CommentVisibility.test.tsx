import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import { makeComment, makeFile, makeReviewOf, makeThread } from './test-fixtures';

// The review bar's comment switch is a view filter over submitted threads. The
// composer ("provisional" comment) is deliberately outside it, which is the
// last case here.
function installApi() {
  const file = makeFile({
    hunks: [
      {
        oldStart: 1,
        oldCount: 2,
        newStart: 1,
        newCount: 2,
        header: 'fn demo',
        lines: [
          { type: 'context', oldNo: 1, newNo: 1, text: 'const a = 1;' },
          { type: 'add', oldNo: null, newNo: 2, text: 'const b = 2;' },
        ],
      },
    ],
  });
  const api = {
    getReview: vi.fn().mockResolvedValue(
      makeReviewOf([file], {
        threads: [
          makeThread({
            id: 'open1',
            anchor_line: 1,
            display_line: 1,
            comments: [makeComment({ id: 'c-open', body: 'still open here' })],
          }),
          makeThread({
            id: 'done1',
            anchor_line: 2,
            display_line: 2,
            status: 'resolved',
            comments: [makeComment({ id: 'c-done', body: 'already handled' })],
          }),
        ],
      }),
    ),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    saveSettings: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function installDomStubs() {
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

describe('comment visibility switch', () => {
  beforeEach(() => {
    installApi();
    installDomStubs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function renderFilesTab() {
    render(
      <ReviewView
        source={{ kind: 'task', taskId: 't1' }}
        tab="files"
        view="ALL"
        setView={() => {}}
        onOpenCommit={() => {}}
      />,
    );
    await screen.findByText('src/foo.ts');
  }

  it('drops resolved threads, then all of them, and comes back', async () => {
    const user = userEvent.setup();
    await renderFilesTab();

    const all = screen.getByRole('tab', { name: 'Show all comments' });
    const unresolved = screen.getByRole('tab', { name: 'Only unresolved comments' });
    const none = screen.getByRole('tab', { name: 'Hide all comments' });
    expect(all.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('still open here')).toBeTruthy();
    expect(screen.getByText('Show resolved')).toBeTruthy();

    await user.click(unresolved);
    expect(unresolved.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('still open here')).toBeTruthy();
    expect(screen.queryByText('Show resolved')).toBeNull();

    await user.click(none);
    expect(screen.queryByText('still open here')).toBeNull();
    expect(screen.queryByText('Show resolved')).toBeNull();

    await user.click(all);
    expect(screen.getByText('still open here')).toBeTruthy();
    expect(screen.getByText('Show resolved')).toBeTruthy();
  });

  it('still opens a composer on a selected line while all comments are hidden', async () => {
    const user = userEvent.setup();
    await renderFilesTab();

    await user.click(screen.getByRole('tab', { name: 'Hide all comments' }));
    expect(document.querySelector('.composer')).toBeNull();

    const add = screen.getAllByTitle('Comment on this line — drag to select a range')[1];
    await user.click(add);
    expect(document.querySelector('.composer')).toBeTruthy();
  });
});
