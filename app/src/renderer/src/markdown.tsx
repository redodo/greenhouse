import React, { useEffect, useRef, useState } from 'react';
import ImageModal from './ImageModal';
import { parseRepoFileUrl, resolveRepoPath, type RenderMarkdown } from './FileSheet';
import SheetStack from './sheet-stack';
import type { FileLinkContext, FileTarget, SheetApi } from './sheets';
import { highlightFencedCode } from './highlight';
import type { RequestRef } from './env';
import { REQUEST_REF_TOKEN, useRequestPeek, useRequestRefs } from './request-ref';
import { IMAGE_EXT, peekImageFile, readImageFile, type ImageFileSource } from './image-file';
import { isSuggestionFence, suggestionHtml, type SuggestionBase } from './suggestion';

// What the two rendering passes below take: `anyExt` widens which links are
// openable (a doc's own body, see bareFileRef), `refs` are the resolved request
// references to link (linkifyRequestRefs), `images` are the doc's own embedded
// images, already read out of the repo (docImage/useDocImages), `suggestBase` are
// the lines a ```suggestion block in this text proposes to replace
// (suggestion.ts).
type MdOptions = {
  anyExt?: boolean;
  refs?: Record<string, RequestRef>;
  images?: Record<string, string | null>;
  suggestBase?: SuggestionBase;
};

// Minimal, dependency-free, XSS-safe Markdown → HTML for agent-authored review
// summaries. The whole source is HTML-escaped FIRST, so the only tags in the
// output are the ones we insert; combined with the renderer CSP (script-src
// 'self') this is safe to inject. Supports: fenced code, #/##/### headings,
// bold, italic, strikethrough, inline code, http(s) links, data:/attachment: images
// (screenshots — see mcp-contract.md "Screenshots"), data:/attachment: file
// attachments (rendered as filename chips), -/1. lists (multi-line items included),
// --- thematic breaks, and GFM tables. Fenced code is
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

// An image a Markdown *document* embeds in its own committed body — a design
// doc's `![alt](./flow.svg)`. There is no host-side rewrite for these (unlike an
// agent's attachment, which is copied out of the container at signal time): the
// path is raw repo content, so it only means anything for a doc being read out
// of a repo, and it's resolved live against that doc's own (project, revision,
// directory) — the same `fileContext` a relative *link* in the body resolves
// against (bareFileRef). The bytes come back from the orchestrator as a `data:`
// URI (useDocImages below); `images` maps the src exactly as written to that
// URI, or to `null` if the file couldn't be read. A src that isn't in the map
// yet is still in flight, and renders as a placeholder of the same shape as the
// notice, so a failed read doesn't reflow what's around it.
//
// Only the image extensions the rest of the pipeline accepts are matched (the
// same IMAGE_EXT an image *file* is previewed for), so an ordinary
// `![alt](something)` in reply text — no doc, nothing to resolve against — is
// left exactly as it was.
const DOC_IMAGE_RE = new RegExp(
  String.raw`!\[([^\]]*)\]\((?!https?:|data:|attachment:|sandbox-file:)([^)\s]+\.(?:${IMAGE_EXT}))[^)]*\)`,
  'gi',
);

// The srcs a doc embeds, in the order written, deduplicated — what useDocImages
// reads. Exported for the hook (and its test), which works on the raw source
// while the render pass works on the HTML-escaped copy: a path has nothing in it
// that escaping changes, so the two agree on the keys.
export function docImageSrcs(source: string): string[] {
  return [...new Set([...String(source || '').matchAll(DOC_IMAGE_RE)].map((m) => m[2]))];
}

function docImage(s: string, opts?: MdOptions): string {
  if (!opts?.images) return s;
  const images = opts.images;
  return s.replace(DOC_IMAGE_RE, (m, alt: string, src: string) => {
    if (!(src in images)) return `<span class="md-img-pending">${alt || src}</span>`;
    const url = images[src];
    if (url == null) return `<span class="md-broken-img">⚠ could not read ${src}</span>`;
    // The URL is one the orchestrator built (`data:<mime>;base64,…`), but it
    // arrives over IPC like anything else — escape it rather than trust that.
    return `<img src="${escapeHtml(url)}" alt="${alt}" />`;
  });
}

