import hljs from 'highlight.js'; // full bundle: covers Dockerfile, ini/toml, kotlin, elixir, etc.
// The hljs token palette (dark; the light variant is authored as
// [data-mode='light'] .hljs-* overrides in styles.css). Imported here — the one
// module every code surface already depends on — so no component has to remember
// to pull it in and none silently relies on another being mounted for colours to
// exist (harmonized code rendering, design/code-rendering-spike.md).
import 'highlight.js/styles/base16/gruvbox-dark-hard.css';
import hcl from './hcl-lang';
import hurl from './hurl-lang';
import markdownLang from './markdown-lang';

// highlight.js has no bundled Terraform/HCL or Hurl grammar (see hcl-lang.ts,
// hurl-lang.ts), unlike every other language below which ships with the 'full
// bundle' import above.
hljs.registerLanguage('hcl', hcl);
hljs.registerLanguage('hurl', hurl);
// Markdown *is* in that bundle; this replaces it with the same grammar taught to
// reach for an inline code span before it reaches for emphasis, so a `_` between
// backticks stays text (markdown-lang.ts).
hljs.registerLanguage('markdown', markdownLang);

// Map file extensions to highlight.js languages (any grammar in the full
// bundle imported above, plus the two registered here; an extension that isn't
// listed → no highlighting, plain escaped text).
const EXT_LANG: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  swift: 'swift',
  scala: 'scala',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  tf: 'hcl',
  tfvars: 'hcl',
  hcl: 'hcl',
  hurl: 'hurl',
  ex: 'elixir',
  exs: 'elixir',
  lua: 'lua',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'xml',
  xml: 'xml',
  svg: 'xml',
  vue: 'xml',
  md: 'markdown',
  // Jinja-family templates: hljs bundles the grammar as 'django'. Nunjucks
  // (.njk) is this repo's own — orchestrator/prompts/ holds the turn prompts.
  njk: 'django',
  jinja: 'django',
  j2: 'django',
  sql: 'sql',
  dockerfile: 'dockerfile',
  // LaTeX: the document (.tex) and the packages/classes it loads, which are
  // the same grammar. hljs registers it as 'latex' (aliased 'tex').
  tex: 'latex',
  latex: 'latex',
  sty: 'latex',
  cls: 'latex',
};

// Filenames matched by exact (lowercased) basename rather than extension —
// either because they have no useful extension (Containerfile) or because
// their extension (.lock) is shared across ecosystems with different actual
// grammars.
const FILENAME_LANG: Record<string, string> = {
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  'bun.lock': 'json', // Bun's text lockfile is JSON-with-comments/trailing-commas
  'composer.lock': 'json',
  'cargo.lock': 'ini', // TOML; hljs bundles TOML support under the 'ini' grammar
  'yarn.lock': 'yaml', // not real YAML, but close enough for highlighting
};

export function langFor(filePath: string): string | null {
  const base = (filePath.split('/').pop() || '').toLowerCase();
  const ext = base.includes('.') ? base.split('.').pop()! : '';
  const lang = FILENAME_LANG[base] || EXT_LANG[ext];
  return lang && hljs.getLanguage(lang) ? lang : null;
}

