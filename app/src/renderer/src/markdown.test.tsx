import { describe, expect, it } from 'vitest';
import { docImageSrcs, mdToHtml } from './markdown';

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

describe('mdToHtml thematic breaks', () => {
  it('renders a --- line as an <hr>', () => {
    expect(mdToHtml('above\n\n---\n\nbelow')).toContain('<hr />');
  });

  it('accepts the *** and ___ forms, and longer runs', () => {
    for (const rule of ['***', '___', '-----']) {
      expect(mdToHtml(`a\n\n${rule}\n\nb`)).toContain('<hr />');
    }
  });

  it('ends the paragraph above it instead of joining it', () => {
    const html = mdToHtml('above\n---\nbelow');
    expect(html).toContain('<p>above</p>');
    expect(html).toContain('<hr />');
    expect(html).toContain('<p>below</p>');
  });

  it('closes an open list', () => {
    expect(mdToHtml('- one\n\n---\n\nafter')).toContain('</ul>\n<hr />');
  });

  it('does not mistake a table delimiter row for one', () => {
    const html = mdToHtml('| a | b |\n| --- | --- |\n| 1 | 2 |');
    expect(html).not.toContain('<hr />');
    expect(html).toContain('<table');
  });

  it('leaves a --- inside a fenced block alone', () => {
    expect(mdToHtml('```\n---\n```')).not.toContain('<hr />');
  });
});

// A hard-wrapped list item or paragraph is one block, however the source split
// it across lines — rendering each line separately used to break any inline
// span that crossed the wrap (a `**bold**` opened on one line and closed on the
// next showed its `**` as text).
describe('mdToHtml lazy continuation', () => {
  it('joins a wrapped list item into one <li>', () => {
    const html = mdToHtml('- first line\n  second line\n- next item');
    expect(html).toContain('<li>first line second line</li>');
    expect(html).toContain('<li>next item</li>');
  });

  it('keeps bold spanning a line break inside a list item', () => {
    const html = mdToHtml('- **bold over\ntwo lines** and the rest');
    expect(html).toContain('<li><strong>bold over two lines</strong> and the rest</li>');
  });

  it('joins a wrapped numbered item too', () => {
    expect(mdToHtml('1. wrapped\n   over lines')).toContain('<li>wrapped over lines</li>');
  });

  it('stops a list item at a blank line', () => {
    const html = mdToHtml('- item\n\nnot the item');
    expect(html).toContain('<li>item</li>');
    expect(html).toContain('<p>not the item</p>');
  });

  it('stops a list item at the next block, not just the next item', () => {
    const html = mdToHtml('- item\n## heading');
    expect(html).toContain('<li>item</li>');
    expect(html).toContain('<h2>heading</h2>');
  });

  it('still joins a wrapped paragraph', () => {
    expect(mdToHtml('one line\ncontinued here')).toContain('<p>one line continued here</p>');
  });
});

// Attachments reach the renderer as `attachment://img/<uuid>.<ext>` URLs (the
// orchestrator copies the agent's file out of its container into
// ~/.greenhouse/attachments and rewrites the Markdown before storage). The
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

// An image a repo doc embeds in its own committed body (`![alt](./flow.svg)`).
// There is no host-side rewrite for these, so the render pass takes the bytes as
// an `images` map keyed by the src exactly as written (useDocImages fills it) —
// and without that map (ordinary reply text) the syntax must stay untouched.
describe('mdToHtml doc images', () => {
  const images = { './flow.svg': 'data:image/svg+xml;base64,PHN2Zy8+' };

  it('renders a resolved doc image as an <img> with the data it was read as', () => {
    const html = mdToHtml('the shape:\n\n![the flow](./flow.svg)', { images });
    expect(html).toContain('<img src="data:image/svg+xml;base64,PHN2Zy8+" alt="the flow" />');
    expect(html).not.toContain('md-doc-ref');
  });

  it('does not leave a stray `!` and a file chip behind (the bug this fixes)', () => {
    const html = mdToHtml('![the flow](./flow.svg)', { anyExt: true, images });
    expect(html).not.toContain('md-doc-ref');
    expect(html).not.toMatch(/!\s*<(button|span)/);
  });

  it('shows a placeholder while the read is still in flight', () => {
    const html = mdToHtml('![the flow](./flow.svg)', { images: {} });
    expect(html).toContain('md-img-pending');
    expect(html).not.toContain('<img');
  });

  it('shows a notice when the file could not be read', () => {
    const html = mdToHtml('![the flow](./flow.svg)', { images: { './flow.svg': null } });
    expect(html).toContain('md-broken-img');
    expect(html).not.toContain('<img');
  });

  it('keeps a relative image path inert in ordinary text (no doc to resolve it against)', () => {
    const html = mdToHtml('![the flow](./flow.svg)');
    expect(html).not.toContain('<img');
    expect(html).toContain('./flow.svg');
  });

  it('leaves an attachment:// image to the attachment pass even inside a doc', () => {
    const html = mdToHtml('![shot](attachment://img/a.png)', { images });
    expect(html).toContain('<img src="attachment://img/a.png" alt="shot" />');
  });

  it('tolerates a title after the src', () => {
    const html = mdToHtml('![the flow](./flow.svg "How it flows")', { images });
    expect(html).toContain('<img src="data:image/svg+xml;base64,PHN2Zy8+" alt="the flow" />');
  });
});

