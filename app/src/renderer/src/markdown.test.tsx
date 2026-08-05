import { describe, expect, it } from 'vitest';
import { docImageSrcs, mdToHtml } from './markdown';

// Rendered Markdown is markup, so the whitespace *between* its tags carries no
// meaning (`.md` sets `white-space: normal` precisely so it doesn't). Assert
// through this wherever the only thing at stake is which block the content
// landed in, not how the emitter happened to break its lines.
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

describe('mdToHtml blockquotes', () => {
  it('renders a `> ` line as a blockquote', () => {
    expect(flat(mdToHtml('> quoted text'))).toContain('<blockquote> <p>quoted text</p> </blockquote>');
  });

  it('merges consecutive quote lines into one blockquote', () => {
    expect(flat(mdToHtml('> line one\n> line two'))).toContain(
      '<blockquote> <p>line one line two</p> </blockquote>',
    );
  });

  it('supports inline formatting inside a blockquote', () => {
    expect(flat(mdToHtml('> some **bold** text'))).toContain(
      '<blockquote> <p>some <strong>bold</strong> text</p> </blockquote>',
    );
  });

  it('does not treat a mid-word > as a blockquote', () => {
    const html = mdToHtml('a > b');
    expect(html).not.toContain('<blockquote>');
  });
});

describe('mdToHtml emphasis', () => {
  it('renders bold and italic spans', () => {
    expect(mdToHtml('**bold** and *italic*')).toContain(
      '<strong>bold</strong> and <em>italic</em>',
    );
  });

  it('keeps two bold spans on one line separate', () => {
    expect(mdToHtml('**a** in between **b**')).toContain(
      '<strong>a</strong> in between <strong>b</strong>',
    );
  });

  it('nests an italic span inside a bold one', () => {
    expect(mdToHtml('**Capturing *every* variable, not just the clicked one**')).toContain(
      '<strong>Capturing <em>every</em> variable, not just the clicked one</strong>',
    );
  });

  it('does not read a stray ** as an italic delimiter', () => {
    const html = mdToHtml('2 ** 3 and 4 * 5');
    expect(html).not.toContain('<em>');
    expect(html).toContain('2 ** 3 and 4 * 5');
  });

  it('nests an italic span that ends where the bold one does', () => {
    expect(mdToHtml('**bold and *emphatic***')).toContain(
      '<strong>bold and <em>emphatic</em></strong>',
    );
  });
});

