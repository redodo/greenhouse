import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { Markdown, mdToHtml } from './markdown';
import { useAttachments } from './attachments';
import CommentBox from './comment-box';
import { commitLabel, isDrawingUrl, nextDrawingName } from './drawing';

// What `window.EXCALIDRAW_ASSET_PATH` was at the moment the package was first
// used — the one thing about the export that isn't the SVG (see the font test
// below).
const atExport = vi.hoisted(() => ({ assetPath: undefined as string | undefined }));

// Excalidraw's exporter wants a canvas jsdom hasn't got, and the 2 MB bundle
// behind it is exactly what these tests are careful never to pull. The hover
// peek only cares that it gets *an* SVG back.
vi.mock('@excalidraw/excalidraw', () => ({
  exportToSvg: async () => {
    atExport.assetPath = window.EXCALIDRAW_ASSET_PATH;
    return document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  },
}));

// An Excalidraw drawing is nothing but a file attachment with a known extension
// (design/excalidraw-spike.md) — these pin the one thing that makes it
// different: it is *openable*, wherever it shows up. The editor itself is
// lazily imported and never mounted here, so none of this pulls the 2 MB
// Excalidraw bundle into jsdom.
describe('isDrawingUrl', () => {
  it('recognises a stored .excalidraw attachment', () => {
    expect(isDrawingUrl('attachment://file/abc-123.excalidraw')).toBe(true);
  });

  it('is not fooled by another attachment, or by a bare path', () => {
    expect(isDrawingUrl('attachment://file/abc-123.json')).toBe(false);
    expect(isDrawingUrl('attachment://img/abc-123.png')).toBe(false);
    // Nothing writes a drawing inline, and a data: URL would put the whole
    // scene in the message text.
    expect(isDrawingUrl('data:application/json;base64,e30=')).toBe(false);
    expect(isDrawingUrl('design/system.excalidraw')).toBe(false);
  });
});

describe('a drawing in rendered Markdown', () => {
  it('renders as a button that opens the editor, not the inert file chip', () => {
    const html = mdToHtml('[system.excalidraw](attachment://file/abc-123.excalidraw)');
    expect(html).toContain('class="md-drawing-ref"');
    expect(html).toContain('data-drawing="attachment://file/abc-123.excalidraw"');
    expect(html).toContain('data-drawing-name="system.excalidraw"');
    expect(html).not.toContain('md-file-chip');
  });

  it('leaves an ordinary file attachment as the inert chip', () => {
    const html = mdToHtml('[data.json](attachment://file/abc-123.json)');
    expect(html).toContain('md-file-chip');
    expect(html).not.toContain('md-drawing-ref');
  });

  it('stays inline in the sentence it was written in', () => {
    const html = mdToHtml(
      'Here it is — [system.excalidraw](attachment://file/abc-123.excalidraw) — have a look.',
    );
    // No thumbnail in the flow: the reference is a link with a name, and the
    // picture is the hover peek (a portal, not part of this HTML). It also
    // stays inside the paragraph it was written in rather than splitting it.
    expect(html).not.toContain('<img');
    expect(html).toContain('class="md-drawing-name"');
    expect(html.match(/<p>/g)).toHaveLength(1);
  });
});

// The picture, on hover, over the text — driven through the real Markdown
// renderer, so the reference, the hover wiring and the portal are the
// production ones. Only Excalidraw's own exporter stands in (mocked at the top
// of this file): it needs a canvas jsdom doesn't have, and what it returns is
// an opaque SVG either way.
async function hoverDrawing(source: string): Promise<HTMLElement> {
  const { container } = render(<Markdown source={source} />);
  const ref = container.querySelector('.md-drawing-ref') as HTMLElement;
  expect(ref).not.toBeNull();
  await userEvent.hover(ref);
  // The export is two awaits deep (read the file, then render it).
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return ref;
}

