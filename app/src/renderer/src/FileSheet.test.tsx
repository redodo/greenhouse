import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Markdown, mdToHtml } from './markdown';
import { MessageCard } from './RequestDetail';
import { makeMessage } from './test-fixtures';

// Stubs the one API call the doc sheet makes: reading a Markdown attachment's
// text back out of the attachments store (main's `read-attachment-text`).
function installApi(read: (url: string) => Promise<string>) {
  const api = { readAttachmentText: vi.fn().mockImplementation(read) };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

const REPLY =
  'Shipped it — details in [Design notes](attachment://doc/abc-123.md "design/notes.md").';

// An open sheet holds the focus (overlay-escape.ts), so the press starts there
// and bubbles to the scrim — the same path a real keydown takes.
const pressEscape = () =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

describe('doc reference → side sheet', () => {
  it('opens the referenced doc rendered when its chip is clicked', async () => {
    const api = installApi(async () => '# Heading\n\nsome **bold** prose');
    render(<Markdown source={REPLY} />);

    // Nothing is fetched or shown until the human asks for it.
    expect(api.readAttachmentText).not.toHaveBeenCalled();
    expect(document.querySelector('.sheet-panel.sheet-file')).toBeNull();

    await userEvent.click(screen.getByText('Design notes'));

    expect(api.readAttachmentText).toHaveBeenCalledWith('attachment://doc/abc-123.md');
    await waitFor(() => expect(document.querySelector('.sheet-body-file h1')).toBeTruthy());
    const body = document.querySelector('.sheet-body-file') as HTMLElement;
    expect(body.querySelector('h1')?.textContent).toBe('Heading');
    expect(body.querySelector('strong')?.textContent).toBe('bold');
    // The doc's repo path heads the sheet — not the link's label.
    const head = document.querySelector('.sheet-title') as HTMLElement;
    expect(head.textContent).toBe('design/notes.md');
    expect(head.className).toContain('path');
  });

  it('switches the doc between its preview and its Markdown text', async () => {
    installApi(async () => '# Heading\n\nsome **bold** prose');
    render(<Markdown source={REPLY} />);
    await userEvent.click(screen.getByText('Design notes'));
    await waitFor(() => expect(document.querySelector('.sheet-body-file h1')).toBeTruthy());

    await userEvent.click(screen.getByRole('button', { name: 'Text' }));
    const body = document.querySelector('.sheet-body-file') as HTMLElement;
    expect(body.querySelector('h1')).toBeNull();
    expect(body.querySelector('.codebase-lines')?.textContent).toContain('some **bold** prose');

    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(body.querySelector('h1')?.textContent).toBe('Heading');
  });

  it("falls back to the link label when there's no repo path (human attachment)", async () => {
    installApi(async () => 'doc body');
    render(<Markdown source={'[notes.md](attachment://file/abc-123.md)'} />);
    await userEvent.click(screen.getByText('notes.md'));
    await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-file')).toBeTruthy());
    const head = document.querySelector('.sheet-title') as HTMLElement;
    expect(head.textContent).toBe('notes.md');
    expect(head.className).not.toContain('path');
  });

  it('closes on Escape', async () => {
    installApi(async () => 'doc body');
    render(<Markdown source={REPLY} />);
    await userEvent.click(screen.getByText('Design notes'));
    await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-file')).toBeTruthy());

    pressEscape();
    // 160ms exit animation, then unmount.
    await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-file')).toBeNull());
  });

  it('reports a read failure instead of rendering an empty sheet', async () => {
    installApi(async () => {
      throw new Error('not a Markdown attachment');
    });
    render(<Markdown source={REPLY} />);
    await userEvent.click(screen.getByText('Design notes'));
    await waitFor(() =>
      expect(document.querySelector('.sheet-body-file')?.textContent).toContain(
        'not a Markdown attachment',
      ),
    );
  });
});

// A doc reference now reads live, keyed by (project, commit, path), instead of
// a frozen copy-out snapshot (attachments.ts's extractDocRefs) — so the sheet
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
    await waitFor(() => expect(document.querySelector('.sheet-body-file h1')?.textContent).toBe('Plan'));

    const head = document.querySelector('.sheet-title') as HTMLElement;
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
    await waitFor(() => expect(document.querySelectorAll('.sheet-panel.sheet-file').length).toBe(2));
    const titles = Array.from(document.querySelectorAll('.sheet-title')).map((e) => e.textContent);
    expect(titles).toEqual(['design/notes.md', 'design/migration.md']);
  });

  it('opens a link to a heading as the doc itself, not as a file named with the fragment', async () => {
    const api = installRepoApi({
      'design/notes.md': '# Plan\n\nSee [its rollout](migration.md#rollout).',
      'design/migration.md': '# Migration\n\n## Rollout',
    });
    const url = `${repoFileUrl('proj1', 'deadbeef', 'design/notes.md')}#plan`;
    render(<Markdown source={`See [the plan](${url}).`} />);
    await userEvent.click(screen.getByText('the plan'));
    expect(api.readCodebaseFile).toHaveBeenLastCalledWith('proj1', 'design/notes.md', 'deadbeef');
    await waitFor(() => expect(screen.getByText('its rollout')).toBeTruthy());

    await userEvent.click(screen.getByText('its rollout'));
    expect(api.readCodebaseFile).toHaveBeenLastCalledWith('proj1', 'design/migration.md', 'deadbeef');
  });

  it("opens a submission's unrewritten doc link at the commit the submission records", async () => {
    // A message stored before the orchestrator rewrote this form of link holds
    // it as the agent wrote it; the submission's head_commit is where it opens.
    const api = installRepoApi({ 'design/notes.md': '# Plan\n\n## What was built' });
    const msg = makeMessage({
      kind: 'submission',
      body: 'The ["What was built"](design/notes.md#what-was-built) section has the numbers.',
      payload: JSON.stringify({ reason: 'initial', head_commit: 'deadbeef' }),
    });
    render(
      <MessageCard
        msg={msg}
        threads={[]}
        suggestions={[]}
        taskId="t1"
        projectId="proj1"
        readOnly={false}
        onOpenFiles={() => {}}
      />,
    );
    await userEvent.click(screen.getByText('"What was built"'));
    expect(api.readCodebaseFile).toHaveBeenCalledWith('proj1', 'design/notes.md', 'deadbeef');
    await waitFor(() => expect(document.querySelector('.sheet-body-file h2')?.textContent).toBe('What was built'));
  });

  it('renders a same-doc heading link inside a repo doc as a button, not a file reference', async () => {
    const api = installRepoApi({ 'design/notes.md': '# Plan\n\nJump to [results](#results).\n\n## Results' });
    render(<Markdown source={`See [Design notes](${repoFileUrl('proj1', 'deadbeef', 'design/notes.md')}).`} />);
    await userEvent.click(screen.getByText('Design notes'));
    await waitFor(() => expect(screen.getByText('results')).toBeTruthy());
    const jump = screen.getByText('results').closest('button') as HTMLElement;
    expect(jump.dataset.anchor).toBe('results');
    await userEvent.click(jump);
    expect(api.readCodebaseFile).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('.sheet-panel.sheet-file').length).toBe(1);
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
    await waitFor(() => expect(document.querySelectorAll('.sheet-panel.sheet-file').length).toBe(2));

    pressEscape();
    await waitFor(() => expect(document.querySelectorAll('.sheet-panel.sheet-file').length).toBe(1));
    expect(document.querySelector('.sheet-title')?.textContent).toBe('design/notes.md');

    pressEscape();
    await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-file')).toBeNull());
  });
});

