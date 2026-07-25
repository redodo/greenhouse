import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Markdown, mdToHtml } from './markdown';

// Stubs the one API call the doc sheet makes: reading a Markdown attachment's
// text back out of the attachments store (main's `read-attachment-text`).
function installApi(read: (url: string) => Promise<string>) {
  const api = { readAttachmentText: vi.fn().mockImplementation(read) };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as any).api;
});

const REPLY =
  'Shipped it — details in [Design notes](attachment://doc/abc-123.md "design/notes.md").';

describe('doc reference → side sheet', () => {
  it('opens the referenced doc rendered when its chip is clicked', async () => {
    const api = installApi(async () => '# Heading\n\nsome **bold** prose');
    render(<Markdown source={REPLY} />);

    // Nothing is fetched or shown until the human asks for it.
    expect(api.readAttachmentText).not.toHaveBeenCalled();
    expect(document.querySelector('.doc-sheet')).toBeNull();

    await userEvent.click(screen.getByText('Design notes'));

    expect(api.readAttachmentText).toHaveBeenCalledWith('attachment://doc/abc-123.md');
    await waitFor(() => expect(document.querySelector('.doc-sheet-body h1')).toBeTruthy());
    const body = document.querySelector('.doc-sheet-body') as HTMLElement;
    expect(body.querySelector('h1')?.textContent).toBe('Heading');
    expect(body.querySelector('strong')?.textContent).toBe('bold');
    // The doc's repo path heads the sheet — not the link's label.
    const head = document.querySelector('.doc-sheet-title') as HTMLElement;
    expect(head.textContent).toBe('design/notes.md');
    expect(head.className).toContain('path');
  });

  it("falls back to the link label when there's no repo path (human attachment)", async () => {
    installApi(async () => 'doc body');
    render(<Markdown source={'[notes.md](attachment://file/abc-123.md)'} />);
    await userEvent.click(screen.getByText('notes.md'));
    await waitFor(() => expect(document.querySelector('.doc-sheet')).toBeTruthy());
    const head = document.querySelector('.doc-sheet-title') as HTMLElement;
    expect(head.textContent).toBe('notes.md');
    expect(head.className).not.toContain('path');
  });

  it('closes on Escape', async () => {
    installApi(async () => 'doc body');
    render(<Markdown source={REPLY} />);
    await userEvent.click(screen.getByText('Design notes'));
    await waitFor(() => expect(document.querySelector('.doc-sheet')).toBeTruthy());

    fireEvent.keyDown(window, { key: 'Escape' });
    // 160ms exit animation, then unmount.
    await waitFor(() => expect(document.querySelector('.doc-sheet')).toBeNull());
  });

  it('reports a read failure instead of rendering an empty sheet', async () => {
    installApi(async () => {
      throw new Error('not a Markdown attachment');
    });
    render(<Markdown source={REPLY} />);
    await userEvent.click(screen.getByText('Design notes'));
    await waitFor(() =>
      expect(document.querySelector('.doc-sheet-body')?.textContent).toContain(
        'not a Markdown attachment',
      ),
    );
  });
});