// The output goes into the DOM through dangerouslySetInnerHTML, and the parser
// is now a third-party one that passes HTML through by default. What makes this
// safe is no longer "the source was escaped first" but "no token renders as
// live markup" (AppRenderer.html) — so it gets its own tests.
describe('mdToHtml is inert against HTML in the source', () => {
  it('escapes a raw tag instead of rendering it', () => {
    const html = mdToHtml('hi <script>alert(1)</script> there');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script');
  });

  it('escapes an inline event handler', () => {
    const html = mdToHtml('<img src=x onerror=alert(1)>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('escapes a block-level HTML element', () => {
    const html = mdToHtml('<div onclick="steal()">\n\ntext\n\n</div>');
    expect(html).not.toContain('<div');
    expect(html).toContain('&lt;div');
  });

  it('does not emit an <a> for a javascript: link', () => {
    // eslint-disable-next-line no-script-url
    const html = mdToHtml('[click](javascript:alert(1))');
    expect(html).not.toContain('<a href');
    expect(html).not.toContain('md-doc-ref');
  });
});

// Everything the hand-rolled parser this replaced could not do. Each of these
// used to render as visible syntax, or (worse) as broken markup.
describe('mdToHtml CommonMark coverage', () => {
  it('nests a sub-list inside its parent item', () => {
    const html = flat(mdToHtml('- a\n  - b\n- c'));
    expect(html).toContain('<li>a<ul> <li>b</li> </ul> </li>');
    expect(html).not.toContain('<p>- b</p>');
  });

  it('honours a backslash escape', () => {
    const html = mdToHtml('a \\*not italic\\* b');
    expect(html).not.toContain('<em>');
    expect(html).toContain('a *not italic* b');
  });

  it('keeps emphasis markers inside inline code literal', () => {
    expect(mdToHtml('`a * b` and `**c**`')).toContain(
      '<code>a * b</code> and <code>**c**</code>',
    );
  });

  it('does not interleave an emphasis span with a code span', () => {
    // The old parser emitted `x <code><em></code> y </em> z *` here — not just
    // wrong, but invalid markup the browser then re-nested on its own.
    const html = mdToHtml('x `*` y * z *');
    expect(html).toContain('<code>*</code>');
    expect(html).not.toContain('<em>');
  });

  it('renders underscore emphasis', () => {
    expect(mdToHtml('this _is_ emphasis')).toContain('this <em>is</em> emphasis');
  });

  it('renders h5 and h6', () => {
    expect(mdToHtml('##### five')).toContain('<h5>five</h5>');
    expect(mdToHtml('###### six')).toContain('<h6>six</h6>');
  });

  it('renders a task list', () => {
    const html = mdToHtml('- [ ] todo\n- [x] done');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('checked=""');
    expect(html).not.toContain('[ ] todo');
  });

  it('resolves a reference-style link', () => {
    const html = mdToHtml('[a][1]\n\n[1]: https://example.com');
    expect(html).toContain('<a href="https://example.com"');
    expect(html).not.toContain('[a][1]');
  });

  it('autolinks a bare URL but leaves a bare email as text', () => {
    expect(mdToHtml('see https://example.com now')).toContain(
      '<a href="https://example.com" target="_blank" rel="noreferrer">https://example.com</a>',
    );
    // A forced commit identity in prose is not a link anyone can follow.
    const mail = mdToHtml('commits as agent@greenhouse.local here');
    expect(mail).not.toContain('mailto:');
    expect(mail).toContain('agent@greenhouse.local');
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

  // `text` immediately followed by `---` is a setext heading in CommonMark, not
  // a paragraph and a rule — the same thing GitHub renders. A `---` meant as a
  // separator has a blank line above it (every other case here).
  it('underlines the line above it as a heading when there is no blank line', () => {
    const html = mdToHtml('above\n---\nbelow');
    expect(html).toContain('<h2>above</h2>');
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
    const html = flat(mdToHtml('- first line\n  second line\n- next item'));
    expect(html).toContain('<li>first line second line</li>');
    expect(html).toContain('<li>next item</li>');
  });

  it('keeps bold spanning a line break inside a list item', () => {
    const html = flat(mdToHtml('- **bold over\ntwo lines** and the rest'));
    expect(html).toContain('<li><strong>bold over two lines</strong> and the rest</li>');
  });

  it('joins a wrapped numbered item too', () => {
    expect(flat(mdToHtml('1. wrapped\n   over lines'))).toContain('<li>wrapped over lines</li>');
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
    expect(flat(mdToHtml('one line\ncontinued here'))).toContain('<p>one line continued here</p>');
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

// An audio/video attachment (mcp-contract.md §7 "Audio & video"): a clip the
// agent copied out into `attachment://media/<uuid>.<ext>`, or one the human
// dropped into a compose box (the `file` bucket). Either way it must render as a
// real player rather than the inert file chip or a broken <img> — the extension,
// not the bucket, is what decides, and both the image and the link form of the
// reference are accepted.
describe('mdToHtml media attachments', () => {
  it('plays a video written in the image form', () => {
    const html = mdToHtml('Recorded it: ![the flow](attachment://media/abc-123.webm)');
    expect(html).toContain(
      '<video class="md-media-player" controls preload="metadata" ' +
        'src="attachment://media/abc-123.webm"></video>',
    );
    expect(html).toContain('md-media-video');
    expect(html).toContain('<span class="md-media-name">the flow</span>');
    expect(html).not.toContain('<img');
  });

  it('plays a clip written in the link form, labelled with the link text', () => {
    const html = mdToHtml('[narration.wav](attachment://media/abc-123.wav)');
    expect(html).toContain('md-media-audio');
    expect(html).toContain('<audio class="md-media-player" controls preload="metadata"');
    expect(html).toContain('<span class="md-media-name">narration.wav</span>');
    expect(html).not.toContain('md-file-chip');
  });

  it('plays a human-dropped mp3 out of the shared file bucket', () => {
    const html = mdToHtml('[voice.mp3](attachment://file/abc-123.mp3)');
    expect(html).toContain('md-media-audio');
    expect(html).toContain('src="attachment://file/abc-123.mp3"');
    expect(html).not.toContain('md-file-chip');
  });

  it('renders a caption-less reference as the player alone', () => {
    const html = mdToHtml('![](attachment://media/abc-123.mp3)');
    expect(html).toContain('<audio class="md-media-player"');
    expect(html).not.toContain('md-media-name');
  });

  it('leaves any other file type to the chip, and any other scheme alone', () => {
    expect(mdToHtml('[clip.mov](attachment://file/abc-123.mov)')).toContain('md-file-chip');
    // No network media either — same rule the review's images follow.
    expect(mdToHtml('[clip](https://example.com/a.mp3)')).toContain('<a href=');
    expect(mdToHtml('[clip](https://example.com/a.mp3)')).not.toContain('<audio');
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

  // A label is link text like any other, so the markup in it renders: this repo's
  // docs cite each other with the filename set as code, and a doc reference is
  // styled for that (`.md-doc-name code`). The attribute half of the label stays
  // plain text — it's a title and a data-* the click handler reads.
  it("renders the markup in a reference's label, not its source", () => {
    const html = mdToHtml('see [`review-view.md`](./review-view.md) §8');
    expect(html).toContain('<span class="md-doc-name"><code>review-view.md</code></span>');
    expect(html).toContain('data-doc-label="review-view.md"');
    expect(html).not.toContain('`review-view.md`');
  });

  it('renders emphasis in a file chip label too', () => {
    expect(mdToHtml('[**big**.bin](attachment://file/abc-123.bin)')).toContain(
      '<span class="md-file-name"><strong>big</strong>.bin</span>',
    );
  });

  it('keeps a label inert: raw HTML in it is text, not markup', () => {
    const html = mdToHtml('[<img src=x onerror=alert(1)>](./notes.md)');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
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
