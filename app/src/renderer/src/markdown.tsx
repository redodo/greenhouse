import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Marked, Renderer, type Tokens } from 'marked';
import ImageModal from './ImageModal';
import { parseRepoFileUrl, resolveRepoPath, type RenderMarkdown } from './FileSheet';
import SheetStack from './sheet-stack';
import { scrollToAnchor } from './markdown-toc';
import type { FileLinkContext, FileTarget, SheetApi } from './sheets';
import { highlightFencedCode } from './highlight';
import type { RequestRef } from './env';
import { REQUEST_REF_TOKEN, useRequestPeek, useRequestRefs } from './request-ref';
import { IMAGE_EXT, peekImageFile, readImageFile, type ImageFileSource } from './image-file';
import { isSuggestionFence, suggestionHtml, type SuggestionBase } from './suggestion';
import { drawingChipHtml, isDrawingUrl, useDrawingModal, useDrawingPeek } from './drawing';
import CastPlayer, { CAST_PLACEHOLDER, useCastMounts } from './CastPlayer';
import { WidgetCard, WIDGET_PLACEHOLDER, useWidgetMounts } from './WidgetCard';
import { DemoCard, DEMO_PLACEHOLDER, useDemoMounts } from './DemoCard';

// What the render pass below takes: `anyExt` widens which links are openable (a
// doc's own body, see AppRenderer.link), `refs` are the resolved request
// references to link (linkifyRequestRefs), `images` are the doc's own embedded
// images, already read out of the repo (docImageHtml/useDocImages), `suggestBase`
// are the lines a ```suggestion block in this text proposes to replace
// (suggestion.ts).
type MdOptions = {
  anyExt?: boolean;
  refs?: Record<string, RequestRef>;
  images?: Record<string, string | null>;
  suggestBase?: SuggestionBase;
};

// Markdown → HTML for agent- and human-authored review text. The parsing is
// **marked**'s (CommonMark + GFM); what lives here is the app-specific half —
// the link and image schemes this tool invents (attachment://, repo-file://,
// data: file chips), ```suggestion blocks, request references, and syntax
// highlighting. Why it isn't our own parser any more, and what changed when it
// stopped being one: design/markdown-marked.md.
//
// The rule to keep in mind when editing this file, because the output is
// injected with dangerouslySetInnerHTML: **no token may render as live HTML.**
// Nothing is escaped up front, so every branch below either escapes what it
// interpolates or emits a tag it built itself.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// An image a Markdown *document* embeds in its own committed body — a design
// doc's `![alt](./flow.svg)`. There is no host-side rewrite for these (unlike an
// agent's attachment, which is copied out of the container at signal time): the
// path is raw repo content, so it only means anything for a doc being read out
// of a repo, and it's resolved live against that doc's own (project, revision,
// directory) — the same `fileContext` a relative *link* in the body resolves
// against (AppRenderer.link). The bytes come back from the orchestrator as a `data:`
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
// reads. Exported for the hook (and its test). It works on the raw source while
// the render pass works on marked's parsed `href`, so the two must agree on the
// keys: both are the src exactly as written, with any title stripped.
export function docImageSrcs(source: string): string[] {
  return [...new Set([...String(source || '').matchAll(DOC_IMAGE_RE)].map((m) => m[2]))];
}
// The same test as DOC_IMAGE_RE, applied to one parsed `href` — the schemes it
// excludes are handled by the passes below (or, for http(s), deliberately not
// at all: the review UI makes no network requests).
const DOC_IMAGE_HREF = new RegExp(
  String.raw`^(?!https?:|data:|attachment:|sandbox-file:).+\.(?:${IMAGE_EXT})$`,
  'i',
);

function docImageHtml(src: string, alt: string, images: Record<string, string | null>): string {
  if (!(src in images)) return `<span class="md-img-pending">${escapeHtml(alt || src)}</span>`;
  const url = images[src];
  if (url == null) return `<span class="md-broken-img">⚠ could not read ${escapeHtml(src)}</span>`;
  // The URL is one the orchestrator built (`data:<mime>;base64,…`), but it
  // arrives over IPC like anything else — escape it rather than trust that.
  return `<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" />`;
}