// A doc reference now reads live, keyed by (project, commit, path), instead of
// a frozen copy-out snapshot (attachments.js's extractDocRefs) — so the sheet
// can offer a revision selector, and a doc that links another repo doc can
// open it as a deeper sheet in the same stack, at the same revision (just like
// the LSP peek stacks a deeper sheet — lsp-peek.tsx).
function installRepoApi(files: Record<string, string>) {
  const api = {
    readCodebaseFile: vi.fn().mockImplementation(async (_projectId: string, path: string) => {
      const content = files[path];
      if (content == null) throw new Error(`no such revision or file: ${path}`);
      return { path, size: content.length, truncated: false, binary: false, content };
    }),
    listCodebaseRevisions: vi.fn().mockResolvedValue({ branches: [], currentBranch: null }),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}
function repoFileUrl(projectId: string, commit: string, path: string): string {
  return `repo-file://${encodeURIComponent(projectId)}/${encodeURIComponent(commit)}/${encodeURIComponent(path)}`;
}

describe('repo-file doc reference (revision-aware)', () => {
  it('reads the file live via readCodebaseFile, keyed by project/commit/path, and shows a revision selector', async () => {
    const api = installRepoApi({ 'design/notes.md': '# Plan\n\nSome text.' });
    const url = repoFileUrl('proj1', 'deadbeef', 'design/notes.md');
    render(<Markdown source={`See [Design notes](${url}).`} />);

    await userEvent.click(screen.getByText('Design notes'));
    expect(api.readCodebaseFile).toHaveBeenCalledWith('proj1', 'design/notes.md', 'deadbeef');
    await waitFor(() => expect(document.querySelector('.doc-sheet-body h1')?.textContent).toBe('Plan'));

    const head = document.querySelector('.doc-sheet-title') as HTMLElement;
    expect(head.textContent).toBe('design/notes.md');
    expect(head.className).toContain('path');
    expect(document.querySelector('.doc-sheet-rev')).toBeTruthy();
  });

  it("opens a nested link to a non-Markdown sibling through the shared code view — the file-sheet isn't Markdown-only", async () => {
    // A doc's own body may point at the source it describes, not just another
    // doc — only reachable *inside* an already-open sheet (fileContext), so a
    // bare non-.md link in ordinary top-level reply text stays inert text.
    const api = installRepoApi({
      'design/notes.md': 'See [the impl](../src/foo.ts) for details.',
      'src/foo.ts': 'const x = 1;\n',
    });
    const url = repoFileUrl('proj1', 'deadbeef', 'design/notes.md');
    render(<Markdown source={`See [Design notes](${url}).`} />);
    await userEvent.click(screen.getByText('Design notes'));
    await waitFor(() => expect(screen.getByText('the impl')).toBeTruthy());

    await userEvent.click(screen.getByText('the impl'));
    expect(api.readCodebaseFile).toHaveBeenLastCalledWith('proj1', 'src/foo.ts', 'deadbeef');
    await waitFor(() => expect(document.querySelector('.codeview')).toBeTruthy());
  });

  it('leaves a bare relative link in ordinary top-level text as plain text (no fileContext to resolve it against)', () => {
    const html = mdToHtml('see [the config](package.json) for details');
    expect(html).not.toContain('md-doc-ref');
    expect(html).toContain('package.json');
  });

  it('opens a plain relative link inside a repo doc as a deeper stacked sheet, at the same revision', async () => {
    const api = installRepoApi({
      'design/notes.md': 'See [migration plan](migration.md) for details.',
      'design/migration.md': '# Migration',
    });
    const url = repoFileUrl('proj1', 'deadbeef', 'design/notes.md');
    render(<Markdown source={`See [Design notes](${url}).`} />);
    await userEvent.click(screen.getByText('Design notes'));
    await waitFor(() => expect(screen.getByText('migration plan')).toBeTruthy());

    await userEvent.click(screen.getByText('migration plan'));
    // Resolved relative to the linking doc's own directory, at its same commit.
    expect(api.readCodebaseFile).toHaveBeenLastCalledWith('proj1', 'design/migration.md', 'deadbeef');
    await waitFor(() => expect(document.querySelectorAll('.doc-sheet').length).toBe(2));
    const titles = Array.from(document.querySelectorAll('.doc-sheet-title')).map((e) => e.textContent);
    expect(titles).toEqual(['design/notes.md', 'design/migration.md']);
  });

  it('steps back one level on Escape before closing the whole stack', async () => {
    installRepoApi({
      'design/notes.md': 'See [migration plan](migration.md) for details.',
      'design/migration.md': '# Migration',
    });
    const url = repoFileUrl('proj1', 'deadbeef', 'design/notes.md');
    render(<Markdown source={`See [Design notes](${url}).`} />);
    await userEvent.click(screen.getByText('Design notes'));
    await waitFor(() => expect(screen.getByText('migration plan')).toBeTruthy());
    await userEvent.click(screen.getByText('migration plan'));
    await waitFor(() => expect(document.querySelectorAll('.doc-sheet').length).toBe(2));

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(document.querySelectorAll('.doc-sheet').length).toBe(1));
    expect(document.querySelector('.doc-sheet-title')?.textContent).toBe('design/notes.md');

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(document.querySelector('.doc-sheet')).toBeNull());
  });
});