// Screenshots travel as Markdown images. An agent's attachment is an
// `attachment://` URL (the orchestrator copied the file out of the container
// into ~/.greenhouse/attachments and rewrote the Markdown — see mcp-contract.md
// "Screenshots"); a human-pasted screenshot from the review UI is a data: URI.
// Both match the renderer's img-src CSP (`'self' data: attachment:`) — no remote
// image loading. Matched before the link syntax below (which would otherwise
// treat `![alt](url)` as a stray `!` plus a link).
function image(s: string, opts?: MdOptions): string {
  return docImage(s, opts)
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

// A Markdown *document* reference (mcp-contract.md §7): the agent linked a
// `.md` file **in the repo**, and the orchestrator rewrote the link to
// `[label](repo-file://<project>/<commit>/<url-encoded/repo/path.md>)` — read
// *live*, keyed by that (project, commit, path), rather than a frozen
// snapshot (attachments.js's extractDocRefs). Render it as an ordinary inline
// link with a doc icon in front of it — the Markdown component below opens it
// rendered in a side sheet (DocSheet.tsx), with a revision selector, keeping a
// long write-up out of the reply itself. It's a <button> rather than an <a>
// because it opens a sheet instead of navigating (styled as a link, see
// .md-doc-ref). A human-attached `.md` file (`attachment://file/<uuid>.md`) is
// read the same way — it has no repo path or revision, so the sheet falls back
// to the link's label. A plain relative link (no scheme at all) shows up
// *inside* a repo doc's own rendered body — its raw committed content was
// never rewritten — and resolves against that doc's own (project, revision,
// directory), passed down as `fileContext`; only openable there; see
// Markdown's resolveDocTarget. `attachment://doc/<uuid>.md "path"` is the
// pre-revision form (kept readable for messages stored before this changed).
// Matched before fileAttachment, which would otherwise claim these links.
const DOC_CHIP_ICON =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M6 2.5h8l4 4V21a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z" />' +
  '<path d="M14 2.5V7h4" /><path d="M8.5 12h7" /><path d="M8.5 15.5h7" /><path d="M8.5 19h4" /></svg>';

function docButton(url: string, label: string, docPath?: string): string {
  return (
    `<button type="button" class="md-doc-ref" data-doc="${url}" data-doc-label="${label}"` +
    (docPath ? ` data-doc-path="${docPath}"` : '') +
    ` title="${docPath || label || 'Document'}">` +
    `${DOC_CHIP_ICON}<span class="md-doc-name">${label || docPath || 'Document'}</span></button>`
  );
}
const LEGACY_DOC_REF_RE =
  /\[([^\]]*)\]\((attachment:\/\/doc\/[^)\s]*)(?:\s+&quot;(.*?)&quot;)?\)/gi;
function legacyDocRef(s: string): string {
  // The whole source was HTML-escaped up front (so the title's quotes arrive
  // as `&quot;`) — label, URL and path are all safe to interpolate here.
  return s.replace(LEGACY_DOC_REF_RE, (_m, label, url, docPath) => docButton(url, label, docPath));
}
// A repo-file:// URL carries its repo-relative path in itself — decode it
// purely for display (the button's title/fallback label), without waiting for
// the sheet to fetch anything.
function repoFilePath(url: string): string | undefined {
  const m = /^repo-file:\/\/[^/]+\/[^/]+\/(.+)$/.exec(url);
  if (!m) return undefined;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return undefined;
  }
}
const DOC_REF_RE = /\[([^\]]*)\]\((?!https?:|data:)([^)\s]*\.(?:md|markdown))\)/gi;
function docRef(s: string): string {
  return s.replace(DOC_REF_RE, (_m, label, url) => docButton(url, label, repoFilePath(url)));
}

// A repo doc's own body may link a sibling file that *isn't* Markdown (a
// design doc pointing at the source it describes) — the file-sheet popout
// itself has no restriction to Markdown (DocSheetPanel falls back to the
// shared CodeView), so a bare relative link like `[impl](../src/foo.ts)`
// should be openable too. Only meaningful *inside* an already-open doc
// (`opts.anyExt`, set from `fileContext` below) — a bare relative link has no
// scheme to resolve against otherwise, so leaving this off by default avoids
// turning an incidental `[label](some/path)` in ordinary reply/comment text
// into a dead-looking, unclickable chip.
const BARE_LINK_RE = /\[([^\]]*)\]\((?!https?:|data:|attachment:|repo-file:)([^)\s]+)\)/g;
function bareFileRef(s: string): string {
  return s.replace(BARE_LINK_RE, (_m, label, url) => docButton(url, label));
}

