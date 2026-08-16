// "Open in editor" on a file header. What's pinned is which tree each surface
// hands over — a review's own source in the diff, the Codebase tab's project +
// revision in its file view — since that is what decides whether the human lands
// on the file they were reading or on some other copy of it.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import CodebaseFileView from './CodebaseFileView';
import { makeFile, makeReviewOf } from './test-fixtures';
import type { DiffFile } from './env';

function installApi(files: DiffFile[]): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    getReview: vi.fn().mockResolvedValue(makeReviewOf(files)),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    listSideQuestions: vi.fn().mockResolvedValue([]),
    readCodebaseFile: vi
      .fn()
      .mockResolvedValue({ path: 'src/foo.ts', size: 13, truncated: false, binary: false, content: 'const a = 1;\n' }),
    openInEditor: vi.fn().mockResolvedValue(true),
  } as Record<string, ReturnType<typeof vi.fn>>;
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function installDomStubs(): void {
  Element.prototype.scrollTo = vi.fn();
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

describe('Open in editor', () => {
  beforeEach(() => installDomStubs());
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('opens a diff file out of the review it is being read in', async () => {
    const api = installApi([makeFile()]);
    render(
      <ReviewView
        source={{ kind: 'pr', projectId: 'p1', number: 7 }}
        tab="files"
        view="ALL"
        setView={() => {}}
        onOpenCommit={() => {}}
      />,
    );
    await screen.findByText('src/foo.ts');

    await userEvent.click(screen.getByRole('button', { name: 'Open in editor' }));
    expect(api.openInEditor).toHaveBeenCalledWith({ kind: 'pr', projectId: 'p1', number: 7 }, 'src/foo.ts', null);
  });

  it('has nothing to open for a deleted file', async () => {
    installApi([makeFile({ path: 'src/gone.ts', status: 'deleted' })]);
    render(
      <ReviewView
        source={{ kind: 'task', taskId: 't1' }}
        tab="files"
        view="ALL"
        setView={() => {}}
        onOpenCommit={() => {}}
      />,
    );
    await screen.findByText('src/gone.ts');
    expect(screen.getByRole('button', { name: 'Open in editor' })).toBeDisabled();
  });

  it('opens a Codebase file at the revision that tab is showing', async () => {
    const api = installApi([]);
    render(<CodebaseFileView projectId="p1" filePath="src/foo.ts" revision="v2.0" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open in editor' }));
    expect(api.openInEditor).toHaveBeenCalledWith(
      { kind: 'codebase', projectId: 'p1', revision: 'v2.0' },
      'src/foo.ts',
      null,
    );
  });

  it('says so in the pane when the editor cannot be launched', async () => {
    const api = installApi([]);
    api.openInEditor.mockRejectedValue(new Error('could not launch `kode`: not found'));
    render(<CodebaseFileView projectId="p1" filePath="src/foo.ts" revision={null} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open in editor' }));
    await waitFor(() => expect(screen.getByText(/could not launch/)).toBeTruthy());
  });
});