describe('hovering a drawing reference', () => {
  beforeEach(() => {
    (window as unknown as { api: { readAttachmentText(url: string): Promise<string> } }).api = {
      readAttachmentText: async (url) =>
        url.includes('empty')
          ? JSON.stringify({ elements: [] })
          : JSON.stringify({ elements: [{ type: 'rectangle' }], appState: {}, files: {} }),
    };
  });
  // …and back to no `window.api`, which is what every other case in this file
  // renders against (a drawing that can't be read shows no preview at all).
  afterEach(() => {
    delete (window as unknown as { api?: unknown }).api;
  });

  it('floats the scene over the text, and takes it away again', async () => {
    const ref = await hoverDrawing('See [a.excalidraw](attachment://file/peek-1.excalidraw) here.');
    const peek = document.querySelector('.drawing-peek');
    expect(peek).not.toBeNull();
    expect(peek!.querySelector('img')?.getAttribute('alt')).toBe('Preview of a.excalidraw');
    // …and it is *not* in the message body, which is the whole point: the
    // sentence keeps its line.
    expect(ref.closest('.md')!.querySelector('img')).toBeNull();

    await userEvent.unhover(ref);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(document.querySelector('.drawing-peek')).toBeNull();
  });

  it('shows nothing for a scene with nothing drawn in it', async () => {
    await hoverDrawing('See [b.excalidraw](attachment://file/peek-empty.excalidraw) here.');
    expect(document.querySelector('.drawing-peek')).toBeNull();
  });

  // Excalidraw fixes each font family's URL the first time the package is used
  // — and a preview is very often what gets there first, before any editor has
  // opened. If the bundled-font path isn't set by then, every family is pinned
  // to the CDN for the rest of the session and the editor silently draws them
  // all in one fallback face.
  it('points Excalidraw at the bundled fonts before it exports anything', async () => {
    delete (window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH;
    atExport.assetPath = undefined;
    await hoverDrawing('See [d.excalidraw](attachment://file/peek-fonts.excalidraw) here.');
    expect(atExport.assetPath).toContain('excalidraw-assets/');
  });

  it('opens the editor when the peek itself is clicked', async () => {
    await hoverDrawing('See [c.excalidraw](attachment://file/peek-2.excalidraw) here.');
    await userEvent.click(document.querySelector('.drawing-peek img')!);
    expect(document.querySelector('.drawing-modal')).not.toBeNull();
    // The editor, not the image lightbox that any other <img> in a message opens.
    expect(document.querySelector('.image-modal')).toBeNull();
  });
});

// The editor's primary button is one action with three meanings, and says which.
describe('the editor’s commit button', () => {
  it('offers to copy a drawing opened from a message', () => {
    expect(commitLabel('copy', false)).toBe('Copy to message');
    expect(commitLabel('copy', true)).toBe('✓ Copied');
  });

  it('offers to save one already on the composer, not to copy it again', () => {
    expect(commitLabel('edit', false)).toBe('Save');
    expect(commitLabel('edit', true)).toBe('✓ Saved');
  });

  it('offers to add one drawn from scratch — nothing was copied from anywhere', () => {
    expect(commitLabel('new', false)).toBe('Add to message');
    expect(commitLabel('new', true)).toBe('✓ Added');
  });
});

// The composer strip: a drawing stays clickable there ("click it again to keep
// editing, until the message is sent"), and copying an edit back replaces the
// entry in place rather than stacking a second copy of the same drawing. Driven
// through the real CommentBox, which is what owns the editor the strip's chips
// and the toolbar's drawing button both open (comment-box.tsx).
function EmptyBox() {
  return <CommentBox value="" onChange={() => {}} attach={useAttachments()} />;
}

function Strip({ onReady }: { onReady: (a: ReturnType<typeof useAttachments>) => void }) {
  const attach = useAttachments([
    { url: 'attachment://file/aaa.excalidraw', name: 'system.excalidraw' },
    { url: 'attachment://file/bbb.json', name: 'data.json' },
  ]);
  onReady(attach);
  return <CommentBox value="" onChange={() => {}} attach={attach} />;
}

describe('starting a drawing from a compose box', () => {
  it('offers the button on every box, including one with nothing attached', () => {
    const { container } = render(<EmptyBox />);
    expect(container.querySelector('.cb-tool[data-tool="drawing"]')).not.toBeNull();
    // …and with nothing attached there is no strip at all under it.
    expect(container.querySelector('.attach-strip')).toBeNull();
  });

  it('names each new drawing after the ones already attached', () => {
    expect(nextDrawingName([])).toBe('drawing.excalidraw');
    expect(nextDrawingName(['notes.md', undefined])).toBe('drawing.excalidraw');
    expect(nextDrawingName(['drawing.excalidraw'])).toBe('drawing-2.excalidraw');
    expect(nextDrawingName(['a.excalidraw', 'b.excalidraw', 'x.png'])).toBe('drawing-3.excalidraw');
  });
});

describe('a drawing on the composer strip', () => {
  it('is marked clickable, while an ordinary file is not', () => {
    render(<Strip onReady={() => {}} />);
    const drawing = screen.getByTitle('system.excalidraw — click to keep editing');
    expect(drawing.className).toContain('attach-drawing');
    expect(screen.getByTitle('data.json').className).not.toContain('attach-drawing');
  });

  it('shows the drawing icon until (and unless) a preview renders', () => {
    render(<Strip onReady={() => {}} />);
    const chip = screen.getByTitle('system.excalidraw — click to keep editing');
    expect(chip.querySelector('.drawing-icon')).not.toBeNull();
    expect(chip.querySelector('img.drawing-thumb')).toBeNull();
  });

  it('replaces the drawing in place when an edit is copied back', () => {
    let api!: ReturnType<typeof useAttachments>;
    render(<Strip onReady={(a) => (api = a)} />);
    const [drawing] = api.attachments;
    act(() => api.put('system.excalidraw', 'attachment://file/ccc.excalidraw', drawing.id));
    expect(api.attachments).toHaveLength(2);
    expect(api.attachments[0].url).toBe('attachment://file/ccc.excalidraw');
  });

  it('adds a new entry when nothing is being replaced', () => {
    let api!: ReturnType<typeof useAttachments>;
    render(<Strip onReady={(a) => (api = a)} />);
    act(() => api.put('other.excalidraw', 'attachment://file/ddd.excalidraw'));
    expect(api.attachments).toHaveLength(3);
  });

  it('removing a drawing does not also open it', async () => {
    let api!: ReturnType<typeof useAttachments>;
    render(<Strip onReady={(a) => (api = a)} />);
    const remove = screen
      .getByTitle('system.excalidraw — click to keep editing')
      .querySelector('.attach-file-remove')!;
    await userEvent.click(remove);
    expect(api.attachments.map((a) => a.name)).toEqual(['data.json']);
    // No editor overlay was portaled by the click that removed it.
    expect(document.querySelector('.drawing-modal')).toBeNull();
  });
});
