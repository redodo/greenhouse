#!/usr/bin/env node
// What one "find usages" answer costs the orchestrator server, in memory.
//
// LspManager#_normalizeLocations turns a `textDocument/references` answer into
// the rows the peek shows, each with a one-line preview read from the clone. Two
// things about that used to scale with the number of *locations* rather than the
// number of *files*:
//
//   1. it read the whole file again for every location in it, and
//   2. each preview was a `split('\n')[i].trim().slice(0, 200)` — which in V8 is
//      a *sliced string*, a view that keeps the entire file text alive.
//
// So a references answer with 1916 hits in a 2 MB `electron.d.ts` didn't cost
// 1916 × 200 characters, it cost 1916 × 2 MB. That is what took the server out
// twice on 2026-07-27 (design/heap-diagnostics.md §7), and the review UI's
// hover-resolvability prefetch fires one such query per identifier on screen.
//
//   node scripts/bench-lsp-preview.ts                      # 100, 400, 2000 hits
//   node scripts/bench-lsp-preview.ts --locations 2000     # one size
//   node scripts/bench-lsp-preview.ts --heap-mb 1024       # tighter ceiling
//
// Each row is a child process, so a run that dies of the heap limit is a *result*
// (`died: heap OOM`) rather than a crashed bench. --mode before reimplements the
// ten lines this change replaced, so both numbers come out of one run; --mode
// after calls the shipped `_normalizeLocations`.
//
// Interpretation: `after` should stay flat as --locations grows (the previews are
// a few hundred bytes each and each file is read once), while `before` tracks
// locations × file size. Numbers in design/heap-diagnostics.md §7 came from here.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LspSource } from '../src/lsp.ts';

const arg = (name: string, dflt: string | number | null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const SELF = fileURLToPath(import.meta.url);
const HEAP_MB = Number(arg('heap-mb', 4096)); // the server's real ceiling on a dev machine
const SIZES = arg('locations', null) ? [Number(arg('locations', null))] : [100, 400, 2000];
const MODES = arg('mode', null) ? [String(arg('mode', null))] : ['before', 'after'];
const BIG_MB = Number(arg('big-mb', 2)); // electron.d.ts is 2 MB
const MB = 1024 * 1024;

// A tree shaped like the one a real answer spans: one huge .d.ts holding most of
// the hits, a handful of ordinary sources holding the rest.
function makeTree() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-lsp-preview-'));
  const decl = (i: number) => `declare function someExportedName${i}(options: SomeOptionsObject): Promise<void>;`;
  let big = '';
  for (let i = 0; big.length < BIG_MB * MB; i++) big += `${decl(i)}\n`;
  fs.writeFileSync(path.join(dir, 'electron.d.ts'), big);
  for (let f = 0; f < 8; f++) {
    let src = '';
    for (let i = 0; i < 400; i++) src += `  const value${i} = someExportedName${i}({ a: ${i} });\n`;
    fs.writeFileSync(path.join(dir, `src${f}.ts`), src);
  }
  return { dir, bigLines: big.split('\n').length - 1 };
}

// The LSP answer: 90% of the hits in the big file (what tsserver really returns
// for a type used everywhere), the rest spread over the small ones.
function makeLocations(dir: string, bigLines: number, count: number) {
  const locs = [];
  for (let i = 0; i < count; i++) {
    const inBig = i % 10 !== 0;
    const rel = inBig ? 'electron.d.ts' : `src${i % 8}.ts`;
    const line = inBig ? i % bigLines : i % 400;
    locs.push({ uri: `file://${path.join(dir, rel)}`, range: { start: { line, character: 17 } } });
  }
  return locs;
}

