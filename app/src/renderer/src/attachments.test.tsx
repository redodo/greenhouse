import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AttachmentStrip, splitAttachments, useAttachments } from './attachments';

// splitAttachments re-seeds a reopened draft's attachment strip: it peels a
// trailing block of attachment Markdown (screenshot images + file links) back
// off the persisted request_text so each shows as a thumbnail/chip again
// instead of as raw Markdown in the editor.
describe('splitAttachments', () => {
  it('peels a trailing screenshot image off as an attachment', () => {
    const { text, attachments } = splitAttachments(
      'do the thing\n\n![screenshot](data:image/png;base64,iVBORw0KGgo=)',
    );
    expect(text).toBe('do the thing');
    expect(attachments).toEqual([{ url: 'data:image/png;base64,iVBORw0KGgo=' }]);
  });

  it('peels a trailing regular-file link off, keeping its filename', () => {
    const { text, attachments } = splitAttachments(
      'use this input\n\n[input.csv](data:text/csv;base64,YSxiLGMK)',
    );
    expect(text).toBe('use this input');
    expect(attachments).toEqual([{ url: 'data:text/csv;base64,YSxiLGMK', name: 'input.csv' }]);
  });

  it('peels a mixed trailing block (image + file) in order', () => {
    const { text, attachments } = splitAttachments(
      'body\n\n![screenshot](data:image/png;base64,AA==)\n[a.json](data:application/json;base64,e30=)',
    );
    expect(text).toBe('body');
    expect(attachments).toEqual([
      { url: 'data:image/png;base64,AA==' },
      { url: 'data:application/json;base64,e30=', name: 'a.json' },
    ]);
  });

  it('leaves an ordinary trailing http link in the body (not an attachment)', () => {
    const { text, attachments } = splitAttachments('see [docs](https://example.com)');
    expect(text).toBe('see [docs](https://example.com)');
    expect(attachments).toEqual([]);
  });

  it('peels a stored screenshot off the same way an inline one comes off', () => {
    const { text, attachments } = splitAttachments(
      'look\n\n![screenshot](attachment://img/aa-1.png)',
    );
    expect(text).toBe('look');
    expect(attachments).toEqual([{ url: 'attachment://img/aa-1.png' }]);
  });
});

// A pasted screenshot used to ride in the message as a `data:image/...;base64,…`
// URI, which put the picture in the row, in the `task:updated` that row rides on
// and in every payload that carries it. It now goes into the shared attachments
// store like a dropped file, and the message keeps the URL alone.
describe('a pasted screenshot', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // jsdom implements neither createImageBitmap nor canvas, so stand both up far
  // enough to watch the downscale-and-encode: a 3200×1800 paste, and what the
  // canvas is asked to encode.
  const stubCanvas = (): { drawImage: ReturnType<typeof vi.fn> } => {
    const ctx = { drawImage: vi.fn() };
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 3200, height: 1800, close: (): void => {} })),
    );
    HTMLCanvasElement.prototype.getContext = (() => ctx) as never;
    HTMLCanvasElement.prototype.toBlob = function toBlob(cb, type): void {
      const bytes = new TextEncoder().encode(`encoded ${this.width}x${this.height}`);
      // Chromium's Blob has arrayBuffer(), which is how the encoder reads its
      // bytes back; jsdom's has no such method, so hand over one that does.
      cb({ type, arrayBuffer: async () => bytes.buffer } as unknown as Blob);
    };
    return ctx;
  };

  it('is saved into the store, and the message carries the URL alone', async () => {
    stubCanvas();
    const saveAttachment = vi.fn().mockResolvedValue('attachment://img/aa-1.png');
    (window as unknown as { api: unknown }).api = { saveAttachment };

    let compose: (text: string) => string = () => '';
    function Box(): React.ReactElement {
      const attach = useAttachments();
      compose = attach.withAttachments;
      return (
        <>
          <button
            onClick={() => attach.addFiles([new File(['x'], 'shot.png', { type: 'image/png' })])}
          >
            paste
          </button>
          <AttachmentStrip attach={attach} onOpenDrawing={() => {}} />
        </>
      );
    }
    render(<Box />);
    await userEvent.click(screen.getByRole('button', { name: 'paste' }));

    const thumb = await screen.findByAltText('attached screenshot');
    expect(thumb).toHaveAttribute('src', 'attachment://img/aa-1.png');
    expect(compose('have a look')).toBe(
      'have a look\n\n![screenshot](attachment://img/aa-1.png)\n',
    );

    // The bytes went to the store, downscaled to the 1600px cap and still a PNG,
    // and nothing base64 reached the composed text.
    const [name, bytes] = saveAttachment.mock.calls[0];
    expect(name).toBe('screenshot.png');
    expect(new TextDecoder().decode(bytes)).toBe('encoded 1600x900');
    expect(compose('have a look')).not.toContain('base64');
  });

  it('releases the stored file when the chip comes back off the strip', async () => {
    stubCanvas();
    const saveAttachment = vi.fn().mockResolvedValue('attachment://img/aa-1.png');
    const deleteAttachment = vi.fn().mockResolvedValue(true);
    (window as unknown as { api: unknown }).api = { saveAttachment, deleteAttachment };

    function Box(): React.ReactElement {
      const attach = useAttachments();
      return (
        <>
          <button
            onClick={() => attach.addFiles([new File(['x'], 'shot.png', { type: 'image/png' })])}
          >
            paste
          </button>
          <AttachmentStrip attach={attach} onOpenDrawing={() => {}} />
        </>
      );
    }
    render(<Box />);
    await userEvent.click(screen.getByRole('button', { name: 'paste' }));
    await screen.findByAltText('attached screenshot');

    await userEvent.click(screen.getByTitle('Remove attachment'));
    expect(deleteAttachment).toHaveBeenCalledWith('attachment://img/aa-1.png');
    expect(screen.queryByAltText('attached screenshot')).toBeNull();
  });
});

// A file too big to attach used to say so in a `window.alert`, modal over the
// compose box the human is mid-sentence in. It now says so on the strip, where
// the chip would have gone.
describe('a file the strip refuses', () => {
  const oversized = (): File => {
    const f = new File(['x'], 'huge.zip', { type: 'application/zip' });
    Object.defineProperty(f, 'size', { value: 40 * 1024 * 1024 });
    return f;
  };

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('says why on the strip instead of in a native alert, and can be dismissed', async () => {
    const nativeAlert = vi.fn();
    vi.stubGlobal('alert', nativeAlert);

    function Box(): React.ReactElement {
      const attach = useAttachments();
      return (
        <>
          <button onClick={() => attach.addFiles([oversized()])}>drop</button>
          <AttachmentStrip attach={attach} onOpenDrawing={() => {}} />
        </>
      );
    }
    render(<Box />);
    expect(document.querySelector('.attach-strip'), 'nothing attached yet').toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'drop' }));
    const note = await screen.findByRole('alert');
    expect(note.textContent).toContain('huge.zip');
    expect(note.textContent).toContain('limit 15 MB');
    expect(nativeAlert).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTitle('Dismiss'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelector('.attach-strip'), 'and the empty strip goes away').toBeNull();
  });
});
