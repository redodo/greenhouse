// Comments anchored coarser than a line (design/review-view.md §2): a whole
// file (anchor_line null) renders under the file header and collapses with the
// file; a whole commit (anchor_file null too) renders on the two surfaces that
// show a commit as a thing in itself — its row in the Commits tab and the
// commit header above a commit-scoped diff in Files changed. What's pinned here
// is that each lands on its own surface and *only* there — a coarse anchor read
// as a line would key on line `null` and either vanish or land on line 0.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import type { Review } from './env';
import { makeComment, makeCommit, makeFile, makeReviewOf, makeThread } from './test-fixtures';

const FILE_THREAD = makeThread({
  id: 'thFile',
  anchor_file: 'src/foo.ts',
  anchor_line: null,
  display_line: null,
  submitted: 1,
  comments: [makeComment({ id: 'cf', author: 'agent', body: 'this whole file is generated' })],
});

const COMMIT_THREAD = makeThread({
  id: 'thCommit',
  anchor_file: null,
  anchor_line: null,
  display_line: null,
  submitted: 1,
  comments: [makeComment({ id: 'cc', author: 'agent', body: 'mechanical half of the rename' })],
});

const LINE_THREAD = makeThread({
  id: 'thLine',
  anchor_file: 'src/foo.ts',
  anchor_line: 1,
  display_line: 1,
  comments: [makeComment({ id: 'cl', body: 'nit: name this' })],
});

function installApi(review: Review) {
  const api = {
    getReview: vi.fn().mockResolvedValue(review),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    addComment: vi.fn().mockResolvedValue('new'),
    setFileViewed: vi.fn(),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    getDiff: vi.fn(async (_source: unknown, ref: string) => ({ ref, files: [makeFile()] })),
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

const renderReview = (tab: 'files' | 'commits' = 'files', view = 'ALL') =>
  render(
    <div className="detail">
      <ReviewView source={{ kind: 'task', taskId: "t1" }} tab={tab} view={view} setView={() => {}} onOpenCommit={() => {}} />
    </div>,
  );

const fileEl = () => screen.getByText('src/foo.ts').closest('.file') as HTMLElement;

describe('file- and commit-level comments', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    localStorage.clear();
  });

  it('renders a file-level thread under the file header, and collapses it with the file', async () => {
    const user = userEvent.setup();
    installApi(makeReviewOf([makeFile()], { threads: [FILE_THREAD, LINE_THREAD] }));
    renderReview();
    await screen.findByText('src/foo.ts');

    const fileThreads = fileEl().querySelector('.file-threads') as HTMLElement;
    expect(fileThreads.textContent).toContain('this whole file is generated');
    expect(fileThreads.textContent).toContain('whole file');
    // The line thread is still on its line, not folded in with the file's own.
    expect(fileThreads.textContent).not.toContain('nit: name this');
    expect(fileEl().querySelector('.thread-row')?.textContent).toContain('nit: name this');

    await user.click(fileEl().querySelector('.collapse-toggle') as HTMLElement);
    expect(fileEl().querySelector('.file-threads')).toBeNull();
  });

  it('anchors a comment from the file header to the file, with no line', async () => {
    const user = userEvent.setup();
    const api = installApi(makeReviewOf([makeFile()], {}));
    renderReview();
    await screen.findByText('src/foo.ts');

    await user.click(fileEl().querySelector('.file-comment') as HTMLElement);
    const composer = fileEl().querySelector('.composer') as HTMLElement;
    // Deliberately free of 'd'/'f': jsdom leaves `isContentEditable` false on a
    // contenteditable div, so the review's bare-letter shortcuts (layout, file
    // tree) fire while "typing" here in a way they never do in Chromium.
    await user.type(composer.querySelector('[contenteditable], textarea') as HTMLElement, 'auto-gen');
    await user.click(screen.getByText('Comment on this file'));

    expect(api.addComment).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 't1', file: 'src/foo.ts', line: undefined, startLine: undefined }),
    );
  });

  it('renders a commit-level thread in the Commits tab, and comments there carry no file', async () => {
    const user = userEvent.setup();
    const api = installApi(
      makeReviewOf([makeFile()], { threads: [COMMIT_THREAD], commits: [makeCommit()] }),
    );
    renderReview('commits');
    const row = (await screen.findByText('app: do a thing')).closest('.commit-entry') as HTMLElement;
    expect(row.querySelector('.commit-threads')?.textContent).toContain('mechanical half of the rename');
    expect(row.textContent).toContain('whole commit');

    await user.click(row.querySelector('.cr-comment') as HTMLElement);
    const composer = row.querySelector('.composer') as HTMLElement;
    await user.type(composer.querySelector('[contenteditable], textarea') as HTMLElement, 'why?');
    await user.click(screen.getByText('Add comment'));

    expect(api.addComment).toHaveBeenCalledWith({
      taskId: 't1',
      side: 'RIGHT',
      body: 'why?',
      commit: 'deadbeef',
    });
  });

  it('renders a commit-level thread in the commit header of Files changed, and comments there carry no file', async () => {
    const user = userEvent.setup();
    const api = installApi(
      makeReviewOf([makeFile()], { threads: [COMMIT_THREAD], commits: [makeCommit()] }),
    );
    renderReview('files', 'deadbeef');
    const header = (await screen.findByText('app: do a thing')).closest('.commit-head-card') as HTMLElement;
    expect(header.querySelector('.commit-threads')?.textContent).toContain('mechanical half of the rename');

    await user.click(header.querySelector('.cr-comment') as HTMLElement);
    const composer = header.querySelector('.composer') as HTMLElement;
    await user.type(composer.querySelector('[contenteditable], textarea') as HTMLElement, 'why?');
    await user.click(screen.getByText('Add comment'));

    expect(api.addComment).toHaveBeenCalledWith({
      taskId: 't1',
      side: 'RIGHT',
      body: 'why?',
      commit: 'deadbeef',
    });
  });

  it('keeps a commit-level thread out of the whole-branch diff entirely', async () => {
    installApi(makeReviewOf([makeFile()], { threads: [COMMIT_THREAD] }));
    renderReview();
    await screen.findByText('src/foo.ts');
    expect(document.body.textContent).not.toContain('mechanical half of the rename');
  });
});