// A doc's own `![alt](./flow.svg)` — raw committed content, never rewritten
// host-side — is read out of the same tree the prose came from and shown as a
// real image, rather than as a stray `!` next to a file chip.
describe('an image a repo doc embeds', () => {
  it('reads it at the doc’s own revision, relative to the doc’s directory, and renders it', async () => {
    const api = installRepoApi({
      'design/notes.md': 'The shape of it:\n\n![the flow](./flow.svg)\n',
    });
    const dataUrl = 'data:image/svg+xml;base64,PHN2Zy8+';
    (api as unknown as { readCodebaseImage: unknown }).readCodebaseImage = vi
      .fn()
      .mockResolvedValue({ path: 'design/flow.svg', dataUrl });
    const url = repoFileUrl('proj1', 'deadbeef', 'design/notes.md');
    render(<Markdown source={`See [Design notes](${url}).`} />);
    await userEvent.click(screen.getByText('Design notes'));

    const img = await waitFor(() => {
      const el = document.querySelector('.sheet-panel.sheet-file img') as HTMLImageElement;
      expect(el).toBeTruthy();
      return el;
    });
    expect(img.getAttribute('src')).toBe(dataUrl);
    expect(img.alt).toBe('the flow');
    expect(
      (api as unknown as { readCodebaseImage: { mock: { calls: unknown[][] } } }).readCodebaseImage.mock.calls[0],
    ).toEqual(['proj1', 'design/flow.svg', 'deadbeef']);
  });

  it('shows a notice instead of the picture when the file cannot be read', async () => {
    const api = installRepoApi({ 'design/gone.md': '![missing](./nope.png)\n' });
    (api as unknown as { readCodebaseImage: unknown }).readCodebaseImage = vi
      .fn()
      .mockRejectedValue(new Error('not a file'));
    const url = repoFileUrl('proj1', 'cafe1234', 'design/gone.md');
    render(<Markdown source={`See [Notes](${url}).`} />);
    await userEvent.click(screen.getByText('Notes'));

    await waitFor(() => expect(document.querySelector('.md-broken-img')).toBeTruthy());
    expect(document.querySelector('.sheet-panel.sheet-file img')).toBeNull();
  });
});