describe('docImageSrcs', () => {
  it('finds each embedded image once, and nothing else', () => {
    expect(
      docImageSrcs(
        '![a](./one.svg)\n![b](../img/two.png)\n![a again](./one.svg)\n' +
          '![remote](https://example.com/x.png)\n![shot](attachment://img/a.png)\n' +
          'and [a doc](./notes.md)',
      ),
    ).toEqual(['./one.svg', '../img/two.png']);
  });
});

// A regular (non-image) file attaches as a Markdown *link* whose target is an
// inline data: URI (a human paste) or a stored attachment:// URL, with the
// filename as the link text. The renderer shows it as a filename chip with no
// preview — and, crucially, never dumps the (possibly huge) data: URI into the
// DOM as visible text.
describe('mdToHtml file attachments', () => {
  it('renders a data: file link as a filename chip, not a broken link', () => {
    const html = mdToHtml('[input.csv](data:text/csv;base64,YSxiLGMK)');
    expect(html).toContain('md-file-chip');
    expect(html).toContain('<span class="md-file-name">input.csv</span>');
    // the base64 payload must not leak into the rendered output as text
    expect(html).not.toContain('YSxiLGMK');
    expect(html).not.toContain('<img');
  });

  it('renders an attachment:// file link as a filename chip', () => {
    const html = mdToHtml('[data.json](attachment://file/abc-123.json)');
    expect(html).toContain('md-file-chip');
    expect(html).toContain('<span class="md-file-name">data.json</span>');
    expect(html).not.toContain('<img');
  });

  it('keeps a screenshot image and a file chip side by side in one block', () => {
    const html = mdToHtml(
      '![screenshot](data:image/png;base64,iVBORw0KGgo=)\n[notes.txt](data:text/plain;base64,aGk=)',
    );
    expect(html).toContain('<img src="data:image/png;base64,iVBORw0KGgo=" alt="screenshot" />');
    expect(html).toContain('<span class="md-file-name">notes.txt</span>');
  });

  it('shows a notice for a file link cut off mid-base64 instead of dumping text', () => {
    const html = mdToHtml('[big.bin](data:application/octet-stream;base64,QUJD');
    expect(html).toContain('md-broken-img');
    expect(html).not.toContain('QUJD');
  });

  it('leaves an ordinary http(s) link alone', () => {
    const html = mdToHtml('see [the docs](https://example.com/x)');
    expect(html).toContain('<a href="https://example.com/x"');
    expect(html).not.toContain('md-file-chip');
  });
});

// A Markdown doc reference (mcp-contract.md §7): the agent linked a `.md` file in
// the repo, the orchestrator snapshotted it into the attachments store and rewrote
// the link to `[label](attachment://doc/<uuid>.md "repo/path.md")`. It must render
// as a clickable inline link (opening DocSheet) carrying that path, not as a plain
// link or an inert file chip.
describe('mdToHtml doc references', () => {
  it('renders an attachment://doc link as a clickable doc reference', () => {
    const html = mdToHtml(
      'details in [Design notes](attachment://doc/abc-123.md "design/notes.md")',
    );
    expect(html).toContain('class="md-doc-ref" data-doc="attachment://doc/abc-123.md"');
    expect(html).toContain('data-doc-label="Design notes"');
    expect(html).toContain('<span class="md-doc-name">Design notes</span>');
    expect(html).not.toContain('md-file-chip');
  });

  it("carries the doc's repo path from the link title, for the sheet header", () => {
    const html = mdToHtml('[Design notes](attachment://doc/abc-123.md "design/notes.md")');
    expect(html).toContain('data-doc-path="design/notes.md"');
    expect(html).toContain('title="design/notes.md"');
    // The title is consumed as the path, never left as visible text.
    expect(html).not.toContain('&quot;design/notes.md&quot;');
  });

  it('renders a human-attached .md file as a doc reference too (no repo path)', () => {
    const html = mdToHtml('[notes.md](attachment://file/abc-123.md)');
    expect(html).toContain('class="md-doc-ref" data-doc="attachment://file/abc-123.md"');
    expect(html).not.toContain('data-doc-path');
    expect(html).not.toContain('md-file-chip');
  });

  it('falls back to the path, then a generic name, for an unlabelled reference', () => {
    expect(mdToHtml('[](attachment://doc/abc-123.md "design/notes.md")')).toContain(
      '<span class="md-doc-name">design/notes.md</span>',
    );
    expect(mdToHtml('[](attachment://doc/abc-123.md)')).toContain(
      '<span class="md-doc-name">Document</span>',
    );
  });

  it('leaves a non-Markdown attachment link as a plain file chip', () => {
    const html = mdToHtml('[data.json](attachment://file/abc-123.json)');
    expect(html).not.toContain('md-doc-ref');
    expect(html).toContain('md-file-chip');
  });

  it('does not turn an image into a doc chip', () => {
    const html = mdToHtml('![shot](attachment://img/abc-123.png)');
    expect(html).not.toContain('md-doc-ref');
    expect(html).toContain('<img src="attachment://img/abc-123.png"');
  });
});
