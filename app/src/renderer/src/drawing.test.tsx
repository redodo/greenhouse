import { describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { mdToHtml } from './markdown';
import { useAttachments } from './attachments';
import CommentBox from './comment-box';
import { commitLabel, isDrawingUrl, nextDrawingName } from './drawing';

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

  it('leaves an empty slot for the scene thumbnail to be filled into', () => {
    const html = mdToHtml('[system.excalidraw](attachment://file/abc-123.excalidraw)');
    // Empty at render time and filled later (useDrawingPreviews) — the chip is
    // the plain icon-and-name row until the export lands, so a drawing that
    // can't be read never shows a broken image.
    expect(html).toContain('<span class="md-drawing-preview"></span>');
    expect(html).toContain('class="md-drawing-label"');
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
