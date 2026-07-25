import React, { useState } from 'react';
import ImageModal from './ImageModal';
import DocSheet from './DocSheet';
import { highlightFencedCode } from './highlight';

// Minimal, dependency-free, XSS-safe Markdown → HTML for agent-authored review
// summaries. The whole source is HTML-escaped FIRST, so the only tags in the
// output are the ones we insert; combined with the renderer CSP (script-src
// 'self') this is safe to inject. Supports: fenced code, #/##/### headings,
// bold, italic, strikethrough, inline code, http(s) links, data:/attachment: images
// (screenshots — see mcp-contract.md "Screenshots"), data:/attachment: file
// attachments (rendered as filename chips), -/1. lists, and GFM tables. Fenced code is
// syntax-highlighted via the shared highlight.ts helper (same tokenizer/theme as
// the diff and Codebase surfaces), keyed off the fence's info-string language.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Inverse of escapeHtml. The whole source is escaped up front (below), but a
// fenced code block's body must be handed to the syntax highlighter as RAW code
// — hljs re-escapes its own output, so this stays XSS-safe. `&amp;` last, to
// mirror escapeHtml doing `&` first.
function unescapeHtml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

// Screenshots travel as Markdown images. An agent's attachment is an
// `attachment://` URL (the orchestrator copied the file out of the container
// into ~/.greenhouse/attachments and rewrote the Markdown — see mcp-contract.md
// "Screenshots"); a human-pasted screenshot from the review UI is a data: URI.
// Both match the renderer's img-src CSP (`'self' data: attachment:`) — no remote
// image loading. Matched before the link syntax below (which would otherwise
// treat `![alt](url)` as a stray `!` plus a link).
function image(s: string): string {
  return s
    // An image opened but never closed — e.g. the agent got cut off mid-
    // base64 — has no ')' left to match, so it would otherwise fall through
    // to inline() and dump tens of KB of raw base64 as visible text. Catch it
    // first and show a short notice instead.
    .replace(
      /!\[([^\]]*)\]\(data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]*$/,
      () => '<span class="md-broken-img">⚠ image was cut off and can’t be shown</span>',
    )
    .replace(
      /!\[([^\]]*)\]\((data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+)\)/g,
      // No `loading="lazy"`: these are data: URIs already fully inline in the
      // DOM (no network fetch to defer), so lazy-loading only delays the
      // decode until the element nears the viewport — which raced with
      // scroll-position restoration in the conversation pane (the image's
      // height was still unknown when we tried to restore scrollTop).
      (_m, alt, u) => `<img src="${u}" alt="${alt}" />`,
    )
    // Agent attachments: the orchestrator copied the referenced file out of the
    // container into ~/.greenhouse/attachments and rewrote the Markdown to this
    // `attachment://img/<uuid>.<ext>` URL, served by the main process's
    // `attachment:` protocol (see app/src/main/index.ts, matched by the img-src
    // CSP). No `loading="lazy"` for the same scroll-restore reason as above.
    .replace(
      /!\[([^\]]*)\]\((attachment:\/\/[^\s)]+)\)/g,
      (_m, alt, u) => `<img src="${u}" alt="${alt}" />`,
    )
    // A legacy `sandbox-file:` / bare-path reference from an older orchestrator
    // build that isn't a resolvable image here (attachments are now copied out
    // host-side into `attachment://` URLs before storage). Show a clear notice
    // instead of the raw, meaningless markdown syntax.
    .replace(
      /!\[([^\]]*)\]\(sandbox-file:[^)\s]*\)/g,
      () => '<span class="md-broken-img">⚠ screenshot reference could not be resolved</span>',
    );
}

// A regular-file attachment (mcp-contract.md §7): the human attached a
// non-image file, serialized as a Markdown *link* (not an image) whose target is
// an inline `data:` URI (or an `attachment://` URL). It has no preview — render
// a chip showing just the filename+extension (the link text). The data: URI
// itself never enters the DOM (it can be tens of MB of base64); only the name
// does. Matched before the http(s) link rule in inline() below.
const FILE_CHIP_ICON =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M6 2.5h8l4 4V21a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z" />' +
  '<path d="M14 2.5V7h4" /></svg>';
function fileAttachment(s: string): string {
  return (
    s
      // A file link cut off mid-base64 (no ')' to close) would otherwise dump
      // raw base64 as visible text — show a short notice instead.
      .replace(
        /\[([^\]]*)\]\(data:[^);\s]+;base64,[A-Za-z0-9+/=]*$/,
        () => '<span class="md-broken-img">⚠ file attachment was cut off</span>',
      )
      .replace(
        /\[([^\]]+)\]\((?:data:[^)\s]+|attachment:\/\/[^)\s]+)\)/g,
        (_m, name) =>
          `<span class="md-file-chip">${FILE_CHIP_ICON}<span class="md-file-name">${name}</span></span>`,
      )
  );
}