// No `loading="lazy"` on any of these: a data: URI is already fully inline in
// the DOM (no network fetch to defer), so lazy-loading only delays the decode
// until the element nears the viewport — which raced with scroll-position
// restoration in the conversation pane (the image's height was still unknown
// when we tried to restore scrollTop).
function imgHtml(src: string, alt: string): string {
  return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" />`;
}
const brokenImg = (msg: string): string => `<span class="md-broken-img">⚠ ${msg}</span>`;

// --- audio & video ----------------------------------------------------------
// An audio or video attachment (mcp-contract.md §7): a clip the agent saved in
// its container and referenced either as a Markdown image (`![demo](…webm)`) or
// as a plain Markdown link (`[demo.webm](…webm)`) — the orchestrator copied it
// out into `attachment://media/<uuid>.<ext>` (attachments.ts), and a human's own
// dropped `.mp3` arrives in the `file` bucket the same way. Both render as a
// player here: no download step, no external app, and nothing decoded in JS —
// the element streams the bytes the `attachment:` protocol serves (main/index.ts,
// matched by the `media-src 'self' attachment:` CSP).
//
// `preload="metadata"` so a conversation with several clips in it costs their
// durations rather than their bytes on render; the label (the link text, or an
// image reference's alt) rides above the controls, since a bare audio bar is
// otherwise unidentifiable when a message carries two of them.
const MEDIA_KIND: Record<string, 'audio' | 'video'> = {
  webm: 'video',
  mp3: 'audio',
  wav: 'audio',
};
const MEDIA_HREF = /^attachment:\/\/[^/]+\/[^/]+\.(webm|mp3|wav)$/i;

// --- terminal recordings ----------------------------------------------------
// A terminal recording (mcp-contract.md §7): a `.cast` file the agent recorded
// with `asciinema rec` in its container, copied out into
// `attachment://cast/<uuid>.cast`. It plays where it is written, like a clip —
// but it is *replayed* rather than decoded, so it can't be an element the browser
// knows: what goes into the HTML here is an empty placeholder, and the Markdown
// component portals a real `CastPlayer` into each one (useCastMounts). That is
// the one thing in this file that isn't finished by its own string of HTML, and
// it's why: the player is React, and this pass produces text.
const CAST_HREF = /^attachment:\/\/[^/]+\/[^/]+\.cast$/i;

function castHtml(src: string, label: string): string {
  const e = escapeHtml;
  return (
    `<span class="${CAST_PLACEHOLDER}" data-cast="${e(src)}"` +
    (label ? ` data-cast-label="${e(label)}"` : '') +
    `></span>`
  );
}