// Resolve a markdown fence's info-string (e.g. the `typescript` in ```typescript)
// to an hljs language name/alias, or null if hljs doesn't know it.
export function knownLang(tag: string | null | undefined): string | null {
  return tag && hljs.getLanguage(tag) ? tag : null;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// hljs grammars tag a *definition* (`class Foo`, `def foo`) but, for most
// languages, never tag a *usage* of a type/class name — `market: Market` only
// tags the `market:` as hljs-params; `Market` itself is indistinguishable from
// any other bareword and falls through to the plain foreground color. That's
// the biggest single source of "this diff looks flat" for languages leaning on
// type annotations (Python, TS, Java, ...), since annotations/generics are
// mostly PascalCase names referencing a type. There's no semantic info to draw
// on here (no type checker), so this is a heuristic: wrap bare
// PascalCase-looking identifiers in their own span so they pick up a color,
// skipping any text already inside a scope hljs *did* tag (strings/comments
// obviously, but also keyword/title/number/etc. — those already have a color
// and re-wrapping risks visually conflicting with it).
const TYPE_REF_SKIP_SCOPES = new Set([
  'hljs-comment',
  'hljs-string',
  'hljs-doctag',
  'hljs-regexp',
  'hljs-keyword',
  'hljs-built_in',
  'hljs-title',
  'hljs-number',
  'hljs-symbol',
  'hljs-literal',
  'hljs-variable',
  'hljs-attr',
  'hljs-name',
  'hljs-tag',
  'hljs-template-variable',
  'hljs-subst',
  'hljs-selector-tag',
  'hljs-meta',
]);
const PASCAL_CASE = /\b[A-Z][A-Za-z0-9_]*\b/g;

// ...except where the untagged text is prose rather than code. A Jinja-family
// template (the orchestrator's .njk turn prompts) is mostly English between its
// tags, and a Markdown file (this repo's design docs) is prose almost
// throughout, so every sentence-initial capital reading as a type reference
// makes the file look randomly coloured instead of highlighted. The cost of
// opting Markdown out is that a fenced code block inside a .md file (which the
// markdown grammar tags as one hljs-code run, not as its own language) loses
// its type refs too — a narrow loss next to colouring every "The" in a design
// doc. LaTeX is opted out for the same reason and more strongly: its grammar
// tags the control sequences (\section, \begin) but leaves every braced
// argument and all the body text between them untagged, so a paper's prose —
// titles, sentences, \ref{} labels — is exactly the untagged run this
// heuristic would colour.
const PROSE_LANGS = new Set(['django', 'markdown', 'latex']);

function markTypeRefs(html: string, lang: string): string {
  if (PROSE_LANGS.has(lang)) return html;
  let out = '';
  let i = 0;
  const openClasses: string[] = []; // innermost open tag's `class` attr value, one per nesting level
  while (i < html.length) {
    if (html[i] === '<') {
      const end = html.indexOf('>', i);
      const tag = html.slice(i, end + 1);
      if (tag.startsWith('</')) openClasses.pop();
      else openClasses.push(/class="([^"]*)"/.exec(tag)?.[1] ?? '');
      out += tag;
      i = end + 1;
      continue;
    }
    const next = html.indexOf('<', i);
    const end = next === -1 ? html.length : next;
    const text = html.slice(i, end);
    const top = openClasses[openClasses.length - 1];
    const skip = top !== undefined && top.split(/\s+/).some((c) => TYPE_REF_SKIP_SCOPES.has(c));
    out += skip ? text : text.replace(PASCAL_CASE, (m) => `<span class="hljs-type-ref">${m}</span>`);
    i = end;
  }
  return out;
}

// Highlight a single line to safe HTML (hljs escapes the input). Falls back to
// escaped plain text when no language / on error. Per-line highlighting loses
// cross-line state (block comments/strings) — fine for isolated snippets (e.g.
// search results); diff hunks use highlightHunk below to keep that state.
export function highlightLine(code: string, lang: string | null): string {
  if (!lang) return escapeHtml(code);
  try {
    return markTypeRefs(hljs.highlight(code, { language: lang, ignoreIllegals: true }).value, lang);
  } catch {
    return escapeHtml(code);
  }
}

// Highlight a whole file's content in one pass (preserving cross-line grammar
// state — multi-line comments/strings, and notably the 'xml'/'html' grammar's
// sub-language rule that highlights JS inside <script>...</script> as
// javascript) and split the result back into one HTML string per source line.
// A naive split on '\n' would leave <span> tags unbalanced wherever a
// highlighted run crosses a line break, so open tags are closed at each break
// and reopened at the start of the next line.
export function highlightAllLines(text: string, lang: string | null): string[] {
  if (!lang) return text.split('\n').map(escapeHtml);
  let html: string;
  try {
    html = markTypeRefs(hljs.highlight(text, { language: lang, ignoreIllegals: true }).value, lang);
  } catch {
    return text.split('\n').map(escapeHtml);
  }
  return splitHighlightedLines(html);
}