// A Markdown *document* reference (mcp-contract.md §7): the agent linked a `.md`
// file **in the repo**, the orchestrator snapshotted it into the attachments
// store and rewrote the link to
// `[label](attachment://doc/<uuid>.md "the/repo/path.md")` — the Markdown title
// carrying the file's repo-relative path, which is what identifies the doc (the
// human can open the same file in the diff) and what the sheet uses as its
// header. Render it as an ordinary inline link with a doc icon in front of it —
// the Markdown component below opens the doc rendered in a side sheet
// (DocSheet.tsx), keeping a long write-up out of the reply itself. It's a
// <button> rather than an <a> because it opens a sheet instead of navigating
// (styled as a link, see .md-doc-ref). A human-attached `.md` file
// (`attachment://file/<uuid>.md`) is read the same way — it has no repo path, so
// the sheet falls back to the link's label. Matched before fileAttachment, which
// would otherwise claim these links.
const DOC_CHIP_ICON =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M6 2.5h8l4 4V21a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z" />' +
  '<path d="M14 2.5V7h4" /><path d="M8.5 12h7" /><path d="M8.5 15.5h7" /><path d="M8.5 19h4" /></svg>';
const DOC_REF_RE =
  /\[([^\]]*)\]\((attachment:\/\/(?:doc|file)\/[^)\s]*\.(?:md|markdown))(?:\s+&quot;(.*?)&quot;)?\)/gi;
function docRef(s: string): string {
  return s.replace(
    DOC_REF_RE,
    // The whole source was HTML-escaped up front (so the title's quotes arrive as
    // `&quot;`) — label, URL and path are all safe to interpolate here.
    (_m, label, url, docPath) =>
      `<button type="button" class="md-doc-ref" data-doc="${url}" data-doc-label="${label}"` +
      (docPath ? ` data-doc-path="${docPath}"` : '') +
      ` title="${docPath || label}">` +
      `${DOC_CHIP_ICON}<span class="md-doc-name">${label || docPath || 'Document'}</span></button>`,
  );
}

function inline(s: string): string {
  return fileAttachment(docRef(image(s)))
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      (_m, t, u) => `<a href="${u}" target="_blank" rel="noreferrer">${t}</a>`,
    )
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
}

// --- GFM tables -----------------------------------------------------------
// Split a table row into trimmed cells, tolerating optional leading/trailing
// pipes. (Escaped \| is rare in agent summaries; not handled.)
function splitRow(s: string): string[] {
  let t = s.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  return t.split('|').map((c) => c.trim());
}
// A delimiter row is all cells like ---, :---, ---:, :---:.
function isTableDelim(s: string): boolean {
  if (!s || !s.includes('-')) return false;
  const cells = splitRow(s);
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));
}
// header line + following delimiter line = the start of a table.
function isTableStart(lines: string[], i: number): boolean {
  return i + 1 < lines.length && lines[i].includes('|') && isTableDelim(lines[i + 1]);
}
function alignAttr(cell: string): string {
  const l = cell.startsWith(':');
  const r = cell.endsWith(':');
  const a = l && r ? 'center' : r ? 'right' : l ? 'left' : '';
  return a ? ` style="text-align:${a}"` : '';
}

// A block is "image-only" if it's a paragraph made up of nothing but <img>
// tags (and whitespace) — i.e. every line in it was a bare `![alt](url)`.
const IMG_ONLY_P = /^<p>(?:\s*<img\b[^>]*>)+\s*<\/p>$/;
const IMG_TAG = /<img\b[^>]*>/g;

// Screenshots are commonly attached as a run of consecutive image-only
// paragraphs (e.g. a before/after pair). Group each such run into one flex
// row (`.md-img-row`, styles.css) so they lay out side by side when they fit
// and wrap otherwise, instead of stacking full-width one per line. A run of
// exactly one image is left as a plain paragraph — no row wrapper needed.
function collapseImageRows(blocks: string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < blocks.length) {
    if (!IMG_ONLY_P.test(blocks[i])) {
      out.push(blocks[i]);
      i++;
      continue;
    }
    const start = i;
    const imgs: string[] = [];
    while (i < blocks.length && IMG_ONLY_P.test(blocks[i])) {
      imgs.push(...(blocks[i].match(IMG_TAG) || []));
      i++;
    }
    out.push(imgs.length > 1 ? `<div class="md-img-row">${imgs.join('')}</div>` : blocks[start]);
  }
  return out;
}

