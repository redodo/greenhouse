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

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Highlight a single diff line to safe HTML (hljs escapes the input). Falls back
// to escaped plain text when no language / on error. Per-line highlighting loses
// cross-line state (block comments/strings), which is fine for a diff view.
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
