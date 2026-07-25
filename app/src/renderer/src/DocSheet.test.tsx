import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Markdown } from './markdown';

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