// The other direction of the multiplication: a file sheet's code is a code
// surface, so it peeks like the diff does — a doc → source → symbol trail all on
// one stack (design/side-sheets.md).
describe('file sheet → peek', () => {
  it('clicks an identifier in a file sheet to push a peek onto the same stack', async () => {
    const api = installRepoApi({
      'design/notes.md': 'See [the impl](../src/foo.txt) for details.',
      // No known language, so the code cell's text stays one un-fragmented node
      // and the stubbed caret lands predictably.
      'src/foo.txt': 'const w = load();\n',
    });
    (api as unknown as { lspQueryCodebase: unknown }).lspQueryCodebase = vi
      .fn()
      .mockImplementation(async (_p: string, _r: unknown, p: { kind: string }) => ({
        status: 'ok',
        kind: p.kind,
        locations: [],
      }));
    const url = repoFileUrl('proj1', 'deadbeef', 'design/notes.md');
    render(<Markdown source={`See [Design notes](${url}).`} />);
    await userEvent.click(screen.getByText('Design notes'));
    await userEvent.click(await screen.findByText('the impl'));

    const span = await waitFor(() => {
      const el = document.querySelector('.sheet-panel.sheet-file .linetext') as HTMLElement;
      expect(el?.textContent).toBe('const w = load();');
      return el;
    });
    // jsdom has no caretRangeFromPoint; place the caret inside 'load' (col 10).
    const range = document.createRange();
    range.setStart(span.firstChild!, 11);
    range.collapse(true);
    (document as unknown as { caretRangeFromPoint: () => Range }).caretRangeFromPoint = () => range;
    fireEvent.click(span);

    // A peek is stacked on the two file sheets, looked up in the same project +
    // commit the file itself was read at — not some other tree.
    await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-peek')).toBeTruthy());
    expect(document.querySelector('.sheet-sym')?.textContent).toBe('load');
    expect(document.querySelectorAll('.sheet-panel').length).toBe(3);
    expect(
      (api as unknown as { lspQueryCodebase: { mock: { calls: unknown[][] } } }).lspQueryCodebase.mock.calls[0].slice(
        0,
        2,
      ),
    ).toEqual(['proj1', 'deadbeef']);
  });
});
