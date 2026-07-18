import hljs from 'highlight.js'; // full bundle: covers Dockerfile, ini/toml, kotlin, elixir, etc.

// Map file extensions to highlight.js languages (only those in the 'common'
// bundle; unknown → no highlighting, plain escaped text).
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
  ex: 'elixir',
  exs: 'elixir',
  lua: 'lua',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'xml',
  xml: 'xml',
  vue: 'xml',
  md: 'markdown',
  sql: 'sql',
  dockerfile: 'dockerfile',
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

// Highlight a single line to safe HTML (hljs escapes the input). Falls back to
// escaped plain text when no language / on error. Per-line highlighting loses
// cross-line state (block comments/strings) — fine for isolated snippets (e.g.
// search results); diff hunks use highlightHunk below to keep that state.
export function highlightLine(code: string, lang: string | null): string {
  if (!lang) return escapeHtml(code);
  try {
    return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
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
    html = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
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