// --- request references ---------------------------------------------------
// Once an agent can look up this project's other requests (mcp-contract.md §4.7)
// it cites them, and it cites them the way anyone would: the bare 8-character
// request id, or the abbreviated sha of a commit that landed. Neither is markup,
// so nothing here asks the agent to write a link — the host resolves the tokens a
// message contains (request-ref.tsx) and whichever ones turn out to *be* a
// request are rendered as one, hover peek and all. Which also means every message
// ever stored gets references, not just the ones written from now on.
//
// A token that resolves to nothing is left exactly as it was: prose is full of
// hex that isn't a request, so a candidate has to earn its link.
const REQUEST_REF_ICON =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" ' +
  'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M7 4.5v10" /><circle cx="7" cy="17.5" r="2.2" /><circle cx="7" cy="4.5" r="2.2" />' +
  '<path d="M17 9.5v5" /><circle cx="17" cy="6.5" r="2.2" /><path d="M9.2 6.5H17" /></svg>';

// Rewrite the resolved tokens in already-generated inline HTML. Only the text
// between tags is touched: a `data:` URI's base64, an `attachment://` uuid and a
// `repo-file://` path are all long runs of hex living inside attributes, and
// linkifying one would corrupt the markup it sits in.
function linkifyRequestRefs(html: string, refs: Record<string, RequestRef>): string {
  // Nothing resolved (the common case — most messages cite nothing) means not
  // paying the split/rejoin over every inline segment of every message.
  if (!Object.keys(refs).length) return html;
  return html
    .split(/(<[^>]*>)/)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(REQUEST_REF_TOKEN, (token) => {
            const ref = refs[token];
            if (!ref) return token;
            return (
              `<button type="button" class="md-request-ref" data-request="${ref.id}" ` +
              `title="${escapeHtml(ref.title)}">${REQUEST_REF_ICON}` +
              `<span class="md-request-token">${token}</span></button>`
            );
          }),
    )
    .join('');
}

// --- a doc's own embedded images -------------------------------------------
// The bytes, the caching and the "is this path an image" test all belong to
// image-file.tsx now, shared with showing an image file *itself* — so a doc's
// embedded `./flow.svg` and that same file opened in a sheet agree on both and
// share the one read. What stays here is the part only a doc has: resolving each
// src against the doc's own directory first.
const docImageSource = (ctx: FileLinkContext): ImageFileSource => ({
  kind: 'codebase',
  projectId: ctx.projectId,
  revision: ctx.revision,
});

