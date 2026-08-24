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
// Where it runs is the same answer the review's LSP peek gives: **in a
// container**, not on the host. The binary is baked into the base sandbox image
// (orchestrator/sandbox/Containerfile) — it belongs there rather than in a
// project's own `.greenhouse/Containerfile` because it is one static binary with
// no per-project toolchain to pin, so every project gets statistics with zero
// configuration (design/complexity-metrics-spike.md §4.6) — and each count is a
// short-lived `podman run --rm` in the *project's* derived image over a read-only
// mount of the tree. So there is no host install to do, and walking a repo never
// runs host-side. `config.sccHost` (GREENHOUSE_SCC_HOST=1) keeps the old direct
// spawn for dev and for the tests that want the real binary without podman.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { run } from './podman.ts';

// scc's `--by-file --format json` shape, per file, keyed by the fields we keep.
// `Uloc` needs `--uloc` (20ms extra over this repo, measured) — it's the only
// intra-file repetition signal available for free, so it's worth the flag.
const ARGS = ['--by-file', '--format', 'json', '--no-cocomo', '--uloc'];

// Where the tree is mounted in the counting container, and what scc is therefore
// pointed at — so its `Location`s come back prefixed with this and parse
// relative to it, exactly as an absolute host root did.
const MOUNT = '/workspace/repo';

// How much of scc's stdout to keep. podman.ts's run() defaults to an 8 MiB
// *tail*, which for JSON is worse than useless (a truncated document parses as
// nothing); this JSON is one object per file, so it scales with the repo — 123 KB
// for this repo (~320 files, measured), so ~20 MB extrapolated to a 52k-file
// monorepo. The cap has to be well past that, since exceeding it would silently
// return no statistics at all.
const MAX_OUTPUT = 512 * 1024 * 1024;

// Bounded memo for *revisions* only. A commit's tree is immutable, so its
// numbers can't go stale; the working tree's can and are never cached. Keyed by
// `repoDir@rev` and small on purpose — the payload is one object per file.
//
// It's the container start that makes this worth caching now, not scc: counting
// this repo takes 31–34ms as a bare process but 1.4s as one `run --rm`, measured
// three times each over the same tree with the same output to the byte (the
// numbers are docker's in a sandbox without podman, on a small image — so read
// them as the shape of the cost, not podman's exact figure). The tab is built for
// that: the tree paints from the file list and the numbers land in a second
// request. A revision, being immutable, pays it once; a working tree can change
// under us, so it pays it every time.
const MAX_CACHED_REVISIONS = 8;
const revisionCache = new Map();

// One scc run's stdout → `{ 'src/a.ts': { language, lines, code, ... } }`,
// keyed relative to `rootDir` (scc echoes back whatever path form it was
// given, so an absolute root yields absolute `Location`s). Exported for tests:
// this is the whole contract with scc's output, and it should be checkable
// without the binary present.
// One file's statistics, as the Codebase tab renders them.
export type FileStats = {
  language: string;
  lines: number;
  code: number;
  comment: number;
  blank: number;
  complexity: number;
  uloc: number;
  bytes: number;
  generated: boolean;
  minified: boolean;
};

// repo-relative path -> that file's statistics.
export type TreeStats = Record<string, FileStats>;

// scc's own JSON: one entry per language, each listing its files.
type SccLanguage = { Name?: string; Files?: Record<string, unknown>[] };

export function parseSccJson(stdout: string, rootDir: string): TreeStats {
  const out: TreeStats = {};
  let langs: SccLanguage[];
  try {
    langs = JSON.parse(stdout);
  } catch {
    return out;
  }
  if (!Array.isArray(langs)) return out;
  const prefix = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;
  for (const lang of langs) {
    for (const f of (lang?.Files || []) as Record<string, any>[]) {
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

// One count in a throwaway container from `image`, over `dir` mounted read-only.
// No `--userns keep-id`: rootless podman maps the container's root to the host
// user, which is what makes the host user's files readable through the mount —
// the same launch shape lsp.ts's review container uses.
async function runSccContainer(dir: string, image: string | null): Promise<TreeStats> {
  if (!image) throw new Error('no container image to count in');
  const { code, out, err } = await run(
    ['run', '--rm', '--entrypoint', 'scc', '-v', `${dir}:${MOUNT}:ro`, '-w', MOUNT, image, ...ARGS, MOUNT],
    { maxOut: MAX_OUTPUT },
  );
  if (code !== 0) {
    const detail = (err || '').trim().slice(0, 400);
    // 127 is the image, not the repo: an image built before scc joined the base
    // Containerfile has no such binary. ensureImage() rebuilds on a changed
    // Containerfile, so this is only reachable when that step was skipped (a
    // pre-built/packaged image) — worth saying so rather than echoing a bare
    // "executable file not found".
    if (code === 127 || /executable file .*not found|scc.*not found/i.test(detail)) {
      throw new Error('this image has no scc — rebuild the sandbox image (orchestrator/sandbox/Containerfile)');
    }
    throw new Error(`scc failed in the container: ${detail || `podman exited ${code}`}`);
  }
  return parseSccJson(out, MOUNT);
}

// The dev/test escape hatch (config.sccHost): scc straight off the host's PATH.
function runSccHost(dir: string): TreeStats {
  const r = spawnSync('scc', [...ARGS, dir], { maxBuffer: MAX_OUTPUT });
  if ((r.error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new Error('scc is not installed on the host');
  if (r.status !== 0) throw new Error(`scc failed: ${(r.stderr || '').toString().trim().slice(0, 400)}`);
  return parseSccJson((r.stdout || '').toString(), dir);
}

// Per-file statistics for a whole tree, keyed by repo-relative path. `dir` is
// what gets counted: the project's working tree, so uncommitted edits are
// reflected — matching what the Codebase viewer shows — or a read-only checkout
// the caller materialized for a revision (Orchestrator#materializeCodebaseRevision,
// shared with the peek's container rather than extracted again here).
//
// `rev` only names the cache entry: a commit's tree is immutable, a working tree
// isn't, so pass it for the former and nothing for the latter.
export async function countTree(
  dir: string,
  { rev = null, image = '', host = false }: { rev?: string | null; image?: string | null; host?: boolean } = {},
): Promise<TreeStats> {
  const key = rev ? `${dir}@${rev}` : null;
  if (key && revisionCache.has(key)) return revisionCache.get(key);
  const files = host ? runSccHost(dir) : await runSccContainer(dir, image);
  if (key) {
    revisionCache.set(key, files);
    if (revisionCache.size > MAX_CACHED_REVISIONS) revisionCache.delete(revisionCache.keys().next().value);
  }
  return files;
}
