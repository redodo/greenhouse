import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import ReviewView from './ReviewView';
import type { DiffFile } from './env';
import { makeReviewOf } from './test-fixtures';

function makeFile(path: string): DiffFile {
  return {
    path,
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 1,
        oldCount: 1,
        newStart: 1,
        newCount: 1,
        header: '',
        lines: [{ type: 'context', oldNo: 1, newNo: 1, text: 'x' }],
      },
    ],
  };
}

// Deliberately NOT in tree order (dirs-first, alphabetical): this mimics raw
// git diff output, which orders paths lexicographically without grouping
// directories ahead of same-level files.
const RAW_ORDER = ['zeta.ts', 'src/b/two.ts', 'apple.ts', 'src/a/one.ts', 'src/a/zero.ts'];
const TREE_ORDER = ['src/a/one.ts', 'src/a/zero.ts', 'src/b/two.ts', 'apple.ts', 'zeta.ts'];

function installApi() {
  const api = {
    getReview: vi.fn().mockResolvedValue(makeReviewOf(RAW_ORDER.map(makeFile))),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    setFileViewed: vi.fn(),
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

describe('diff section order matches the file-tree order', () => {
  beforeEach(() => {
    installApi();
    installDomStubs();
  });
  // No teardown of the stubs on purpose, here and in every other file that
  // renders the review: see the note at the end of test/setup.ts.

  it('renders FileDiff sections in the same directories-first, alphabetical order as the sidebar tree', async () => {
    const { container } = render(
      <div className="detail">
        <ReviewView source={{ kind: 'task', taskId: "t1" }} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
      </div>,
    );
    await screen.findByText('one.ts');

    const renderedOrder = Array.from(container.querySelectorAll('.diff .file')).map(
      (el) => el.id.replace(/^file:/, ''),
    );
    expect(renderedOrder).toEqual(TREE_ORDER);

    const sidebarOrder = Array.from(container.querySelectorAll('.file-rail .tree-file')).map(
      (el) => el.getAttribute('title') ?? '',
    );
    expect(sidebarOrder).toEqual(TREE_ORDER);
  });
});
