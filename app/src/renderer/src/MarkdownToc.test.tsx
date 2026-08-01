import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Markdown } from './markdown';

// The table of contents of a Markdown file sheet (markdown-toc.tsx): docked
// right of the prose when the sheet is wide, behind a header button when it
// isn't.

// Stands in for the browser's ResizeObserver (jsdom has none) and hands back a
// way to say how wide the sheet's content box is.
function installResizeObserver(): (width: number) => void {
  const cbs: ResizeObserverCallback[] = [];
  (globalThis as any).ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) {
      cbs.push(cb);
    }
    observe(): void {}
    disconnect(): void {}
  };
  return (width: number) => {
    act(() => {
      for (const cb of cbs) {
        cb([{ contentRect: { width } } as ResizeObserverEntry], null as unknown as ResizeObserver);
      }
    });
  };
}

function installApi(text: string) {
  const api = { readAttachmentText: vi.fn().mockResolvedValue(text) };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

async function openDoc(text: string): Promise<void> {
  installApi(text);
  render(<Markdown source={'[notes.md](attachment://file/abc-123.md)'} />);
  await userEvent.click(screen.getByText('notes.md'));
  await waitFor(() => expect(document.querySelector('.sheet-body-file .md')).toBeTruthy());
}

const DOC = '# Title\n\nintro\n\n## First part\n\nbody\n\n### Detail\n\nbody\n\n## Second part\n\nbody\n';

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as any).api;
  delete (globalThis as any).ResizeObserver;
});

describe('a Markdown file sheet’s table of contents', () => {
  it('lists the doc’s headings, nested by level, docked on the right of a wide sheet', async () => {
    installResizeObserver();
    await openDoc(DOC);

    const toc = await waitFor(() => {
      const el = document.querySelector('.doc-toc.docked') as HTMLElement;
      expect(el).toBeTruthy();
      return el;
    });
    expect(Array.from(toc.querySelectorAll('li')).map((li) => [li.className, li.textContent])).toEqual([
      ['doc-toc-l1 current', 'Title'],
      ['doc-toc-l2', 'First part'],
      ['doc-toc-l3', 'Detail'],
      ['doc-toc-l2', 'Second part'],
    ]);
    // Docked means no header button — the list is already on screen.
    expect(document.querySelector('.doc-toc-btn')).toBeNull();
  });

  it('marks the heading it jumps to as the section being read', async () => {
    installResizeObserver();
    await openDoc(DOC);
    await waitFor(() => expect(document.querySelector('.doc-toc.docked')).toBeTruthy());

    await userEvent.click(screen.getByRole('button', { name: 'Second part' }));
    expect(document.querySelector('.doc-toc-list li.current')?.textContent).toBe('Second part');
  });

  it('leaves a doc with nothing to list alone', async () => {
    installResizeObserver();
    await openDoc('# Only a title\n\nsome prose with no sections at all.\n');
    // Give the headings effect a chance to have produced one.
    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelector('.doc-toc')).toBeNull();
    expect(document.querySelector('.doc-toc-btn')).toBeNull();
  });

  it('becomes a header button that drops the list over the content when the sheet is narrow', async () => {
    const resize = installResizeObserver();
    await openDoc(DOC);
    await waitFor(() => expect(document.querySelector('.doc-toc.docked')).toBeTruthy());

    resize(500);
    await waitFor(() => expect(document.querySelector('.doc-toc.docked')).toBeNull());
    const btn = document.querySelector('.doc-toc-btn') as HTMLElement;
    expect(btn).toBeTruthy();
    expect(document.querySelector('.doc-toc.floating')).toBeNull();

    await userEvent.click(btn);
    expect(document.querySelector('.doc-toc.floating')).toBeTruthy();
    // Picking a section closes it again — it covers what it's navigating.
    await userEvent.click(screen.getByRole('button', { name: 'First part' }));
    expect(document.querySelector('.doc-toc.floating')).toBeNull();

    // And it docks again as soon as there's room for it.
    await userEvent.click(btn);
    resize(900);
    await waitFor(() => expect(document.querySelector('.doc-toc.docked')).toBeTruthy());
    expect(document.querySelector('.doc-toc.floating')).toBeNull();
  });
});
