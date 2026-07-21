import { describe, expect, it } from 'vitest';
import { mdToHtml } from './markdown';

describe('mdToHtml blockquotes', () => {
  it('renders a `> ` line as a blockquote', () => {
    const html = mdToHtml('> quoted text');
    expect(html).toContain('<blockquote>quoted text</blockquote>');
  });

  it('merges consecutive quote lines into one blockquote', () => {
    const html = mdToHtml('> line one\n> line two');
    expect(html).toContain('<blockquote>line one line two</blockquote>');
  });

  it('supports inline formatting inside a blockquote', () => {
    const html = mdToHtml('> some **bold** text');
    expect(html).toContain('<blockquote>some <strong>bold</strong> text</blockquote>');
  });

  it('does not treat a mid-word > as a blockquote', () => {
    const html = mdToHtml('a > b');
    expect(html).not.toContain('<blockquote>');
  });
});

// Attachments reach the renderer as `attachment://img/<uuid>.<ext>` URLs (the
// orchestrator copies the agent's file out of its container into
// ~/.adoption/attachments and rewrites the Markdown before storage). The
// renderer must turn those into <img> tags the `attachment:` protocol serves.
describe('mdToHtml image handling', () => {
  it('renders an attachment:// image as an <img>', () => {
    const html = mdToHtml('before ![shot](attachment://img/abc-123.png) after');
    expect(html).toContain('<img src="attachment://img/abc-123.png" alt="shot" />');
  });

  it('still renders a human-pasted data: image (for review-UI screenshots)', () => {
    const html = mdToHtml('![x](data:image/png;base64,iVBORw0KGgo=)');
    expect(html).toContain('<img src="data:image/png;base64,iVBORw0KGgo=" alt="x" />');
  });

  it('does not turn a bare file path into an <img> (paths are rewritten host-side)', () => {
    // If host-side extraction ran, no bare path survives; a stray one must not
    // become a broken <img> pointing at the renderer's own origin.
    const html = mdToHtml('![x](.agent/shot.png)');
    expect(html).not.toContain('<img');
  });

  it('shows a notice for a legacy sandbox-file: reference', () => {
    const html = mdToHtml('![x](sandbox-file:.agent/shot.png)');
    expect(html).toContain('md-broken-img');
    expect(html).not.toContain('<img');
  });

  it('does not wrap a single standalone image in a row', () => {
    const html = mdToHtml('![x](attachment://img/a.png)');
    expect(html).not.toContain('md-img-row');
    expect(html).toContain('<img src="attachment://img/a.png" alt="x" />');
  });

  it('wraps consecutive image-only lines in a side-by-side row', () => {
    const html = mdToHtml(
      '![before](attachment://img/a.png)\n![after](attachment://img/b.png)',
    );
    expect(html).toContain(
      '<div class="md-img-row"><img src="attachment://img/a.png" alt="before" />' +
        '<img src="attachment://img/b.png" alt="after" /></div>',
    );
  });

  it('wraps consecutive image-only paragraphs (separated by a blank line) in a row', () => {
    const html = mdToHtml(
      '![before](attachment://img/a.png)\n\n![after](attachment://img/b.png)',
    );
    expect(html).toContain('<div class="md-img-row">');
    expect(html).toContain('<img src="attachment://img/a.png" alt="before" />');
    expect(html).toContain('<img src="attachment://img/b.png" alt="after" />');
  });

  it('does not merge an image paragraph followed by a text paragraph', () => {
    const html = mdToHtml('![x](attachment://img/a.png)\n\nsome text after');
    expect(html).not.toContain('md-img-row');
  });
});
