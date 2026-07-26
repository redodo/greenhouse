// cloc-style line counting for the Codebase tab's tree, which shows each file's
// code-line count right-aligned on its row (and each directory the sum of its
// children, summed in the renderer). Hovering a count reveals the full
// code/comment/blank breakdown, so we need cloc's three buckets per file, not
// just a `wc -l`.
//
// Why not shell out to `cloc`? It isn't a thing most machines have (unlike `rg`,
// which the codebase search already leans on and which ships with plenty of
// distros/editors), and this repo takes zero npm dependencies. So the counting
// rules are reimplemented here over a per-extension comment-syntax table,
// following cloc's own model (strip the comments, count what's left — see
// `stripComments`) rather than a per-line guess.
//
// Checked against real cloc 2.11 over this repo, `--by-file`: 224 of 225 files
// match code/comment/blank exactly. The one that doesn't is orchestrator.js,
// where cloc's string-blind scanner sees the `/*` inside the template literal
// `+refs/remotes/${remote}/*:…` as a block-comment opener and books the next
// ~157 code lines as comment; this counter tracks string literals, so it doesn't.
// Counts are a browsing aid, not an audit: no real parser is involved, so
// pathological input (a regex literal holding a lone quote, say) can still slip.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// extension (or exact basename, for extensionless files like `Makefile`) →
// [display language, line-comment prefixes, block-comment [open, close] pairs].
// Only what a repo's tree plausibly holds; an unknown extension still gets
// counted (blank vs. code, no comments) rather than dropped, so no row in the
// tree is mysteriously blank.
const C_STYLE = ['//'];
const C_BLOCKS = [['/*', '*/']];
const HASH = ['#'];
const LANGS = {
  js: ['JavaScript', C_STYLE, C_BLOCKS],
  jsx: ['JavaScript', C_STYLE, C_BLOCKS],
  mjs: ['JavaScript', C_STYLE, C_BLOCKS],
  cjs: ['JavaScript', C_STYLE, C_BLOCKS],
  ts: ['TypeScript', C_STYLE, C_BLOCKS],
  tsx: ['TypeScript', C_STYLE, C_BLOCKS],
  mts: ['TypeScript', C_STYLE, C_BLOCKS],
  cts: ['TypeScript', C_STYLE, C_BLOCKS],
  c: ['C', C_STYLE, C_BLOCKS],
  h: ['C/C++ Header', C_STYLE, C_BLOCKS],
  cc: ['C++', C_STYLE, C_BLOCKS],
  cpp: ['C++', C_STYLE, C_BLOCKS],
  hpp: ['C++ Header', C_STYLE, C_BLOCKS],
  cs: ['C#', C_STYLE, C_BLOCKS],
  java: ['Java', C_STYLE, C_BLOCKS],
  kt: ['Kotlin', C_STYLE, C_BLOCKS],
  swift: ['Swift', C_STYLE, C_BLOCKS],
  go: ['Go', C_STYLE, C_BLOCKS],
  rs: ['Rust', C_STYLE, C_BLOCKS],
  scala: ['Scala', C_STYLE, C_BLOCKS],
  php: ['PHP', ['//', '#'], C_BLOCKS],
  dart: ['Dart', C_STYLE, C_BLOCKS],
  css: ['CSS', [], C_BLOCKS],
  scss: ['SCSS', C_STYLE, C_BLOCKS],
  less: ['LESS', C_STYLE, C_BLOCKS],
  hcl: ['HCL', ['#', '//'], C_BLOCKS],
  tf: ['Terraform', ['#', '//'], C_BLOCKS],
  py: ['Python', HASH, [['"""', '"""'], ["'''", "'''"]]],
  rb: ['Ruby', HASH, [['=begin', '=end']]],
  sh: ['Shell', HASH, []],
  bash: ['Shell', HASH, []],
  zsh: ['Shell', HASH, []],
  fish: ['Shell', HASH, []],
  pl: ['Perl', HASH, []],
  r: ['R', HASH, []],
  yml: ['YAML', HASH, []],
  yaml: ['YAML', HASH, []],
  toml: ['TOML', HASH, []],
  ini: ['INI', [';', '#'], []],
  cfg: ['Config', HASH, []],
  conf: ['Config', HASH, []],
  env: ['Env', HASH, []],
  gitignore: ['Ignore list', HASH, []],
  dockerignore: ['Ignore list', HASH, []],
  containerfile: ['Containerfile', HASH, []],
  dockerfile: ['Dockerfile', HASH, []],
  makefile: ['Makefile', HASH, []],
  sql: ['SQL', ['--'], C_BLOCKS],
  lua: ['Lua', ['--'], [['--[[', ']]']]],
  hs: ['Haskell', ['--'], [['{-', '-}']]],
  html: ['HTML', [], [['<!--', '-->']]],
  htm: ['HTML', [], [['<!--', '-->']]],
  xml: ['XML', [], [['<!--', '-->']]],
  svg: ['SVG', [], [['<!--', '-->']]],
  vue: ['Vue', [], [['<!--', '-->']]],
  json: ['JSON', [], []],
  jsonc: ['JSON', C_STYLE, C_BLOCKS],
  md: ['Markdown', [], []],
  mdx: ['Markdown', [], []],
  rst: ['reStructuredText', [], []],
  txt: ['Text', [], []],
  csv: ['CSV', [], []],
};