// Highlight the lines of one diff hunk with cross-line grammar state preserved
// *within each side* of the diff — so a block comment or string spanning several
// added (or several deleted) lines stays highlighted as a comment on every line,
// instead of each continuation line being re-tokenised from scratch as if it
// were top-level code (which colours words like `a` or `in` mid-comment as
// keywords). Reconstructs the old-side text (context + deletions) and new-side
// text (context + additions) as they'd appear in the file, highlights each in
// one pass, then maps the results back onto the hunk's lines in order. Returns
// one HTML string per input line, parallel to `lines`.
export function highlightHunk(
  lines: { type: 'context' | 'add' | 'del'; text: string }[],
  lang: string | null,
): string[] {
  if (!lang || lines.length === 0) return lines.map((l) => highlightLine(l.text, lang));
  const oldSrc: string[] = [];
  const newSrc: string[] = [];
  for (const l of lines) {
    if (l.type !== 'add') oldSrc.push(l.text);
    if (l.type !== 'del') newSrc.push(l.text);
  }
  const oldHtml = highlightAllLines(oldSrc.join('\n'), lang);
  const newHtml = highlightAllLines(newSrc.join('\n'), lang);
  let oi = 0;
  let ni = 0;
  return lines.map((l) => {
    if (l.type === 'del') return oldHtml[oi++];
    if (l.type === 'context') oi++;
    return newHtml[ni++];
  });
}

// Render a Markdown fenced code block's body to safe, syntax-highlighted HTML
// (the inner content of a <code>). Input is the RAW (un-escaped) code plus the
// fence's info-string; hljs escapes its own output, so the result is safe to
// inject. Shared by markdown.tsx (review summaries/comments/messages) and
// lsp-peek.tsx (language-server hover markdown) so fenced code looks the same
// everywhere — and, unlike per-line highlighting, keeps multi-line grammar state
// (a signature or block comment spanning several lines).
export function highlightFencedCode(code: string, infoString?: string | null): string {
  return highlightAllLines(code, knownLang(infoString)).join('\n');
}

// A run of Markdown split into ordered code/prose segments. Used to render a
// language server's hover contents (a fenced signature optionally followed by a
// doc comment) with the code fenced-and-highlighted instead of dumping raw
// ```lang markers on screen.
export type MarkdownSegment =
  | { kind: 'code'; lang: string | null; text: string }
  | { kind: 'text'; text: string };
const FENCE = /```(\S*)\n([\s\S]*?)\n?```/g;
export function parseMarkdownSegments(md: string): MarkdownSegment[] {
  const segments: MarkdownSegment[] = [];
  let last = 0;
  for (const m of md.matchAll(FENCE)) {
    const idx = m.index ?? 0;
    if (idx > last) segments.push({ kind: 'text', text: md.slice(last, idx).trim() });
    segments.push({ kind: 'code', lang: knownLang(m[1]), text: m[2] });
    last = idx + m[0].length;
  }
  if (last < md.length) segments.push({ kind: 'text', text: md.slice(last).trim() });
  return segments.filter((s) => s.kind === 'code' || s.text.length > 0);
}

