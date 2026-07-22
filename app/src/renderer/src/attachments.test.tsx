import { describe, expect, it } from 'vitest';
import { splitAttachments } from './attachments';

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