// Interpreter (as it appears in a `#!` line, `env` unwrapped) → the LANGS key
// for it. Extensionless scripts are common enough in a repo — git hooks, the
// `scripts/` directory — that a name-only lookup would leave them counted as
// plain text, with every `#` comment landing in the code bucket.
const SHEBANGS = {
  sh: 'sh',
  dash: 'sh',
  ksh: 'sh',
  bash: 'bash',
  zsh: 'zsh',
  fish: 'fish',
  python: 'py',
  python2: 'py',
  python3: 'py',
  node: 'js',
  bun: 'js',
  deno: 'ts',
  perl: 'pl',
  ruby: 'rb',
  lua: 'lua',
};

// The language entry for a repo-relative path: extension first, then the whole
// lowercased basename (`Makefile`, `Containerfile`, `.gitignore` — the latter
// arrives here as extension `gitignore`, since a leading-dot name splits that
// way), then `firstLine`'s shebang if one was passed. Unknown → a
// no-comment-syntax language named after the extension, so every text file still
// contributes a count.
export function languageFor(filePath, firstLine = '') {
  const base = path.basename(String(filePath || '')).toLowerCase();
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : '';
  let hit = LANGS[ext] || LANGS[base];
  if (!hit && firstLine.startsWith('#!')) {
    const words = firstLine.slice(2).trim().split(/\s+/);
    const interp = path.basename(words[0] || '');
    const key = SHEBANGS[interp === 'env' ? path.basename(words[1] || '') : interp];
    hit = key ? LANGS[key] : undefined;
  }
  if (hit) return { language: hit[0], line: hit[1], blocks: hit[2] };
  return { language: ext ? ext.toUpperCase() : 'Text', line: [], blocks: [] };
}

// cloc's model isn't "classify each line" but "strip the comments, then count
// what's left" — which matters for a block comment spanning lines: removing it
// also removes the newlines inside it, so the code before the opener and the
// code after the closer join into ONE code line. That's why `{/* jsx comment */}`
// spread over three lines counts as 1 code + 2 comment, not 2 code + 1 comment.
// Reproducing that is why this strips rather than labels.
//
// Comment spans are recognized outside string literals only (quotes toggle a
// flag, backslash escapes skipped, an unterminated quote is dropped at the line
// end so a stray apostrophe in prose can't run away with the file) — that's what
// keeps `const url = "http://x"` from reading as a comment. Block openers are
// tested before quotes on purpose: Python's docstring delimiter *is* a quote run.
function stripComments(text, linePrefixes, blocks) {
  let out = '';
  let quote = null;
  let closer = null;
  for (let i = 0; i < text.length; ) {
    const ch = text[i];
    if (closer) {
      if (text.startsWith(closer, i)) {
        i += closer.length;
        closer = null;
      } else i++; // dropped, newlines included — this is the line-joining bit
      continue;
    }
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) {
        out += text[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote || ch === '\n') quote = null;
      i++;
      continue;
    }
    const block = blocks.find(([open]) => text.startsWith(open, i));
    if (block) {
      closer = block[1];
      i += block[0].length;
      continue;
    }
    const prefix = linePrefixes.find((p) => text.startsWith(p, i));
    if (prefix) {
      const nl = text.indexOf('\n', i);
      i = nl === -1 ? text.length : nl; // keep the newline: the line stays, empty
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    out += ch;
    i++;
  }
  return out;
}