// Wrap the given plaintext char ranges within already-hljs-highlighted HTML in
// <mark> (or a classed element). Walks the HTML tracking a plaintext offset —
// tags pass through untouched, HTML entities count as one plaintext char each —
// so wraps land on the right characters regardless of the hljs <span>s
// straddling them. Nesting the wrap inside/around those spans is valid as long
// as it stays balanced with them — but a range that *starts* inside an hljs
// token and *ends* outside it isn't: leaving the wrap open across that token's
// `</span>` lets the browser close the wrap there instead (the innermost open
// element wins), silently truncating the emphasis at the token edge. That was
// the bug behind a word-diff emphasising only `You` of `You must run o` (the
// PascalCase `You` being its own hljs-type-ref token). Where the wrap can't
// span a boundary it is closed and reopened around it, splitting into one
// element per run and covering the same characters, well-nested — the pieces
// carrying `wrap-join-prev`/`-next` so styles.css can square the edges where
// they meet and the run still reads as one highlight. Ranges must be sorted
// ascending and non-overlapping. Shared by codebase search hits (<mark>) and
// intra-line word-diff (<span class="diff-word-*">).
export function wrapRanges(
  html: string,
  ranges: [number, number][],
  opts?: { tag?: string; className?: string },
): string {
  if (!ranges.length) return html;
  const tag = opts?.tag ?? 'mark';
  const close = `</${tag}>`;
  const openTag = (joinPrev: boolean, joinNext: boolean): string => {
    const classes = [opts?.className, joinPrev && 'wrap-join-prev', joinNext && 'wrap-join-next'].filter(Boolean);
    return `<${tag}${classes.length ? ` class="${classes.join(' ')}"` : ''}>`;
  };
  let out = '';
  let pos = 0;
  let ri = 0;
  let i = 0;
  const openTags: string[] = []; // source tags in effect, innermost last
  let wrapDepth = -1; // openTags.length when the wrap opened; -1 while closed
  let wrapAt = -1; // where in `out` the current wrap's open tag starts
  let pieces = 0; // pieces of the current range emitted so far
  // Close the wrap, re-balancing any source tags opened inside it: those are
  // closed before and reopened after, so the wrap never crosses their edges.
  // `done` is false when the range continues past the tag that forced this
  // close, so the piece can be styled as joining the next one.
  const closeWrap = (done: boolean): void => {
    const inner = openTags.slice(wrapDepth);
    for (let k = inner.length - 1; k >= 0; k--) out += `</${tagName(inner[k])}>`;
    out += close;
    for (const t of inner) out += t;
    // Patch the piece's own open tag now that both its edges are known.
    const placeholder = openTag(false, false);
    out = out.slice(0, wrapAt) + openTag(pieces > 0, !done) + out.slice(wrapAt + placeholder.length);
    pieces = done ? 0 : pieces + 1;
    wrapDepth = -1;
  };
  while (i < html.length) {
    const ch = html[i];
    if (ch === '<') {
      const end = html.indexOf('>', i);
      const t = html.slice(i, end + 1);
      if (t.startsWith('</')) {
        // Closing a tag the wrap is nested *inside*: it has to close first.
        if (wrapDepth === openTags.length) closeWrap(false);
        openTags.pop();
      } else if (!t.endsWith('/>')) {
        openTags.push(t);
      }
      out += t;
      i = end + 1;
      continue;
    }
    let charLen = 1;
    if (ch === '&') {
      const end = html.indexOf(';', i);
      if (end !== -1) charLen = end - i + 1;
    }
    // Inside a range (possibly resuming one interrupted by a tag) but unwrapped.
    if (wrapDepth === -1 && ri < ranges.length && pos >= ranges[ri][0] && pos < ranges[ri][1]) {
      wrapAt = out.length;
      out += openTag(false, false); // patched with its real edges in closeWrap
      wrapDepth = openTags.length;
    }
    out += html.slice(i, i + charLen);
    pos++;
    i += charLen;
    if (ri < ranges.length && pos >= ranges[ri][1]) {
      if (wrapDepth !== -1) closeWrap(true);
      ri++;
    }
  }
  if (wrapDepth !== -1) closeWrap(true);
  return out;
}

function tagName(openTag: string): string {
  return /^<([^\s/>]+)/.exec(openTag)?.[1] ?? 'span';
}

// Split hljs output (which may contain <span> runs crossing '\n') into one
// balanced HTML string per source line: open spans are closed at each break and
// reopened at the start of the next line.
function splitHighlightedLines(html: string): string[] {
  const lines: string[] = [];
  const openTags: string[] = [];
  let line = '';
  let i = 0;
  while (i < html.length) {
    const ch = html[i];
    if (ch === '<') {
      const end = html.indexOf('>', i);
      const tag = html.slice(i, end + 1);
      if (tag.startsWith('</')) openTags.pop();
      else if (tag.startsWith('<span')) openTags.push(tag);
      line += tag;
      i = end + 1;
    } else if (ch === '\n') {
      line += '</span>'.repeat(openTags.length);
      lines.push(line);
      line = openTags.join('');
      i++;
    } else {
      line += ch;
      i++;
    }
  }
  lines.push(line);
  return lines;
}
