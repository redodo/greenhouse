import { describe, expect, it } from 'vitest';
import { mdToHtml } from './markdown';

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
});
