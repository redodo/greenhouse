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
});

// A file too big to attach used to say so in a `window.alert`, fired from
// inside a compose box the human is mid-sentence in — which is the worst place
// for a native modal (app/README.md, "When typing stops working"). It now says
// so on the strip, where the chip would have gone.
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