function useDocImages(source: string, ctx?: FileLinkContext): Record<string, string | null> {
  const srcs = ctx ? docImageSrcs(source) : [];
  const key = srcs.join('\n');
  const known = (): Record<string, string | null> => {
    const out: Record<string, string | null> = {};
    if (!ctx) return out;
    for (const s of srcs) {
      const hit = peekImageFile(docImageSource(ctx), resolveRepoPath(ctx.dir, s));
      if (hit) out[s] = hit.url ?? null;
    }
    return out;
  };
  const [images, setImages] = useState<Record<string, string | null>>(known);
  useEffect(() => {
    if (!ctx || !srcs.length) return;
    let live = true;
    void Promise.all(
      srcs.map((s) => readImageFile(docImageSource(ctx), resolveRepoPath(ctx.dir, s))),
    ).then(() => {
      if (live) setImages(known());
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ctx?.projectId, ctx?.revision, ctx?.dir]);
  return images;
}

function inline(s: string, opts?: MdOptions): string {
  let out = fileAttachment(docRef(legacyDocRef(image(s, opts))));
  if (opts?.anyExt) out = bareFileRef(out);
  out = out
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      (_m, t, u) => `<a href="${u}" target="_blank" rel="noreferrer">${t}</a>`,
    )
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
  return opts?.refs ? linkifyRequestRefs(out, opts.refs) : out;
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

// --- block boundaries ------------------------------------------------------
// A thematic break: a line of nothing but three or more -, * or _ (CommonMark
// allows up to three leading spaces). Checked *after* isTableStart, so a
// table's `---|---` delimiter row — which has pipes in it and never matches
// this — is already consumed with its header.
const HR_RE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/;
// A line that opens a new block, and therefore ends whatever paragraph or list
// item was being accumulated. List markers are matched at *any* indent here:
// an indented `  - nested` isn't a continuation of the item above it, even
// though we don't render it as a nested list yet.
const BLOCK_START_RE = /^(?: {0,3}(?:#{1,4}\s|```|&gt;)|\s*(?:[-*]\s|\d+\.\s))/;
function startsBlock(lines: string[], i: number): boolean {
  return BLOCK_START_RE.test(lines[i]) || HR_RE.test(lines[i]) || isTableStart(lines, i);
}
// CommonMark's lazy continuation: a paragraph or a list item runs on until a
// blank line or the start of another block, however the source happened to be
// wrapped. Gathering those lines *before* handing them to inline() is what lets
// an inline span survive a line break — a `**bold**` opened on a list item's
// first line and closed on its second used to render each line separately,
// leaving both `**` visible as text.
function takeContinuation(lines: string[], i: number, buf: string[]): number {
  while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) buf.push(lines[i++].trim());
  return i;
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

export function mdToHtml(src: string, opts?: MdOptions): string {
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
      const code = unescapeHtml(buf.join('\n'));
      // A ```suggestion fence isn't code to read, it's a proposed replacement
      // for the lines the comment is anchored to — rendered as a two-side diff
      // against them (suggestion.ts) rather than as a plain block.
      out.push(
        isSuggestionFence(info)
          ? suggestionHtml(code, opts?.suggestBase)
          : `<pre><code>${highlightFencedCode(code, info)}</code></pre>`,
      );
      continue;
    }
    if (isTableStart(lines, i)) {
      closeList();
      const header = splitRow(line);
      const aligns = splitRow(lines[i + 1]);
      i += 2;
      const th = header.map((c, k) => `<th${alignAttr(aligns[k] ?? '')}>${inline(c, opts)}</th>`).join('');
      const rows: string[] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitRow(lines[i]);
        const tds = header
          .map((_, k) => `<td${alignAttr(aligns[k] ?? '')}>${inline(cells[k] ?? '', opts)}</td>`)
          .join('');
        rows.push(`<tr>${tds}</tr>`);
        i++;
      }
      out.push(
        `<table class="md-table"><thead><tr>${th}</tr></thead><tbody>${rows.join('')}</tbody></table>`,
      );
      continue;
    }
    if (HR_RE.test(line)) {
      closeList();
      out.push('<hr />');
      i++;
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      closeList();
      out.push(`<h${h[1].length}>${inline(h[2], opts)}</h${h[1].length}>`);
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
      out.push(`<blockquote>${inline(buf.join(' '), opts)}</blockquote>`);
      continue;
    }
    const ul = line.match(/^[-*]\s+(.*)$/);
    if (ul) {
      if (list !== 'ul') {
        closeList();
        out.push('<ul>');
        list = 'ul';
      }
      const buf = [ul[1]];
      i = takeContinuation(lines, i + 1, buf);
      out.push(`<li>${inline(buf.join(' '), opts)}</li>`);
      continue;
    }
    const ol = line.match(/^\d+\.\s+(.*)$/);
    if (ol) {
      if (list !== 'ol') {
        closeList();
        out.push('<ol>');
        list = 'ol';
      }
      const buf = [ol[1]];
      i = takeContinuation(lines, i + 1, buf);
      out.push(`<li>${inline(buf.join(' '), opts)}</li>`);
      continue;
    }
    if (!line.trim()) {
      closeList();
      i++;
      continue;
    }
    closeList();
    const para = [line];
    i = takeContinuation(lines, i + 1, para);
    out.push(`<p>${inline(para.join(' '), opts)}</p>`);
  }
  closeList();
  return collapseImageRows(out).join('\n');
}

// Resolves one clicked `.md-doc-ref` button into what to open. `fileContext`
// (only set for a doc rendered *inside* a DocSheet panel, via its own
// `renderBody`) is what lets a plain relative link — a repo doc's own raw,
// never-rewritten content linking a sibling `.md` — resolve at all: it has no
// scheme, so it's only openable relative to the doc it's already in.
function resolveDocTarget(ref: HTMLElement, fileContext?: FileLinkContext): FileTarget | null {
  const url = ref.dataset.doc;
  if (!url) return null;
  const label = ref.dataset.docLabel || '';
  if (url.startsWith('attachment://doc/')) {
    const docPath = ref.dataset.docPath;
    return { kind: 'attachment', url, title: docPath || label || 'Document', isPath: !!docPath };
  }
  if (url.startsWith('attachment://file/')) {
    return { kind: 'attachment', url, title: label || 'Document', isPath: false };
  }
  const parsed = parseRepoFileUrl(url);
  if (parsed) return { kind: 'repo', projectId: parsed.projectId, path: parsed.path, revision: parsed.commit };
  if (fileContext) {
    return {
      kind: 'repo',
      projectId: fileContext.projectId,
      path: resolveRepoPath(fileContext.dir, url),
      revision: fileContext.revision,
    };
  }
  return null; // a bare relative link with nowhere to resolve against
}

export function Markdown({
  source,
  fileContext,
  sheets,
  suggestBase,
}: {
  source: string;
  // Set only where this text is a review comment on a known line range (see
  // ThreadCard) — the lines a ```suggestion block in it proposes to replace,
  // which is what lets it render as a diff rather than as the new text alone.
  suggestBase?: SuggestionBase;
  // Set only when this Markdown renders a file sheet's body (see FileSheet.tsx)
  // — the (project, revision, directory) a plain relative link in that file's
  // own content resolves against.
  fileContext?: FileLinkContext;
  // Set only when this Markdown renders *inside* an already-open sheet stack —
  // a file reference then pushes onto that same stack instead of portaling a
  // second, independent scrim over it.
  sheets?: SheetApi | null;
}): React.ReactElement {
  const [enlarged, setEnlarged] = useState<{ src: string; rect: DOMRect; srcs: string[] } | null>(
    null,
  );
  const [doc, setDoc] = useState<FileTarget | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Which of this message's hex-looking tokens are really requests, and the hover
  // peek over the ones that are (request-ref.tsx).
  const refs = useRequestRefs(source);
  const peek = useRequestPeek(refs);
  // The images this doc embeds by repo path, read out of the tree it came from
  // (only a repo doc has one — see useDocImages).
  const images = useDocImages(source, fileContext);
  // The images of this one rendered message, in document order — what ←/→ steps
  // through in the lightbox. Re-read from the DOM rather than remembered, so the
  // rects stay live (the message can scroll under the backdrop).
  const imgs = (): HTMLImageElement[] =>
    Array.from(bodyRef.current?.querySelectorAll('img') ?? []);
  return (
    <>
      <div
        ref={bodyRef}
        className="md"
        {...peek.handlers}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          // A request reference — open that request in its own window, the same
          // thing a filed task suggestion's link does (TaskSuggestion.tsx).
          const request = (target.closest?.('.md-request-ref') as HTMLElement | null)?.dataset
            .request;
          if (request) {
            window.api.openTaskWindow(request);
            return;
          }
          // A doc reference (docRef/legacyDocRef above) — open the referenced
          // Markdown rendered in the side sheet. closest(), since the click
          // usually lands on its icon or label span.
          const ref = target.closest?.('.md-doc-ref') as HTMLElement | null;
          if (ref?.dataset.doc) {
            const resolved = resolveDocTarget(ref, fileContext);
            if (resolved) (sheets ? sheets.file : setDoc)(resolved);
            return;
          }
          if (target.tagName === 'IMG') {
            const img = target as HTMLImageElement;
            setEnlarged({
              src: img.src,
              rect: img.getBoundingClientRect(),
              srcs: imgs().map((el) => el.src),
            });
          }
        }}
        dangerouslySetInnerHTML={{
          __html: mdToHtml(source, {
            anyExt: !!fileContext,
            refs,
            suggestBase,
            ...(fileContext ? { images } : {}),
          }),
        }}
      />
      {peek.card}
      {enlarged && (
        <ImageModal
          src={enlarged.src}
          sourceRect={enlarged.rect}
          images={enlarged.srcs}
          rectFor={(i) => imgs()[i]?.getBoundingClientRect() ?? null}
          onClose={() => setEnlarged(null)}
        />
      )}
      {/* Only the outermost Markdown (no `sheets` — it isn't itself inside a
          stack) opens one; text rendered inside a sheet pushes onto the stack
          it's already in, so nesting never portals a second scrim. */}
      {!sheets && doc && (
        <SheetStack
          initial={{ kind: 'file', target: doc }}
          onClose={() => setDoc(null)}
          renderMarkdown={renderSheetMarkdown}
        />
      )}
    </>
  );
}

// How every sheet renders Markdown: through this very component, so a file
// sheet's own body and an agent's deep-dive answer get the same images-enlarge,
// same code highlighting, and the same file references — which, being handed the
// stack, open on it rather than in a scrim of their own. Exported (rather than
// imported by the sheets) because markdown.tsx is downstream of them: they take
// it as a prop, which is what keeps the two directions from meeting.
export const renderSheetMarkdown: RenderMarkdown = (text, ctx, sheets) => (
  <Markdown source={text} fileContext={ctx} sheets={sheets} />
);
