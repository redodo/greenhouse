import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CodebaseFileView from './CodebaseFileView';
import { FilePanel } from './FileSheet';
import { renderSheetMarkdown } from './markdown';

// Opening an image *file* shows the picture, rather than the "Binary file — not
// shown" a PNG used to fall through to (and the raw XML an `.svg` used to render
// as). Both surfaces that open a file — the Codebase tab's view and a file sheet
// — go through image-file.tsx.
//
// The read is cached per (tree, path) for the window's lifetime, so every test
// here uses its own path: a shared one would be served from the cache and the
// mock would never be called.

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

function installApi(over: Record<string, unknown> = {}) {
  const api = {
    readCodebaseFile: vi.fn().mockResolvedValue({
      path: 'x',
      size: 0,
      truncated: false,
      binary: true,
      content: '',
    }),
    readCodebaseImage: vi.fn().mockResolvedValue({ path: 'x', dataUrl: PNG }),
    readSourceImage: vi.fn().mockResolvedValue({ path: 'x', dataUrl: PNG }),
    readSourceFile: vi.fn().mockResolvedValue({ path: 'x', content: '', totalLines: 0 }),
    getTask: vi.fn().mockResolvedValue({ id: 't1', project_id: 'proj1' }),
    listCodebaseRevisions: vi.fn().mockResolvedValue({ branches: [], current: null }),
    saveCodebaseScroll: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

const frame = {
  depth: 0,
  active: true,
  leaving: false,
  canBack: false,
  onBack: () => {},
  onCloseAll: () => {},
  onActivate: () => {},
};

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as any).api;
});

describe('Codebase tab: an image file', () => {
  it('previews it at the selected revision instead of reading it as text', async () => {
    const api = installApi();
    render(<CodebaseFileView projectId="p1" filePath="design/shot-a.png" revision="main" />);

    const img = await waitFor(() => {
      const el = document.querySelector('.image-file img') as HTMLImageElement;
      expect(el).toBeTruthy();
      return el;
    });
    expect(img.getAttribute('src')).toBe(PNG);
    expect(api.readCodebaseImage).toHaveBeenCalledWith('p1', 'design/shot-a.png', 'main');
    // No text read at all — nothing below the preview could use one.
    expect(api.readCodebaseFile).not.toHaveBeenCalled();
    expect(screen.queryByText('Binary file — not shown.')).toBeNull();
    // The path still heads the pane, as it does for a text file.
    expect(document.querySelector('.codebase-file-path')?.textContent).toBe('design/shot-a.png');
  });

  it('shows an `.svg` as the picture, not as its XML source', async () => {
    const api = installApi();
    render(<CodebaseFileView projectId="p1" filePath="design/flow-a.svg" revision={null} />);

    await waitFor(() => expect(document.querySelector('.image-file img')).toBeTruthy());
    expect(api.readCodebaseImage).toHaveBeenCalledWith('p1', 'design/flow-a.svg', null);
    expect(document.querySelector('table.codebase-lines')).toBeNull();
  });

  it('enlarges on click, like an image embedded in any rendered Markdown', async () => {
    installApi();
    render(<CodebaseFileView projectId="p1" filePath="design/shot-b.png" revision={null} />);
    const img = await waitFor(() => {
      const el = document.querySelector('.image-file img') as HTMLImageElement;
      expect(el).toBeTruthy();
      return el;
    });

    await userEvent.click(img);
    const enlarged = document.querySelector('.img-modal') as HTMLImageElement;
    expect(enlarged).toBeTruthy();
    expect(enlarged.getAttribute('src')).toBe(PNG);
  });

  it('names why instead of showing nothing when the image is past the size cap', async () => {
    installApi({
      readCodebaseImage: vi.fn().mockRejectedValue(new Error('file too large: design/huge.png')),
    });
    render(<CodebaseFileView projectId="p1" filePath="design/huge.png" revision={null} />);

    await screen.findByText(/Could not show this image \(file too large: design\/huge\.png\)\./);
    expect(document.querySelector('.image-file img')).toBeNull();
  });
});

describe('file sheet: an image file', () => {
  it('reads a task file’s image out of the clone (the tree a diff header points at)', async () => {
    const api = installApi();
    render(
      <FilePanel
        target={{ kind: 'review', source: { kind: 'task', taskId: 't1' }, path: 'design/added-a.png' }}
        renderMarkdown={renderSheetMarkdown}
        {...frame}
      />,
    );

    const img = await waitFor(() => {
      const el = document.querySelector('.sheet-panel.sheet-file .image-file img') as HTMLImageElement;
      expect(el).toBeTruthy();
      return el;
    });
    expect(img.getAttribute('src')).toBe(PNG);
    expect(api.readSourceImage).toHaveBeenCalledWith({ kind: 'task', taskId: 't1' }, 'design/added-a.png');
    expect(api.readSourceFile).not.toHaveBeenCalled();
    expect(screen.queryByText('Binary file — not shown.')).toBeNull();
  });

  it('reads a repo file’s image at the revision the sheet was opened with', async () => {
    const api = installApi();
    render(
      <FilePanel
        target={{ kind: 'repo', projectId: 'proj1', path: 'design/flow-b.svg', revision: 'deadbeef' }}
        renderMarkdown={renderSheetMarkdown}
        {...frame}
      />,
    );

    await waitFor(() => expect(document.querySelector('.sheet-file .image-file img')).toBeTruthy());
    expect(api.readCodebaseImage).toHaveBeenCalledWith('proj1', 'design/flow-b.svg', 'deadbeef');
    expect(api.readCodebaseFile).not.toHaveBeenCalled();
  });
});
