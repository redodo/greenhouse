import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import ReviewView from './ReviewView';
import { makeComment, makeFile, makeReviewOf, makeThread } from './test-fixtures';

// A range thread marks every line it covers with an accent bar in the gutter.
// The end line is where the thread card hangs, but the *line* is still part of
// the range, so it gets the marker too — leaving it out read as an off-by-one.
function installApi() {
  const file = makeFile({
    hunks: [
      {
        oldStart: 1,
        oldCount: 4,
        newStart: 1,
        newCount: 4,
        header: 'fn demo',
        lines: [
          { type: 'context', oldNo: 1, newNo: 1, text: 'const a = 1;' },
          { type: 'context', oldNo: 2, newNo: 2, text: 'const b = 2;' },
          { type: 'context', oldNo: 3, newNo: 3, text: 'const c = 3;' },
          { type: 'context', oldNo: 4, newNo: 4, text: 'const d = 4;' },
        ],
      },
    ],
  });
  const api = {
    getReview: vi.fn().mockResolvedValue(
      makeReviewOf([file], {
        threads: [
          makeThread({
            id: 'range1',
            anchor_start_line: 2,
            anchor_line: 3,
            display_line: 3,
            comments: [makeComment({ id: 'c-range', body: 'covers two lines' })],
          }),
        ],
      }),
    ),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    // A range thread with no snippet of its own reads the lines from the tree
    // (thread-code.tsx). Without this the effect throws `undefined.then` out of
    // the render, which vitest reports against whichever test is running when it
    // lands — a flake in this file rather than an error in it.
    readSourceFile: vi.fn().mockResolvedValue({ path: 'src/foo.ts', fromLine: 1, lines: [], totalLines: 4 }),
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

describe('range thread gutter marker', () => {
  beforeEach(() => {
    installApi();
    installDomStubs();
  });

  it('marks every line of the range, its end line included', async () => {
    render(
      <ReviewView
        source={{ kind: 'task', taskId: 't1' }}
        tab="files"
        view="ALL"
        setView={() => {}}
        onOpenCommit={() => {}}
      />,
    );
    await screen.findByText('covers two lines');

    const marked = [...document.querySelectorAll('tr.row')].map((r) => ({
      line: r.querySelectorAll('td.ln')[1]?.textContent,
      marked: r.classList.contains('thr-range'),
    }));
    expect(marked).toEqual([
      { line: '1', marked: false },
      { line: '2', marked: true },
      { line: '3', marked: true },
      { line: '4', marked: false },
    ]);
  });
});
