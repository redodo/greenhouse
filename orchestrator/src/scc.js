// Per-file code statistics for the Codebase tab's tree, from `scc`
// (https://github.com/boyter/scc) — one static Go binary that counts
// code/comment/blank lines, a keyword-based complexity estimate and ULOC
// (unique lines) for 358 languages.
//
// This replaces a hand-written cloc reimplementation (`cloc.js`, deleted): a
// per-extension comment-syntax table we maintained ourselves, correct on 224 of
// 225 files of this repo but only ever as good as that table, and only ever
// producing the three cloc buckets. Leaning on scc trades that for a host
// binary and gets language coverage, `Complexity`, `Uloc`, and
// `Generated`/`Minified` detection we'd never have written — see
// design/complexity-metrics-spike.md §4.3.
//
// The host-binary dependency is the same shape the codebase *search* already
// has on ripgrep (`searchWorkingTree` in git.js): spawned from PATH, and a
// missing binary is reported as such rather than silently producing nothing.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { materializeRevision } from './git.js';

// scc's `--by-file --format json` shape, per file, keyed by the fields we keep.
// `Uloc` needs `--uloc` (20ms extra over this repo, measured) — it's the only
// intra-file repetition signal available for free, so it's worth the flag.
const ARGS = ['--by-file', '--format', 'json', '--no-cocomo', '--uloc'];

// Bounded memo for *revisions* only. A commit's tree is immutable, so its
// numbers can't go stale; the working tree's can and are never cached. Keyed by
// `repoDir@rev` and small on purpose — the payload is one object per file.
//
// It's the extraction below that makes this worth caching, not scc. Measured over
// this repo (316 files): working tree 35ms, a revision 92ms cold and 0.1ms warm.
// Over a shallow clone of microsoft/TypeScript (52k files, 3.4M lines): working
// tree 2.4s, a revision 7.5s cold — nearly all of it `git archive` + `tar` — and
// ~0ms warm. So the first view of a revision on a big monorepo is slow and every
// later view of it is free; if that first view ever needs to be fast, the fix is
// to stop materializing (design/complexity-metrics-spike.md §8), not to cache
// harder.
const MAX_CACHED_REVISIONS = 8;
const revisionCache = new Map();

// One scc run's stdout → `{ 'src/a.ts': { language, lines, code, ... } }`,
// keyed relative to `rootDir` (scc echoes back whatever path form it was
// given, so an absolute root yields absolute `Location`s). Exported for tests:
// this is the whole contract with scc's output, and it should be checkable
// without the binary present.
export function parseSccJson(stdout, rootDir) {
  const out = {};
  let langs;
  try {
    langs = JSON.parse(stdout);
  } catch {
    return out;
  }
  if (!Array.isArray(langs)) return out;
  const prefix = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;
  for (const lang of langs) {
    for (const f of lang?.Files || []) {
      const loc = String(f.Location || '');
      const rel = loc.startsWith(prefix) ? loc.slice(prefix.length) : loc.replace(/^\.\//, '');
      if (!rel) continue;
      out[rel] = {
        language: lang.Name || f.Language || '',
        lines: f.Lines || 0,
        code: f.Code || 0,
        comment: f.Comment || 0,
        blank: f.Blank || 0,
        // scc's own estimate: branch/loop keywords per language, no AST. Kept
        // because it's free, with the caveat that at file scale it ranks almost
        // exactly like `code` (spike §6.1).
        complexity: f.Complexity || 0,
        // Unique lines in this file; `code - uloc` is repetition within it.
        uloc: f.Uloc || 0,
        bytes: f.Bytes || 0,
        generated: !!f.Generated,
        minified: !!f.Minified,
      };
    }
  }
  return out;
}

function runScc(dir) {
  const r = spawnSync('scc', [...ARGS, dir], { maxBuffer: 512 * 1024 * 1024 });
  if (r.error?.code === 'ENOENT') throw new Error('scc is not installed on the host');
  if (r.status !== 0) throw new Error(`scc failed: ${(r.stderr || '').toString().trim().slice(0, 400)}`);
  return parseSccJson((r.stdout || '').toString(), dir);
}

// Per-file statistics for a whole tree, keyed by repo-relative path. The
// working tree (rev == null) is counted in place, so uncommitted edits are
// reflected — matching what the Codebase viewer shows. A revision has to exist
// on disk for scc to walk it, so it's extracted to a temp dir first (`git
// archive`, the same primitive the review's file reads use) and removed again.
//
// Async only to keep the signature that the orchestrator's IPC handler awaits:
// scc itself is one short-lived child process, so there's no chunked walk to
// yield between any more (the reason the old counter was incremental).
export async function countTree(repoDir, rev) {
  if (!rev) return runScc(repoDir);
  const key = `${repoDir}@${rev}`;
  const hit = revisionCache.get(key);
  if (hit) return hit;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-scc-'));
  try {
    materializeRevision(repoDir, rev, dir);
    const files = runScc(dir);
    revisionCache.set(key, files);
    if (revisionCache.size > MAX_CACHED_REVISIONS) revisionCache.delete(revisionCache.keys().next().value);
    return files;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