export function mdToHtml(src: string): string {
  const lines = escapeHtml(src || '').split('\n');
  const out: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  const closeList = () => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      closeList();
      const info = line.slice(3).trim(); // fence info-string → language
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(`<pre><code>${highlightFencedCode(unescapeHtml(buf.join('\n')), info)}</code></pre>`);
      continue;
    }
    if (isTableStart(lines, i)) {
      closeList();
      const header = splitRow(line);
      const aligns = splitRow(lines[i + 1]);
      i += 2;
      const th = header.map((c, k) => `<th${alignAttr(aligns[k] ?? '')}>${inline(c)}</th>`).join('');
      const rows: string[] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitRow(lines[i]);
        const tds = header
          .map((_, k) => `<td${alignAttr(aligns[k] ?? '')}>${inline(cells[k] ?? '')}</td>`)
          .join('');
        rows.push(`<tr>${tds}</tr>`);
        i++;
      }
      out.push(
        `<table class="md-table"><thead><tr>${th}</tr></thead><tbody>${rows.join('')}</tbody></table>`,
      );
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      closeList();
      out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
      i++;
      continue;
    }
    const bq = line.match(/^&gt;\s?(.*)$/);
    if (bq) {
      closeList();
      const buf = [bq[1]];
      i++;
      while (i < lines.length) {
        const next = lines[i].match(/^&gt;\s?(.*)$/);
        if (!next) break;
        buf.push(next[1]);
        i++;
      }
      out.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`);
      continue;
    }
    const ul = line.match(/^[-*]\s+(.*)$/);
    if (ul) {
      if (list !== 'ul') {
        closeList();
        out.push('<ul>');
        list = 'ul';
      }
      out.push(`<li>${inline(ul[1])}</li>`);
      i++;
      continue;
    }
    const ol = line.match(/^\d+\.\s+(.*)$/);
    if (ol) {
      if (list !== 'ol') {
        closeList();
        out.push('<ol>');
        list = 'ol';
      }
      out.push(`<li>${inline(ol[1])}</li>`);
      i++;
      continue;
    }
    if (!line.trim()) {
      closeList();
      i++;
      continue;
    }
    closeList();
    const para = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s|[-*]\s|\d+\.\s|```|&gt;)/.test(lines[i]) &&
      !isTableStart(lines, i)
    ) {
      para.push(lines[i++]);
    }
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  closeList();
  return collapseImageRows(out).join('\n');
}

export function Markdown({ source }: { source: string }): React.ReactElement {
  const [enlarged, setEnlarged] = useState<{ src: string; rect: DOMRect } | null>(null);
  const [doc, setDoc] = useState<{ url: string; title: string; isPath: boolean } | null>(null);
  return (
    <>
      <div
        className="md"
        onClick={(e) => {
          const target = e.target as HTMLElement;
          // A doc reference (docRef above) — open the referenced Markdown
          // rendered in the side sheet. closest(), since the click usually lands
          // on its icon or label span.
          const ref = target.closest?.('.md-doc-ref') as HTMLElement | null;
          if (ref?.dataset.doc) {
            // Header = the doc's repo path; only a human-attached .md (no repo
            // path) falls back to the link's own label.
            setDoc({
              url: ref.dataset.doc,
              title: ref.dataset.docPath || ref.dataset.docLabel || 'Document',
              isPath: !!ref.dataset.docPath,
            });
            return;
          }
          if (target.tagName === 'IMG') {
            const img = target as HTMLImageElement;
            setEnlarged({ src: img.src, rect: img.getBoundingClientRect() });
          }
        }}
        dangerouslySetInnerHTML={{ __html: mdToHtml(source) }}
      />
      {enlarged && (
        <ImageModal
          src={enlarged.src}
          sourceRect={enlarged.rect}
          onClose={() => setEnlarged(null)}
        />
      )}
      {doc && (
        <DocSheet
          url={doc.url}
          title={doc.title}
          isPath={doc.isPath}
          onClose={() => setDoc(null)}
          // The doc is itself agent-authored Markdown, so it renders through
          // this very component (images inside it stay clickable/enlargeable).
          // Passed as a prop rather than imported by DocSheet, which would make
          // the two modules import each other.
          renderBody={(text) => <Markdown source={text} />}
        />
      )}
    </>
  );
}