// Lines of a text, minus the trailing empty element a final newline produces.
function splitLines(text) {
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

// The three buckets for one file's text, cloc's way: `blank` straight off the
// original (a whitespace-only line counts as blank even inside a block comment),
// `code` the lines that survive comment-stripping with something on them, and
// `comment` whatever is left over. A `#!` first line is code, not a `#` comment —
// cloc special-cases the shebang and so do we.
export function countText(text, filePath) {
  const lines = splitLines(text);
  const { language, line: linePrefixes, blocks } = languageFor(filePath, lines[0] || '');
  const shebang = lines.length && lines[0].startsWith('#!') ? 1 : 0;
  const body = shebang ? lines.slice(1).join('\n') : text;
  const blank = lines.reduce((n, l) => (l.trim() ? n : n + 1), 0);
  const code =
    shebang + splitLines(stripComments(body, linePrefixes, blocks)).reduce((n, l) => (l.trim() ? n + 1 : n), 0);
  return { language, code, comment: Math.max(0, lines.length - blank - code), blank };
}

// Files bigger than this are reported as skipped rather than read — the same
// spirit as the Codebase viewer's own size cap; a multi-megabyte generated file
// isn't worth the read and would dominate the tree's numbers anyway.
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

// How many files are read+counted between yields to the event loop. Counting a
// whole tree is real work — ~3s for 8.6k files of the mixed sizes an installed
// node_modules holds — and the orchestrator process it runs in is also the turn
// scheduler and the app's event pump, so it must not hold the loop for that long
// in one go (the same reason `searchWorkingTree` in git.js is async). 200 files
// is ~50ms of work between yields on that same measurement.
const CHUNK = 200;
const yieldToLoop = () => new Promise((r) => setImmediate(r));

// Per-file counts for a whole tree, keyed by repo-relative path. Working tree
// (rev == null) reads off disk so uncommitted edits are reflected, matching what
// the Codebase viewer shows; at a revision the blobs come out of `git cat-file
// --batch` (one child process per chunk of paths, not one per file). Async only
// to yield between chunks. Binary/oversized/unreadable files are simply absent
// from the map — the renderer renders no count for them and they contribute
// nothing to a directory's sum.
export async function countTree(repoDir, rev, files) {
  const out = {};
  for (let i = 0; i < files.length; i += CHUNK) {
    const chunk = files.slice(i, i + CHUNK);
    if (rev) countChunkAtRevision(repoDir, rev, chunk, out);
    else countChunkOnDisk(repoDir, chunk, out);
    if (i + CHUNK < files.length) await yieldToLoop();
  }
  return out;
}

function countChunkOnDisk(repoDir, files, out) {
  for (const rel of files) {
    let buf;
    try {
      const st = fs.statSync(path.join(repoDir, rel));
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      buf = fs.readFileSync(path.join(repoDir, rel));
    } catch {
      continue; // vanished mid-walk, or a symlink to nowhere
    }
    if (isBinary(buf)) continue;
    out[rel] = countText(buf.toString('utf8'), rel);
  }
}

// `git cat-file --batch` speaks a length-prefixed binary protocol: for each
// object name on stdin it answers `<sha> <type> <size>\n<contents>\n`. Driving
// it synchronously per chunk (write the chunk's paths up front, read stdout in
// one go) keeps this one spawn per CHUNK files without needing an async pump.
function countChunkAtRevision(repoDir, rev, files, out) {
  const stdin = files.map((f) => `${rev}:${f}\n`).join('');
  const r = spawnSync('git', ['-C', repoDir, 'cat-file', '--batch'], {
    input: stdin,
    maxBuffer: 512 * 1024 * 1024,
  });
  if (r.status !== 0 || !r.stdout) return;
  const buf = r.stdout;
  let pos = 0;
  for (const rel of files) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl === -1) break;
    const header = buf.subarray(pos, nl).toString('utf8');
    pos = nl + 1;
    const m = /^[0-9a-f]+ \w+ (\d+)$/.exec(header);
    if (!m) continue; // "missing"/"ambiguous" — no contents follow, next header
    const size = Number(m[1]);
    const body = buf.subarray(pos, pos + size);
    pos += size + 1; // trailing newline after the contents
    if (size > MAX_FILE_BYTES || isBinary(body)) continue;
    out[rel] = countText(body.toString('utf8'), rel);
  }
}