// --- widget bundles ---------------------------------------------------------
// A widget demo (design/widget-attachment-spike.md): the agent wrote
// `![Sound palette](widget:/tmp/bundle.html?height=380)` in its reply and the
// orchestrator copied the bundle out into
// `attachment://widget/<uuid>.html?height=380`. Like a recording it is neither
// an image nor an element the browser knows how to make from a URL — it is a
// sandboxed frame over a scheme of its own — so it takes the same shape: an
// empty placeholder here, and a real `WidgetCard` portalled into it by the
// component below (useWidgetMounts). The alt text becomes the card's label, and
// the height rides in the URL's query, which the card reads and clamps.
const WIDGET_HREF = /^attachment:\/\/widget\/[^/?#]+\.html(\?[^#]*)?$/i;

function widgetHtml(src: string, label: string): string {
  const e = escapeHtml;
  return (
    `<span class="${WIDGET_PLACEHOLDER}" data-widget="${e(src)}"` +
    (label ? ` data-widget-label="${e(label)}"` : '') +
    `></span>`
  );
}

// --- live demos -------------------------------------------------------------
// The bigger sibling of the above (design/live-preview.md): the agent wrote
// `![The new inbox](demo:/tmp/demo.tar.gz?path=/inbox)` and the orchestrator
// copied the archive out into `attachment://demo/<uuid>.tgz?poster=…&path=…`.
// Same shape as a widget for the same reason — it is a card with a launch button
// and a modal, not anything the browser makes from a URL — so: a placeholder
// here, a real `DemoCard` portalled into it below (useDemoMounts). The alt text
// becomes the card's label; the poster and the path ride in the query, which the
// card reads.
const DEMO_HREF = /^attachment:\/\/demo\/[^/?#]+\.[a-z0-9]+(\?[^#]*)?$/i;

function demoHtml(src: string, label: string): string {
  const e = escapeHtml;
  return (
    `<span class="${DEMO_PLACEHOLDER}" data-demo="${e(src)}"` +
    (label ? ` data-demo-label="${e(label)}"` : '') +
    `></span>`
  );
}

function mediaHtml(src: string, label: string): string {
  const ext = src.slice(src.lastIndexOf('.') + 1).toLowerCase();
  const tag = MEDIA_KIND[ext] ?? 'audio';
  const e = escapeHtml;
  return (
    `<span class="md-media md-media-${tag}">` +
    (label ? `<span class="md-media-name">${e(label)}</span>` : '') +
    `<${tag} class="md-media-player" controls preload="metadata" src="${e(src)}"></${tag}>` +
    `</span>`
  );
}

// A regular-file attachment (mcp-contract.md §7): the human attached a
// non-image file, serialized as a Markdown *link* (not an image) whose target is
// an inline `data:` URI (or an `attachment://` URL). It has no preview — render
// a chip showing just the filename+extension (the link text). The data: URI
// itself never enters the DOM (it can be tens of MB of base64); only the name
// does. Claimed before the http(s) link rule in AppRenderer.link below.
const FILE_CHIP_ICON =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M6 2.5h8l4 4V21a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z" />' +
  '<path d="M14 2.5V7h4" /></svg>';
function fileChip(label: ChipLabel): string {
  return `<span class="md-file-chip">${FILE_CHIP_ICON}<span class="md-file-name">${label.html}</span></span>`;
}

// The label of one of the chips/buttons below, in the two forms it's needed in:
// `html` for what's shown (a label carries inline markup like any other link
// text — this repo's docs link each other with the filename set as code,
// ``[`review-view.md`](./review-view.md)``, and `.md-doc-name code` is styled
// for exactly that), `text` for the attributes it also rides in (a title, a
// data-* the click handler reads), which are plain strings.
type ChipLabel = { text: string; html: string };

// That plain form is the label with its markup taken *off* rather than the raw
// source — a tooltip (or a sheet header falling back to the label) reading
// ``​`review-view.md`​`` would be showing the Markdown, not the name.
function plainLabel(tokens: Tokens.Generic[] | undefined): string {
  return (tokens ?? [])
    .map((t) => (t.tokens?.length ? plainLabel(t.tokens) : (t.text ?? t.raw ?? '')))
    .join('');
}

// A Markdown *document* reference (mcp-contract.md §7): the agent linked a
// `.md` file **in the repo**, and the orchestrator rewrote the link to
// `[label](repo-file://<project>/<commit>/<url-encoded/repo/path.md>)` — read
// *live*, keyed by that (project, commit, path), rather than a frozen
// snapshot (attachments.ts's extractDocRefs). Render it as an ordinary inline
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
// pre-revision form (kept readable for messages stored before this changed) —
// its repo path rides in the link *title*, which marked hands over as
// `token.title`. Claimed before the file chip, which would otherwise take them.
const DOC_CHIP_ICON =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M6 2.5h8l4 4V21a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z" />' +
  '<path d="M14 2.5V7h4" /><path d="M8.5 12h7" /><path d="M8.5 15.5h7" /><path d="M8.5 19h4" /></svg>';

function docButton(url: string, label: ChipLabel, docPath?: string): string {
  const e = escapeHtml;
  return (
    `<button type="button" class="md-doc-ref" data-doc="${e(url)}" data-doc-label="${e(label.text)}"` +
    (docPath ? ` data-doc-path="${e(docPath)}"` : '') +
    ` title="${e(docPath || label.text || 'Document')}">` +
    `${DOC_CHIP_ICON}<span class="md-doc-name">${label.html || e(docPath || 'Document')}</span>` +
    `</button>`
  );
}
// A link to one of a doc's own headings (`[Results](#results)`), inside a repo
// doc's rendered body: a button like a doc reference's, without the doc icon,
// since it scrolls the doc it is in rather than opening another (see Markdown's
// click handler).
function anchorButton(anchor: string, label: ChipLabel): string {
  const e = escapeHtml;
  return (
    `<button type="button" class="md-doc-ref" data-anchor="${e(anchor)}" title="${e(label.text)}">` +
    `<span class="md-doc-name">${label.html}</span></button>`
  );
}
// A doc link may name a heading (`notes.md#results`, or the rewritten
// `repo-file://…/notes.md#results`), which the sheet scrolls to on open.
const DOC_REF_HREF = /^(?!https?:|data:).*\.(?:md|markdown)(?:#.*)?$/i;

// A repo doc's own body may link a sibling file that *isn't* Markdown (a
// design doc pointing at the source it describes) — the file-sheet popout
// itself has no restriction to Markdown (DocSheetPanel falls back to the
// shared CodeView), so a bare relative link like `[impl](../src/foo.ts)`
// should be openable too. Only meaningful *inside* an already-open doc
// (`opts.anyExt`, set from `fileContext` below) — a bare relative link has no
// scheme to resolve against otherwise, so leaving this off by default avoids
// turning an incidental `[label](some/path)` in ordinary reply/comment text
// into a dead-looking, unclickable chip.
const BARE_LINK_HREF = /^(?!https?:|data:|attachment:|repo-file:|mailto:).+$/;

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

// One candidate token, rendered as the reference it resolved to — or as the
// plain word it is, which is the common case: prose is full of hex that isn't a
// request, so a candidate has to earn its link.
function requestRefHtml(token: string, refs?: Record<string, RequestRef>): string {
  const ref = refs?.[token];
  if (!ref) return escapeHtml(token);
  return (
    `<button type="button" class="md-request-ref" data-request="${escapeHtml(ref.id)}">` +
    `${REQUEST_REF_ICON}` +
    `<span class="md-request-token">${escapeHtml(token)}</span></button>`
  );
}
// The same, over an already-escaped run of text with no tags in it — what a
// code span is. `\b` on both sides, so `x218f64a` is one word, not a citation.
const REQUEST_REF_IN_TEXT = new RegExp(REQUEST_REF_TOKEN.source, 'g');
function linkifyRequestRefs(escaped: string, refs?: Record<string, RequestRef>): string {
  if (!refs || !Object.keys(refs).length) return escaped;
  return escaped.replace(REQUEST_REF_IN_TEXT, (token) => requestRefHtml(token, refs));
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

// --- what marked hands us, rendered this app's way --------------------------
// Why each thing below is an override, an extension or a hook:
// design/markdown-marked.md "Which extension point, and why".
//
// What isn't written down there, because it's local to this file: the branches
// within an override run in the order the old string passes did, and the order
// is the contract — an `attachment://doc/x.md` link is a doc reference before
// it is a file chip, and `![…]` is an image before it is a link.

class AppRenderer extends Renderer {
  private opts: MdOptions | undefined;
  constructor(opts?: MdOptions) {
    super();
    this.opts = opts;
  }

  // Raw HTML in the source is *text*, never markup. This is the one override
  // the safety of injecting this output rests on: marked escapes text, code
  // spans and code blocks itself, and an `html` token is the only way a live
  // tag could otherwise reach the DOM. Covers both block-level HTML and an
  // inline `<script>` — the tokenizer flags the latter `inRawBlock`, so what
  // follows it arrives as text tokens and is escaped too.
  override html({ text }: Tokens.HTML | Tokens.Tag): string {
    return escapeHtml(text);
  }

  // Self-closing, the way the rest of the output writes void elements.
  override hr(): string {
    return '<hr />';
  }

  // A ```suggestion fence isn't code to read, it's a proposed replacement for
  // the lines the comment is anchored to — rendered as a two-side diff against
  // them (suggestion.ts) rather than as a plain block. Anything else goes to
  // the shared highlighter (same tokenizer/theme as the diff and Codebase
  // surfaces), keyed off the fence's info-string language; `text` is the raw
  // code and hljs escapes its own output.
  override code({ text, lang }: Tokens.Code): string {
    const info = (lang || '').trim();
    return isSuggestionFence(info)
      ? suggestionHtml(text, this.opts?.suggestBase)
      : `<pre><code>${highlightFencedCode(text, info)}</code></pre>`;
  }

  // marked's own table markup, plus the `md-table` class the stylesheet hangs
  // off and the per-column alignment as an inline style.
  override table(token: Tokens.Table): string {
    const cell = (c: Tokens.TableCell, tag: 'th' | 'td'): string =>
      `<${tag}${c.align ? ` style="text-align:${c.align}"` : ''}>` +
      `${this.parser.parseInline(c.tokens)}</${tag}>`;
    const head = token.header.map((c) => cell(c, 'th')).join('');
    const body = token.rows.map((r) => `<tr>${r.map((c) => cell(c, 'td')).join('')}</tr>`).join('');
    return `<table class="md-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  }

  // Screenshots travel as Markdown images. An agent's attachment is an
  // `attachment://` URL (the orchestrator copied the file out of the container
  // into ~/.greenhouse/attachments and rewrote the Markdown — see
  // mcp-contract.md "Screenshots"); a human-pasted screenshot from the review
  // UI is a data: URI. Both match the renderer's img-src CSP (`'self' data:
  // attachment:`) — no remote image loading, which is also why an http(s) image
  // falls through to the inert branch at the bottom.
  override image(token: Tokens.Image): string {
    const { href, text } = token;
    const images = this.opts?.images;
    // A clip written in the image form is a player, not an image — claimed
    // first, since the attachment branch below would take it and render a
    // broken <img>.
    if (MEDIA_HREF.test(href)) return mediaHtml(href, text);
    // A terminal recording, likewise: a player rather than an image, and the alt
    // text names it.
    if (CAST_HREF.test(href)) return castHtml(href, text);
    // A widget bundle: a sandboxed frame rather than an image, framed where it
    // was written. Claimed before the attachment branch, which would take it and
    // render a broken <img>.
    if (WIDGET_HREF.test(href)) return widgetHtml(href, text);
    // A live demo: a poster with a launch button, claimed here for the same
    // reason — the attachment branch below would render its archive as an <img>.
    if (DEMO_HREF.test(href)) return demoHtml(href, text);
    if (images && DOC_IMAGE_HREF.test(href)) return docImageHtml(href, text, images);
    if (/^data:image\/[a-zA-Z0-9.+-]+;base64,/.test(href) || href.startsWith('attachment://'))
      return imgHtml(href, text);
    // A legacy `sandbox-file:` reference from an older orchestrator build, which
    // isn't resolvable here (attachments are copied out host-side into
    // `attachment://` URLs before storage now).
    if (href.startsWith('sandbox-file:'))
      return brokenImg('screenshot reference could not be resolved');
    return escapeHtml(token.raw);
  }

  override link(token: Tokens.Link): string {
    const { href, title } = token;
    // A chip's or button's label renders its nested markup, the same way an <a>
    // does — `[`spec.md`](./spec.md)` is a code span in the label, not two
    // backticks in it. The attribute half of the label stays the plain link text
    // (see ChipLabel). marked can't nest a link inside a link, so the only thing
    // that can come back out of this with a <button> in it is a request
    // reference (the extension below) — as it could from the string passes this
    // replaced; a request id inside a doc label isn't a real shape.
    const label: ChipLabel = {
      text: plainLabel(token.tokens) || token.text,
      html: this.parser.parseInline(token.tokens),
    };
    if (href.startsWith('attachment://doc/')) return docButton(href, label, title || undefined);
    if (DOC_REF_HREF.test(href)) return docButton(href, label, parseRepoFileUrl(href)?.path);
    // A `.excalidraw` attachment is an ordinary file attachment that happens to
    // be openable — the chip becomes a button onto the drawing editor
    // (drawing.tsx). Claimed before the inert file chip, which would take it.
    if (isDrawingUrl(href)) return drawingChipHtml(href, label.html, label.text);
    // An audio/video attachment plays where it's written, whichever form it was
    // written in (mediaHtml). Claimed before the inert file chip, which a
    // human's dropped `.mp3` would otherwise land in.
    if (MEDIA_HREF.test(href)) return mediaHtml(href, label.text);
    // A terminal recording written as a link (`[demo.cast](…)`) plays the same
    // way, with the link text as its label — claimed before the inert file chip.
    if (CAST_HREF.test(href)) return castHtml(href, label.text);
    if (href.startsWith('data:') || href.startsWith('attachment://')) return fileChip(label);
    if (/^https?:\/\//i.test(href))
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${label.html}</a>`;
    if (this.opts?.anyExt && href.startsWith('#')) return anchorButton(href.slice(1), label);
    if (this.opts?.anyExt && BARE_LINK_HREF.test(href)) return docButton(href, label);
    // Nothing we can open, and nothing worth a dead <a>: an incidental
    // `[label](some/path)` in reply text, or a bare email GFM autolinked into a
    // `mailto:`, stays exactly as it was written.
    return escapeHtml(token.raw);
  }

  // A reference in prose is a `requestRef` token by the time it gets here (the
  // extension below), so nothing has to sweep the rendered HTML for one. A code
  // span is the exception — its body is never inline-tokenized — and a sha in
  // `backticks` mid-sentence is still a citation, so this one scans its own
  // (already escaped, tag-free) text.
  override codespan({ text }: Tokens.Codespan): string {
    return `<code>${linkifyRequestRefs(escapeHtml(text), this.opts?.refs)}</code>`;
  }
  // Both reachable from the `requestRef` extension below, which is handed the
  // lexer or the parser rather than the renderer, and so can't see `opts` any
  // other way.
  get hasRefs(): boolean {
    return !!this.opts?.refs && Object.keys(this.opts.refs).length > 0;
  }
  refHtml(token: string): string {
    return requestRefHtml(token, this.opts?.refs);
  }
}

// An extension is handed the lexer (tokenizing) or the parser (rendering), not
// the renderer — so this is how one reaches the per-call `opts`, which only the
// renderer carries. Both hold the same options object we passed ours in.
type ExtThis = { lexer?: { options?: { renderer?: unknown } }; parser?: { renderer?: unknown } };
function appRenderer(ctx: ExtThis): AppRenderer | null {
  const r = ctx.parser?.renderer ?? ctx.lexer?.options?.renderer;
  return r instanceof AppRenderer ? r : null;
}

// --- extensions: syntax marked has no token for -----------------------------

// A bare request id or commit sha cited in prose (mcp-contract.md §4.7).
// Nothing in the text marks it — the host resolves which of a message's hex
// tokens are really requests (request-ref.tsx) and each one that did becomes a
// button, hover peek and all, which is also why every message ever stored gets
// references and not just the ones written from now on.
const REQUEST_REF_AT_START = /^[0-9a-f]{7,40}\b/;
const REQUEST_REF_NEXT = /(?<![0-9a-zA-Z_])[0-9a-f]{7,40}\b/;
// Both halves bail unless something actually resolved. That guard is doing real
// work, not being tidy: `start` scans the rest of the source on every text
// token, and most messages cite nothing at all — leaving it on measured 45 µs
// against 38 µs on a typical reply, for a scan that could never find anything.
const requestRef = {
  name: 'requestRef',
  level: 'inline' as const,
  start(this: ExtThis, src: string) {
    return appRenderer(this)?.hasRefs ? src.match(REQUEST_REF_NEXT)?.index : undefined;
  },
  tokenizer(this: ExtThis, src: string, tokens?: { raw?: string }[]) {
    if (!appRenderer(this)?.hasRefs) return undefined;
    // marked can offer us a position mid-word (right after a text token that
    // ended in one), and `x218f64a` is a word, not a citation.
    const prev = tokens?.[tokens.length - 1]?.raw;
    if (prev && /[0-9a-zA-Z_]$/.test(prev)) return undefined;
    const m = REQUEST_REF_AT_START.exec(src);
    return m ? { type: 'requestRef', raw: m[0], text: m[0] } : undefined;
  },
  renderer(this: ExtThis, token: { text: string }) {
    return appRenderer(this)?.refHtml(token.text) ?? escapeHtml(token.text);
  },
};

// A screenshot cut off mid-base64 — the agent's reply was truncated, so there
// is no `)` to close the image and marked would tokenize the whole thing as
// text, dumping tens of KB of base64 into the message. An extension, so it runs
// ahead of marked's own link/image tokenizers. Both forms are anchored to the
// end of the inline source: a truncation is by definition the last thing in it.
const TRUNCATED_IMAGE = /^!\[[^\]]*\]\(data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]*$/;
const TRUNCATED_FILE = /^\[[^\]]*\]\(data:[^);\s]+;base64,[A-Za-z0-9+/=]*$/;
const truncatedAttachment = {
  name: 'truncatedAttachment',
  level: 'inline' as const,
  start: (src: string) => src.match(/!?\[/)?.index,
  tokenizer(src: string) {
    const notice = TRUNCATED_IMAGE.test(src)
      ? 'image was cut off and can’t be shown'
      : TRUNCATED_FILE.test(src)
        ? 'file attachment was cut off'
        : null;
    return notice ? { type: 'truncatedAttachment', raw: src, text: notice } : undefined;
  },
  renderer: (token: { text: string }) => brokenImg(token.text),
};

// --- hook: one pass over the finished document ------------------------------

// A run of image-only paragraphs — the shape a before/after screenshot pair
// takes, whether the two images are on consecutive lines (one paragraph) or
// separated by a blank line (two). Group each run into one flex row
// (`.md-img-row`, styles.css) so they lay out side by side when they fit and
// wrap otherwise, instead of stacking full-width one per line. A run holding a
// single image is left as the plain paragraph it is. A `postprocess` hook
// because a *run* is only visible once the blocks around it exist.
const IMG_ONLY_RUN = /<p>(?:\s*<img\b[^>]*>)+\s*<\/p>(?:\s*<p>(?:\s*<img\b[^>]*>)+\s*<\/p>)*/g;
const IMG_TAG = /<img\b[^>]*>/g;
function collapseImageRows(html: string): string {
  return html.replace(IMG_ONLY_RUN, (run) => {
    const imgs = run.match(IMG_TAG) ?? [];
    return imgs.length > 1 ? `<div class="md-img-row">${imgs.join('')}</div>` : run;
  });
}

// One parser for the process; only the renderer varies per call, since that's
// where `opts` lands. `gfm` gives tables, strikethrough and autolinks; `breaks`
// stays off so a hard-wrapped paragraph or list item reads as one flowed block
// (`.md` sets `white-space: normal`, so the source newlines are just spaces).
const parser = new Marked({ gfm: true, breaks: false, async: false }).use({
  extensions: [requestRef, truncatedAttachment],
  hooks: { postprocess: collapseImageRows },
});

export function mdToHtml(src: string, opts?: MdOptions): string {
  return parser.parse(String(src ?? ''), { renderer: new AppRenderer(opts) }) as string;
}


// Resolves one clicked `.md-doc-ref` button into what to open. `fileContext`
// (set for a doc rendered *inside* a DocSheet panel, via its own `renderBody`,
// or for a submission's link the orchestrator did not rewrite, see Markdown's
// `docBase`) is what lets a plain relative link resolve at all: it has no
// scheme, so it's only openable relative to a known doc or commit.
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
  if (parsed) {
    const { projectId, path, commit, anchor } = parsed;
    return { kind: 'repo', projectId, path, revision: commit, ...(anchor ? { anchor } : {}) };
  }
  if (fileContext) {
    const hash = url.indexOf('#');
    const anchor = hash === -1 ? '' : url.slice(hash + 1);
    return {
      kind: 'repo',
      projectId: fileContext.projectId,
      path: resolveRepoPath(fileContext.dir, hash === -1 ? url : url.slice(0, hash)),
      revision: fileContext.revision,
      ...(anchor ? { anchor } : {}),
    };
  }
  return null; // a bare relative link with nowhere to resolve against
}

export function Markdown({
  source,
  fileContext,
  docBase,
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
  // Set only for an agent's submission in the conversation (MessageCard): the
  // project and commit a repo-relative doc link in it opens at. The orchestrator
  // rewrites such a link to a `repo-file://` URL when it stores the message, but a
  // message stored before it did so for that form of link (a `#heading` on one,
  // say) holds the link as the agent wrote it. Unlike `fileContext`, this widens
  // nothing else about which links are openable.
  docBase?: FileLinkContext;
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
  // The drawing editor a `.excalidraw` attachment reference opens, and the
  // hover peek that shows the scene without opening it (drawing.tsx).
  const drawing = useDrawingModal();
  const drawPeek = useDrawingPeek(drawing.open);
  // The images this doc embeds by repo path, read out of the tree it came from
  // (only a repo doc has one — see useDocImages).
  const images = useDocImages(source, fileContext);
  // The images of this one rendered message, in document order — what ←/→ steps
  // through in the lightbox. Re-read from the DOM rather than remembered, so the
  // rects stay live (the message can scroll under the backdrop). A drawing's
  // hover peek isn't among them: it lives in a portal outside this body, and it
  // opens the editor rather than the lightbox.
  const imgs = (): HTMLImageElement[] =>
    Array.from(bodyRef.current?.querySelectorAll('img') ?? []);
  // The terminal-recording placeholders this text rendered, each of which gets a
  // real player portaled into it (CastPlayer). The list is recomputed when the
  // HTML changes and otherwise kept identical, so a player keeps playing across
  // an unrelated re-render of the message.
  // Parsing is the expensive half of rendering a message: a conversation whose
  // screenshots are pasted inline is megabytes of `data:` URI for marked to
  // tokenize through, and opening a request re-renders its timeline several
  // times over as the conversation, the activity, the project and the review's
  // tab badges each land. Memoized on exactly the inputs `mdToHtml` reads, so
  // those later renders reuse the HTML instead of re-parsing every message.
  const anyExt = !!fileContext;
  const html = useMemo(
    () => mdToHtml(source, { anyExt, refs, suggestBase, ...(anyExt ? { images } : {}) }),
    [source, anyExt, refs, suggestBase, images],
  );
  const casts = useCastMounts(bodyRef, html);
  // The widget frames this text rendered, portalled the same way (WidgetCard).
  const widgets = useWidgetMounts(bodyRef, html);
  // …and its bigger sibling, a launchable demo (DemoCard).
  const demos = useDemoMounts(bodyRef, html);
  return (
    <>
      <div
        ref={bodyRef}
        className="md"
        onMouseOver={(e) => {
          // Two hovercards share this body — a request reference's and a
          // drawing's — and each has to see every move to know when the pointer
          // has left *its* target.
          peek.handlers.onMouseOver(e);
          drawPeek.handlers.onMouseOver(e);
        }}
        onMouseLeave={() => {
          peek.handlers.onMouseLeave();
          drawPeek.handlers.onMouseLeave();
        }}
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
          // A link to a heading of the doc this body is (anchorButton) — scroll to it.
          const anchor = (target.closest?.('.md-doc-ref') as HTMLElement | null)?.dataset.anchor;
          if (anchor != null) {
            if (bodyRef.current) scrollToAnchor(bodyRef.current, anchor);
            return;
          }
          // A doc reference (docButton, from AppRenderer.link) — open the referenced
          // Markdown rendered in the side sheet. closest(), since the click
          // usually lands on its icon or label span.
          const ref = target.closest?.('.md-doc-ref') as HTMLElement | null;
          if (ref?.dataset.doc) {
            const resolved = resolveDocTarget(ref, fileContext ?? docBase);
            if (resolved) (sheets ? sheets.file : setDoc)(resolved);
            return;
          }
          // A drawing attachment — open it in the Excalidraw editor. Not a
          // sheet: an editor wants the window, and it has to be reachable from
          // the conversation as well as from inside a stack.
          const draw = target.closest?.('.md-drawing-ref') as HTMLElement | null;
          if (draw?.dataset.drawing) {
            drawing.open({
              url: draw.dataset.drawing,
              name: draw.dataset.drawingName || 'drawing.excalidraw',
            });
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
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {casts.map((m, i) =>
        createPortal(<CastPlayer url={m.url} label={m.label} />, m.el, `${i}:${m.url}`),
      )}
      {widgets.map((m, i) =>
        createPortal(<WidgetCard url={m.url} label={m.label} />, m.el, `${i}:${m.url}`),
      )}
      {demos.map((m, i) =>
        createPortal(<DemoCard url={m.url} label={m.label} />, m.el, `${i}:${m.url}`),
      )}
      {peek.card}
      {drawPeek.card}
      {drawing.modal}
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