// ---- child: measure one (mode, locations) pair -----------------------------
if (process.argv.includes('--child')) {
  const mode = arg('mode', 'after');
  const count = Number(arg('locations', 400));
  const { dir, bigLines } = makeTree();
  const locs = makeLocations(dir, bigLines, count);

  let reads = 0;
  let bytesRead = 0;
  const realRead = fs.readFileSync;
  fs.readFileSync = function counted(this: any, ...a: [any, any?]) {
    const r = realRead.apply(this, a);
    reads++;
    bytesRead += typeof r === 'string' ? r.length : r.byteLength;
    return r;
  } as typeof fs.readFileSync;

  // The two the normalizer reads; nothing else about a source or a session
  // reaches it.
  const source = { key: 'bench', hostDir: dir } as LspSource;
  const session = { rootDir: dir } as any;
  let normalize: (() => { preview: string }[]) | undefined;
  if (mode === 'after') {
    const { LspManager } = await import('../src/lsp.ts');
    const manager = new LspManager({ getConfig: () => ({ settings: {} }), emit: () => {} }, { lspServers: {} });
    normalize = () => manager._normalizeLocations(source, session, locs);
  } else {
    // The code this change replaced, verbatim: one read per location, preview as
    // a slice of the file text.
    normalize = () =>
      locs.map((loc) => {
        const abs = decodeURIComponent(loc.uri.slice('file://'.length));
        const rel = abs.slice(session.rootDir.length + 1);
        let preview = '';
        try {
          const lines = fs.readFileSync(path.join(source.hostDir, rel), 'utf8').split('\n');
          preview = (lines[loc.range.start.line] || '').trim().slice(0, 200);
        } catch { /* unreadable → no preview */ }
        return { path: rel, line: loc.range.start.line + 1, character: loc.range.start.character, preview };
      });
  }

  global.gc!();
  const heapBefore = process.memoryUsage().heapUsed;
  const t0 = process.hrtime.bigint();
  const result = normalize!(); // kept alive: this is what the reply holds
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  global.gc!();
  const retained = process.memoryUsage().heapUsed - heapBefore;
  const previewBytes = result.reduce((n, r) => n + r.preview.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
  process.stdout.write(
    `RESULT ${JSON.stringify({
      ms, retained, reads, bytesRead, previewBytes,
      rows: result.length,
      maxRss: process.resourceUsage().maxRSS * 1024,
      sample: result[0].preview.slice(0, 40),
    })}\n`,
  );
  process.exit(0);
}

// ---- parent: run the grid, print the table ---------------------------------
function runChild(mode: string, count: number) {
  return new Promise<any>((resolve) => {
    const child = spawn(
      process.execPath,
      [`--max-old-space-size=${HEAP_MB}`, '--expose-gc', SELF, '--child', '--mode', mode, '--locations', String(count)],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    child.stdout!.on('data', (d: Buffer) => (out += d));
    child.stderr!.on('data', (d: Buffer) => (err += d));
    child.on('exit', (code, signal) => {
      const line = out.split('\n').find((l) => l.startsWith('RESULT '));
      if (line) return resolve(JSON.parse(line.slice('RESULT '.length)));
      const oom = /heap out of memory|Reached heap limit/.test(err);
      resolve({ died: oom ? 'heap OOM' : `exit ${signal || code}`, stderr: err.trim().split('\n').slice(-3) });
    });
  });
}

const mb = (n: number) => `${(n / MB).toFixed(1)} MB`;
console.log(`node ${process.version}, heap ceiling ${HEAP_MB} MiB, big file ${BIG_MB} MB\n`);
console.log('| locations | mode | wall | retained heap | peak rss | file reads | bytes read | previews |');
console.log('|---|---|---|---|---|---|---|---|');
for (const count of SIZES) {
  for (const mode of MODES) {
    const r = await runChild(mode, count);
    if (r.died) {
      console.log(`| ${count} | ${mode} | — | **${r.died}** | — | — | — | — |`);
      if (!/heap OOM/.test(r.died)) console.error(r.stderr?.join('\n'));
      continue;
    }
    console.log(
      `| ${count} | ${mode} | ${r.ms.toFixed(0)} ms | ${mb(r.retained)} | ${mb(r.maxRss)} | ` +
        `${r.reads} | ${mb(r.bytesRead)} | ${(r.previewBytes / 1024).toFixed(0)} KB |`,
    );
  }
}
