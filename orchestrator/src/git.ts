import type { Mergeability } from './rows.ts';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Resolve a directory git can operate in from whatever the user gave as the
// host repo path — the worktree, the worktree's `.git`, or a bare repo dir.
// Returns the work-tree toplevel (or the bare repo dir).
export function resolveHostRepoDir(p: string): string {
  for (const c of [p, path.dirname(p)]) {
    const top = git(c, ['rev-parse', '--show-toplevel']);
    if (top.code === 0 && top.out) return top.out;
    const bare = git(c, ['rev-parse', '--is-bare-repository']);
    if (bare.code === 0 && bare.out === 'true') return c;
  }
  throw new Error(`cannot locate a git repo at or above ${p}`);
}

// Host-side git against the task clone (a bind mount) and the host repo. All
// review data (diff, mergeability) and Adopt are computed here — no container.

// One `git` invocation's result: its exit status and the trimmed ends of both
// streams. Nothing here throws on a non-zero status — the callers that want that
// go through gitOrThrow.
export type GitResult = { code: number; out: string; err: string };

export function git(repoDir: string, args: readonly string[]): GitResult {
  const r = spawnSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? -1, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

function gitOrThrow(repoDir: string, args: readonly string[]): string {
  const r = git(repoDir, args);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.err || r.out}`);
  return r.out;
}

// Like gitOrThrow, but preserves stdout verbatim (no trim). `git()`'s
// String.prototype.trim() strips *all* trailing whitespace, not just the
// final newline — for `git diff` output that silently eats a trailing
// context/added line that's blank (a bare ' ' or '+' context/diff marker
// followed only by whitespace to the end of the string), which is exactly
// the case where a file ends in an empty line. Diff parsing needs the raw
// bytes; only the outer trailing newline (a stdout artifact, not part of
// any line) should ever be dropped, and parseDiff's line-splitting already
// ignores that harmlessly.
function gitOrThrowRaw(repoDir: string, args: readonly string[]): string {
  const r = spawnSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout || '').trim()}`);
  return r.stdout || '';
}

// Resolve a base-branch ref against a task's clone, preferring the
// remote-tracking equivalent over the local branch of the same name.
// `git clone` only ever creates a local branch for the source repo's
// checked-out HEAD at clone time, and that local branch never advances again
// afterward — it's a frozen snapshot of wherever the host repo happened to be
// sitting when the task was created. `host/<name>` (the clone's remote for
// the read-only bind-mounted host repo — named `host`, not `origin`; see
// entrypoint.sh) is what actually gets refreshed by later `git fetch host`
// calls (e.g. after a rebase), so it's the one that reflects the base
// branch's current tip. Preferring the local ref here previously made review
// diffs and rebase checks look at a stale base whenever the clone's default
// branch happened to match `task.base_branch` by name — falling back to the
// local ref only when `host/<name>` doesn't exist at all (e.g. a base branch
// that only ever exists locally, never fetched from `host`).
export function resolveRef(repoDir: string, ref: string) {
  const remote = `host/${ref}`;
  if (git(repoDir, ['rev-parse', '--verify', '--quiet', remote]).code === 0) return remote;
  if (git(repoDir, ['rev-parse', '--verify', '--quiet', ref]).code === 0) return ref;
  return ref; // neither resolves — let the caller's own git call surface the error
}

// Resolve a task's base, a branch name the human picked (`main`, `origin/x`,
// occasionally a raw sha), to a commit SHA in the host repo, trying the branch
// namespaces before git's own bare-name order. A bare `rev-parse <name>` looks
// at refs/tags/<name> BEFORE refs/heads/<name> (gitrevisions(7)), so a tag
// that happens to share the base branch's name would silently win: the
// mergeability check would run against the tag's commit, and mergeToBase's
// closing compare-and-swap on refs/heads/<base> would then fail on an old
// value the branch never had. The base is a branch by contract, so resolve it
// as a local branch first, then as a remote-tracking one, and only then as
// anything else. The ^{commit} peels an annotated tag or tag sha on that last
// try. Returns null when nothing resolves, never the name itself, which is
// what an unchecked `rev-parse <name>` echoes back on failure (that echo used
// to leak the NAME to clone-side lookups, where it could resolve against the
// clone's own frozen refs and report a verdict for a base the host had
// deleted).
export function resolveBaseSha(hostRepoDir: string, base: string) {
  for (const ref of [`refs/heads/${base}`, `refs/remotes/${base}`, `${base}^{commit}`]) {
    const r = git(hostRepoDir, ['rev-parse', '--verify', '--quiet', ref]);
    if (r.code === 0 && r.out) return r.out;
  }
  return null;
}

// Whether a task's clone will be able to fork from `name`, and why not when it
// won't. resolveBaseSha above answers "does this resolve in the HOST repo",
// but the clone is not the host repo: it receives copies of the host's local
// branches (as `host/<name>`), its tags, and a snapshot of its refs/remotes/*
// — and nothing else. resolveBaseSha's `^{commit}` arm also accepts names that
// resolve through things a clone never receives: a reflog entry (`HEAD@{1}`),
// FETCH_HEAD, a stash, or a raw sha whose commit no ref contains. Such a name
// passes creation-time validation, and the failure then lands minutes later as
// a container that died during setup — the exact deferral requireRefsExist
// exists to prevent. (The entrypoint's own `rev-parse --verify` inside the
// clone cannot catch the raw-sha case either: on a well-formed 40-hex string
// it validates the spelling without requiring the object, so the death is
// `git checkout`'s "reference is not a tree".)
//   'ok'          a branch (local or remote-tracking), or a commit that some
//                 branch, tag or remote-tracking ref contains
//   'missing'     resolves to nothing on the host at all
//   'unreachable' resolves to a commit on the host, but no ref a clone
//                 receives contains it
export function cloneForkVerdict(hostRepoDir: string, name: string): 'ok' | 'missing' | 'unreachable' {
  // The same first two namespaces resolveBaseSha tries. A branch name is
  // forkable by construction: local branches are cloned as host/<name>, and
  // refs/remotes/* is snapshot wholesale (entrypoint.sh).
  for (const ref of [`refs/heads/${name}`, `refs/remotes/${name}`]) {
    const r = git(hostRepoDir, ['rev-parse', '--verify', '--quiet', ref]);
    if (r.code === 0 && r.out) return 'ok';
  }
  const commit = git(hostRepoDir, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]);
  if (commit.code !== 0 || !commit.out) return 'missing';
  const containing = git(hostRepoDir, [
    'for-each-ref', '--count=1', `--contains=${commit.out}`,
    'refs/heads', 'refs/remotes', 'refs/tags',
  ]);
  return containing.code === 0 && containing.out ? 'ok' : 'unreachable';
}

// The git config that marks the host repo as a partial clone (`git clone
// --filter=…`): some of its objects are deliberately not on disk, and git
// fetches them on demand from the "promisor" remote this config records. A
// task cannot clone from such a repo: the clone runs inside the container,
// offline, over a read-only mount of this .git — upload-pack hits a missing
// object, cannot fetch it (no network route or credentials, and nowhere
// writable to put it), and dies with git's "possible repository corruption"
// error. Returns the config key that says so (`remote.origin.promisor`), or
// null for a full repository.
export function partialCloneMarker(hostRepoDir: string): string | null {
  const promisor = git(hostRepoDir, ['config', '--get-regexp', String.raw`^remote\..*\.promisor$`]);
  const line = (promisor.code === 0 ? promisor.out : '')
    .split('\n')
    .map((s) => s.trim())
    .find((s) => /\btrue$/i.test(s)); // "remote.origin.promisor true"
  if (line) return line.split(/\s+/)[0];
  const ext = git(hostRepoDir, ['config', '--get', 'extensions.partialclone']);
  return ext.code === 0 && ext.out ? 'extensions.partialclone' : null;
}

// Resolve the base branch to a concrete commit SHA read from the HOST repo —
// the real branch, the single source of truth — rather than from any ref
// living inside the clone. `resolveRef` above only ever consults the clone's
// own refs (`host/<base>` or the frozen local `<base>`), and BOTH of those are
// mirrors that only advance when the clone happens to fetch: the local branch
// never advances at all, and `host/<base>` moves only on an explicit
// `git fetch host <base>` (an agent rebase). So whenever the base moves on the
// host *after* the clone last synced it — another task merging into base, or a
// rebase that updated head onto a newer tip than the mirror recorded — the
// clone's mirror silently lags, and the review diff computed against it shows
// commits that already landed on base as if they were the task's work. (That
// is the recurring "I see more commits than you do" failure: the base_tip in
// `base_tip...head` was a stale mirror.) `recomputeMergeability` already sidesteps
// this by reading the base straight from the host repo and pulling that exact
// commit into the clone by SHA; this does the same for the review/adopt diff so
// the two never disagree. The host repo is a local bind mount, so fetching the
// missing object is cheap and network-free. Returns the SHA, or null if the
// base can't be resolved on the host (caller falls back to `resolveRef`, e.g.
// a base branch that only ever exists inside the clone).
export function resolveBaseTip(hostRepoDir: string, cloneRepoDir: string, baseBranch: string) {
  const sha = resolveBaseSha(hostRepoDir, baseBranch);
  if (!sha) return null;
  const present = () => git(cloneRepoDir, ['cat-file', '-e', `${sha}^{commit}`]).code === 0;
  if (!present()) {
    git(cloneRepoDir, ['fetch', '--quiet', hostRepoDir, sha]); // local bind mount — cheap
    if (!present()) return null; // couldn't bring the object in — let caller fall back
  }
  return sha;
}

// Which remote, if any, a task's base branch actually lives on — resolved in
// the HOST repo, the same way every other base lookup is. A base like
// `origin/main` is a remote-tracking ref: it only moves when someone fetches
// that remote, so a review-time refresh genuinely has to hit the network. A
// plain local branch (`main`, or any `refs/heads/*`) has no upstream to pull
// from — the ref on disk *is* the truth — and fetching a remote for it is at
// best a pointless network round-trip and at worst a hang or an error (no
// `origin` configured, no credentials, offline). Note that a local ref wins
// here even when a same-named remote-tracking ref exists, matching git's own
// resolution order (and resolveBaseSha's heads-then-remotes order), so
// the remote we'd fetch is never one the base doesn't resolve through.
// Returns the remote name, or null when the base is local (or unresolvable).
export function baseRemote(hostRepoDir: string, baseBranch: string) {
  const full = git(hostRepoDir, [
    'rev-parse', '--symbolic-full-name', '--verify', '--quiet', baseBranch,
  ]).out;
  const m = /^refs\/remotes\/([^/]+)\//.exec(full);
  return m ? m[1] : null;
}

// How long one `git fetch <remote>` may run before it is killed. The fetch
// contacts a remote we do not control, and every caller below runs while the
// human waits (creating a container, changing a base, pressing Refresh), so an
// unreachable remote must cost a bounded pause rather than block indefinitely.
// On timeout the remote-tracking refs keep the values they already had, which
// is the state the caller would have read anyway.
const REMOTE_FETCH_TIMEOUT_MS = 30_000;

// Update the host repo's remote-tracking refs for the remotes that the given
// refs name, and return which remotes those were.
//
// Every ref a request is pinned to (its base branch, and its optional fork
// point `tip`) is resolved against the host repo, and a `refs/remotes/*` ref
// only advances when somebody fetches. Without this, a human who last fetched
// `origin` yesterday gets a request forked from yesterday's `origin/main`, a
// mergeability verdict computed against that same commit, and a "rebase onto
// the latest base" turn that rebases onto it too. So the paths that bind a
// base or a tip to a task call this first.
//
// Local bases (`main`, any `refs/heads/*`) name no remote, so they fetch
// nothing: the ref on disk is already the truth. See `baseRemote`.
//
// Best effort throughout. A failed fetch (offline, no credentials, remote
// deleted) leaves the existing refs unchanged and reports nothing: the result
// is exactly the behaviour that preceded this call, and failing a container
// launch because a remote is unreachable would be worse than working from the
// snapshot the host already has. The remote names are still returned, because
// callers use them to name the remote in the UI rather than to assert that the
// fetch succeeded. `GIT_TERMINAL_PROMPT=0` makes a credential prompt fail
// instead of waiting on a terminal nobody is attached to.
export function fetchRemotesFor(
  hostRepoDir: string,
  refs: readonly (string | null | undefined)[],
): string[] {
  const remotes = [
    ...new Set(
      refs
        .filter((r): r is string => Boolean(r && r.trim()))
        .map((r) => baseRemote(hostRepoDir, r.trim()))
        .filter((r): r is string => Boolean(r)),
    ),
  ];
  for (const remote of remotes) {
    spawnSync('git', ['-C', hostRepoDir, 'fetch', '--quiet', remote], {
      encoding: 'utf8',
      timeout: REMOTE_FETCH_TIMEOUT_MS,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  }
  return remotes;
}

// The branch a repository has checked out, by name (`main`) — the sensible
// first base branch for a project nobody has filed a request against yet.
// Returns null for a detached HEAD, and for a name that resolves to no commit,
// which is what an unborn HEAD in a freshly-`git init`ed repo looks like.
export function currentBranch(repoDir: string) {
  const r = git(repoDir, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (r.code !== 0 || !r.out) return null;
  return resolveBaseSha(repoDir, r.out) ? r.out : null;
}

// --- branches (new-request form autocomplete) -------------------------------
// Local + remote-tracking branch names, deduped and sorted, excluding symbolic
// refs like "origin/HEAD".
export function listBranches(repoDir: string) {
  const r = git(repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']);
  if (r.code !== 0 || !r.out) return [];
  const names = r.out.split('\n').map((s) => s.trim()).filter(Boolean);
  return [...new Set(names)].filter((n) => !n.endsWith('/HEAD')).sort();
}

// --- structured diff --------------------------------------------------------
// Config and flags pinned on every `git diff`/`git show` whose output parseDiff
// reads. The diff porcelain's output is shaped by the host machine's own git
// config — the same ~/.gitconfig the human uses interactively — and several
// of its settings change the text in ways that silently corrupt the parse:
//   - core.quotePath (default TRUE) octal-escapes any non-ASCII path into
//     `"a/s\303\274\303\237.txt"`, which nothing downstream can read a blob by;
//   - diff.suppressBlankEmpty drops the ' ' marker off blank context lines, so
//     the parser skips them and misnumbers every line after;
//   - diff.external (and $GIT_EXTERNAL_DIFF) replaces the whole patch with an
//     arbitrary tool's output;
//   - a textconv driver rewrites a file's hunks into text that matches no blob
//     the rest of the review reads (expand-context, whole-file highlight and
//     comment anchors all read the real blob by line number);
//   - diff.noprefix/diff.mnemonicPrefix change the `a/`/`b/` path prefixes,
//     pinned back by --src-prefix/--dst-prefix.
const PARSED_DIFF_CONFIG = ['-c', 'core.quotePath=false', '-c', 'diff.suppressBlankEmpty=false'];
const PARSED_DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/'];

// Operate on the agent-controlled task clone without letting its own `.git` run
// code as the host user. The whole of the clone's `.git` — config and hooks —
// is written by the agent, and the operations these guard (mergeability's
// worktree checkout + rebase, Merge to base's status/checkout/rebase) run
// host-side, as the human, outside every container. An ordinary
// checkout/rebase/worktree/status in a repo fires two things that run a program
// out of that repo: a git hook (from `core.hooksPath`, or the `.git/hooks` git
// falls back to when it is unset) and an fsmonitor "query" command on index
// refresh. mergeability runs on the AWAITING_REVIEW transition, so without this
// an agent that planted a `post-checkout` hook in its clone reached arbitrary
// host-user code the moment it submitted — the same outcome §2.1's namespace
// locks the host `.git` against, reached through the clone instead. A `-c`
// override beats the repo's own config, so these pin both vectors shut, exactly
// as PARSED_DIFF_FLAGS pins the textconv/external-diff vectors for the diff
// readers. Host-repo operations deliberately do NOT use this: the human's own
// hooks on their own repository are theirs to run.
const CLONE_GUARD = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor='];

// Parse `git diff --no-color -U3 base...head` into files -> hunks -> lines,
// carrying old/new line numbers so the UI can render a two-column diff and
// anchor comments to (side, line).
export function structuredDiff(repoDir: string, base: string, head: string) {
  const raw = gitOrThrowRaw(repoDir, [...PARSED_DIFF_CONFIG, 'diff', ...PARSED_DIFF_FLAGS, '-U3', `${base}...${head}`]);
  return parseDiff(raw);
}

// One line of a hunk. `oldNo`/`newNo` are 1-based line numbers on the side the
// line exists on and null on the side it does not; `noNewline` marks the line a
// trailing `\ No newline at end of file` applied to. The app mirrors this shape
// in app/src/renderer/src/test-fixtures.ts.
export type DiffLine = {
  type: 'add' | 'del' | 'context';
  oldNo: number | null;
  newNo: number | null;
  text: string;
  noNewline?: boolean;
};

export type DiffHunk = {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  // The text after the `@@ … @@`, which git fills with the enclosing symbol.
  header: string;
  lines: DiffLine[];
};

export type DiffFile = {
  path: string;
  oldPath: string | null;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  hunks: DiffHunk[];
};

// Undo git's C-style path quoting (`"pfad\ta"` for a path with a control
// character, quote or backslash in it): the surrounding double quotes, the
// single-character escapes, and runs of `\ooo` octal escapes, which carry raw
// bytes and must be UTF-8-decoded together (one non-ASCII character is several
// consecutive escapes). Paths that aren't quoted pass through untouched.
// PARSED_DIFF_CONFIG pins core.quotePath=false, so this only triggers for the
// characters git quotes unconditionally.
const PATH_ESCAPES: Record<string, string> = {
  a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '"': '"', '\\': '\\',
};
function unquoteGitPath(p: string): string {
  if (p.length < 2 || !p.startsWith('"') || !p.endsWith('"')) return p;
  const s = p.slice(1, -1);
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '\\') {
      out += s[i++];
      continue;
    }
    const oct = /^(?:\\[0-7]{3})+/.exec(s.slice(i));
    if (oct) {
      const bytes = oct[0].match(/[0-7]{3}/g)!.map((o) => parseInt(o, 8));
      out += Buffer.from(bytes).toString('utf8');
      i += oct[0].length;
      continue;
    }
    out += PATH_ESCAPES[s[i + 1]] ?? s[i + 1] ?? '';
    i += 2;
  }
  return out;
}

// A `--- `/`+++ ` header's path part: null for /dev/null, otherwise unquoted,
// with the terminating tab git appends after any path containing a space
// (patch(1)'s convention for finding the filename's end) stripped off.
function headerPath(p: string): string | null {
  if (p === '/dev/null') return null;
  return unquoteGitPath(p.endsWith('\t') ? p.slice(0, -1) : p);
}

export function parseDiff(raw: string): { files: DiffFile[] } {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;

  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = { path: '', oldPath: null, status: 'modified', hunks: [] };
      files.push(file);
      hunk = null;
      const m = line.match(/^diff --git a\/(.+) b\/(.+)$/);
      if (m) {
        file.oldPath = m[1];
        file.path = m[2];
      } else {
        // Quoted form: `diff --git "a/x" "b/y"`, used when a path contains a
        // quote, backslash or control character. The one-side-quoted mixed
        // form only occurs for renames, whose `rename from`/`rename to` lines
        // below carry the paths anyway.
        const q = line.match(/^diff --git ("a\/(?:[^"\\]|\\.)*") ("b\/(?:[^"\\]|\\.)*")$/);
        if (q) {
          file.oldPath = unquoteGitPath(q[1]).replace(/^a\//, '');
          file.path = unquoteGitPath(q[2]).replace(/^b\//, '');
        }
      }
      continue;
    }
    if (!file) continue;

    // Header metadata (mode changes, renames, ---/+++) only ever appears before a
    // file's first hunk. Once `hunk` is set, a line merely *starting with* one of
    // these prefixes is hunk content, not metadata — e.g. a deleted line whose own
    // text begins with `-- ` (a SQL/Lua-style comment) becomes `--- ...` once
    // tagged with the diff's leading `-`, colliding with the `--- a/<path>` marker.
    if (!hunk) {
      if (line.startsWith('new file')) {
        file.status = 'added';
        continue;
      } else if (line.startsWith('deleted file')) {
        file.status = 'deleted';
        continue;
      } else if (line.startsWith('rename from ')) {
        file.oldPath = unquoteGitPath(line.slice('rename from '.length));
        continue;
      } else if (line.startsWith('rename to ')) {
        file.path = unquoteGitPath(line.slice('rename to '.length));
        file.status = 'renamed';
        continue;
      } else if (line.startsWith('--- ')) {
        const p = headerPath(line.slice(4));
        if (p !== null) file.oldPath = p.replace(/^a\//, '');
        continue;
      } else if (line.startsWith('+++ ')) {
        const p = headerPath(line.slice(4));
        if (p !== null) file.path = p.replace(/^b\//, '');
        continue;
      }
    }
    if (line.startsWith('@@')) {
      const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
      if (m) {
        oldNo = Number(m[1]);
        newNo = Number(m[3]);
        hunk = {
          oldStart: oldNo,
          oldCount: m[2] ? Number(m[2]) : 1,
          newStart: newNo,
          newCount: m[4] ? Number(m[4]) : 1,
          header: (m[5] || '').trim(),
          lines: [],
        };
        file!.hunks.push(hunk);
      }
    } else if (hunk) {
      const tag = line[0];
      const text = line.slice(1);
      if (tag === '+') hunk.lines.push({ type: 'add', oldNo: null, newNo: newNo++, text });
      else if (tag === '-') hunk.lines.push({ type: 'del', oldNo: oldNo++, newNo: null, text });
      else if (tag === ' ') hunk.lines.push({ type: 'context', oldNo: oldNo++, newNo: newNo++, text });
      else if (tag === '\\' && hunk.lines.length) {
        // '\ No newline at end of file' — applies to the immediately preceding
        // line (the last line of whichever side lacks a trailing newline). Flag
        // it so the UI can mark that line rather than dropping the information.
        hunk.lines[hunk.lines.length - 1].noNewline = true;
      }
      // anything else: ignore
    }
  }
  return { files };
}

// --- commit list (GitHub "Commits" tab) -------------------------------------
// Commits on the task branch since it diverged from base, oldest first.
// `exclude` drops further ancestries on top of `base` (each an extra `--not`),
// which is how commitChangelog narrows a push's listing to what it introduced.
// One commit as the review's Commits tab lists it.
export type CommitSummary = {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  date: string;
  body: string;
};

export function commitList(
  repoDir: string,
  base: string,
  head: string,
  { exclude = [] }: { exclude?: string[] } = {},
): CommitSummary[] {
  const US = '\x1f'; // field separator
  const RS = '\x1e'; // record separator (bodies may contain newlines)
  const fmt = ['%H', '%h', '%s', '%an', '%ad', '%b'].join(US) + RS;
  if (!base) return []; // no base to diverge from: nothing to list (as `base..head` would have failed)
  const args = ['log', '--no-color', '--reverse', `--pretty=format:${fmt}`, '--date=short', head, '--not', base];
  for (const rev of exclude) if (rev) args.push(rev);
  const r = git(repoDir, args);
  if (r.code !== 0 || !r.out) return [];
  return r.out.split(RS).map((s) => s.replace(/^\n+/, '')).filter(Boolean).map((rec) => {
    const [sha, shortSha, subject, author, date, body] = rec.split(US);
    return { sha, shortSha, subject, author, date, body: (body || '').trim() };
  });
}

// --- commit changelog (timeline "Agent committed / force-pushed" item) ------
// Describe how the task branch's tip moved from `prevHead` to `newHead`, the way
// GitHub shows branch activity in a PR timeline — so the orchestrator can derive
// the changelog itself rather than trusting an agent-reported commit list.
// Returns null when nothing moved (prevHead === newHead, or no head at all).
//   - No previous head, or newHead descends from prevHead (history preserved):
//     action 'pushed', listing the commits added since prevHead (or since
//     `base` for the first submission).
//   - Otherwise the history was rewritten (amend / rebase / squash): action
//     'force-pushed', from the (now-orphaned) old tip to newHead.
// The listed commits are only the ones THIS push introduced, so each commit
// appears in exactly the push that added it: a fast-forward lists what it added
// on top of the old tip; a force-push lists only the commits after the point the
// old and new histories diverge (their merge-base) — the ones actually
// rewritten/added — not the untouched commits below it (those already show under
// the earlier push that introduced them, struck through there once orphaned).
// `base` is excluded from every listing on top of that, because a push that
// rebases onto a moved base makes the old base tip the merge-base, and everything
// base itself grew meanwhile is then "after the divergence" without being the
// task's work at all: the listing is always the task's own commits.
export function commitChangelog(
  repoDir: string,
  base: string,
  prevHead: string | null,
  newHead: string,
) {
  if (!newHead || prevHead === newHead) return null;
  const short = (sha: string | null) => (sha ? git(repoDir, ['rev-parse', '--short', sha]).out || sha.slice(0, 7) : null);
  const ff = prevHead
    ? git(repoDir, ['merge-base', '--is-ancestor', prevHead, newHead]).code === 0
    : true;
  const action = ff ? 'pushed' : 'force-pushed';
  const from = !prevHead
    ? base
    : ff
      ? prevHead
      : git(repoDir, ['merge-base', prevHead, newHead]).out || base;
  const commits = commitList(repoDir, base, newHead, { exclude: [from] }).map(({ sha, shortSha, subject }: { sha: string; shortSha: string; subject: string }) => ({
    sha,
    shortSha,
    subject,
  }));
  // `from`/`to` describe how the ref itself moved: for a force-push that's the
  // literal old tip (now orphaned) → the new tip, the way GitHub labels a
  // force-push. The orphaned old tip stays findable, struck through, in the
  // earlier push's listing.
  return {
    action,
    from: prevHead || null,
    fromShort: short(prevHead),
    to: newHead,
    toShort: short(newHead),
    commits,
  };
}

// Structured diff of a single commit (against its parent; against the empty
// tree for a root commit).
export function commitDiff(repoDir: string, sha: string) {
  const hasParent = git(repoDir, ['rev-parse', '--verify', `${sha}^`]).code === 0;
  const raw = hasParent
    ? gitOrThrowRaw(repoDir, [...PARSED_DIFF_CONFIG, 'diff', ...PARSED_DIFF_FLAGS, '-U3', `${sha}^`, sha])
    : gitOrThrowRaw(repoDir, [...PARSED_DIFF_CONFIG, 'show', ...PARSED_DIFF_FLAGS, '-U3', '--format=', sha]);
  return parseDiff(raw);
}

// --- expand context (review view's GitHub-style "look around a diff") ------
// Up to `count` lines of `filePath` as of `commit`, 1-based inclusive from
// `fromLine`, in that commit's own line numbering. Used to reveal hidden
// unchanged context around a hunk on demand: a gap between hunks is by
// definition identical on both sides of the diff, so reading it once at the
// diff's "new" commit (whichever commit `structuredDiff`/`commitDiff` diffed
// as the head side) is enough. Returns fewer lines than requested at EOF; not
// `git()` (which trims stdout) since a real file's leading/trailing blank
// lines would then throw off the line numbering.
export function fileLinesAtCommit(repoDir: string, commit: string, filePath: string, fromLine: number, count: number) {
  const r = spawnSync('git', ['-C', repoDir, 'show', `${commit}:${filePath}`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`cannot read ${filePath} at ${commit}: ${(r.stderr || '').trim()}`);
  const lines = (r.stdout || '').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop(); // trailing-newline artifact
  const start = Math.max(1, fromLine);
  return lines.slice(start - 1, start - 1 + Math.max(0, count));
}

// Materialize the tree of `commit` (content only, no `.git`) into `destDir` by
// piping `git archive` through `tar -x`. Used to reconstruct an already
// adopted/merged task's reviewed revision from the host repo once its clone is
// gone, so the review-view language server has a real tree to index — the
// "dynamically mount the git revision" path for LSP on finished requests.
// `destDir` must already exist and be empty.
export function materializeRevision(repoDir: string, commit: string, destDir: string) {
  const archive = spawnSync('git', ['-C', repoDir, 'archive', '--format=tar', commit], {
    maxBuffer: 512 * 1024 * 1024,
  });
  if (archive.status !== 0)
    throw new Error(`git archive ${commit} failed: ${(archive.stderr || '').toString().trim()}`);
  const untar = spawnSync('tar', ['-x', '-C', destDir], { input: archive.stdout });
  if (untar.status !== 0)
    throw new Error(`extracting ${commit} into ${destDir} failed: ${(untar.stderr || '').toString().trim()}`);
}

// --- mergeability (orchestrator.md §8) --------------------------------------
// CLEAN if `head` would land on `base` without conflicts, the way "Merge to
// base" actually lands it: mergeToBase() rebases the task branch onto the base
// tip and fast-forwards, so this simulates exactly that rebase and reports its
// outcome. It used to be a one-shot `git merge-tree --write-tree`, which
// answers a different question (would a MERGE of the two tips conflict) and is
// wrong about the rebase in both directions:
//   - a branch that edits a line and then reverts the edit merges clean
//     against a base that changed the same line, but replaying the edit commit
//     conflicts (a false CLEAN, so the Merge button failed after the Checks
//     tab promised otherwise);
//   - a base that already absorbed one of the branch's commits conflicts as a
//     merge of tips, but a rebase drops the duplicate and applies the rest (a
//     false CONFLICTS, disabling a merge that would have worked).
//
// When the branch already contains the base tip the rebase is a no-op, so
// that common case (the agent forked from, or just rebased onto, the current
// tip) answers CLEAN without materializing anything. Otherwise the rebase
// runs on a detached HEAD in a throwaway worktree under the OS temp dir, so
// the clone's own worktree, index, HEAD and branches are never touched
// (rebase.updateRefs is forced off for the same reason: on, it would move any
// branch whose tip is among the replayed commits, i.e. the task branch). A
// conflict stops a started rebase with its state dir on disk; failing to even
// start leaves none, and reads as UNKNOWN rather than CONFLICTS. The worktree
// is uniquely named and detached, so concurrent checks cannot collide.
// Deliberately no `git worktree prune` here: the agent may have live
// worktrees of its own at container paths the host cannot see, and pruning
// would break those. If a crash strands this check's own admin entry under
// .git/worktrees, git's gc expiry reclaims it.
export function mergeability(repoDir: string, base: string, head: string): Mergeability {
  const missing = (ref: string) =>
    git(repoDir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).code !== 0;
  if (missing(base) || missing(head)) return 'UNKNOWN';
  if (git(repoDir, ['merge-base', '--is-ancestor', base, head]).code === 0) return 'CLEAN';
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-mergecheck-'));
  try {
    if (git(repoDir, [...CLONE_GUARD, 'worktree', 'add', '--detach', wt, head]).code !== 0) return 'UNKNOWN';
    const r = git(wt, [...CLONE_GUARD, '-c', 'rebase.updateRefs=false', 'rebase', base]);
    if (r.code === 0) return 'CLEAN';
    const gitDir = git(wt, ['rev-parse', '--absolute-git-dir']).out;
    const conflicted =
      !!gitDir &&
      (fs.existsSync(path.join(gitDir, 'rebase-merge')) ||
        fs.existsSync(path.join(gitDir, 'rebase-apply')));
    if (conflicted) git(wt, [...CLONE_GUARD, 'rebase', '--abort']);
    return conflicted ? 'CONFLICTS' : 'UNKNOWN';
  } finally {
    git(repoDir, ['worktree', 'remove', '--force', wt]);
    fs.rmSync(wt, { recursive: true, force: true });
  }
}

// --- commit re-authoring (on adopt / merge) ---------------------------------
// The host repo's configured git author (local → global → system, exactly as a
// plain `git commit` there would resolve it). Returns null if either field is
// unset — callers then leave the agent's identity untouched rather than guess.
// The human's own git identity, as their repository reports it.
export type GitAuthor = { name: string; email: string };

export function hostGitAuthor(hostRepoDir: string): GitAuthor | null {
  const name = git(hostRepoDir, ['config', 'user.name']).out;
  const email = git(hostRepoDir, ['config', 'user.email']).out;
  if (!name || !email) return null;
  return { name, email };
}

// Rewrite every commit in `base..head` so its AUTHOR becomes `author`
// (name/email), preserving each commit's tree, parents, committer identity,
// author/committer dates, and full message verbatim — so any Co-Authored-By
// trailer survives untouched. Uses `commit-tree` plumbing, so it needs neither
// a checkout nor a clean working tree (adopt/forceApply never touch the clone's
// worktree). Returns the rewritten head sha (a dangling object — the caller
// must point a ref at it), or the original head when the range is empty.
export function reauthorRange(repoDir: string, base: string, head: string, author: GitAuthor) {
  const US = '\x1f';
  const listed = git(repoDir, ['rev-list', '--reverse', '--topo-order', '--parents', `${base}..${head}`]);
  if (listed.code !== 0 || !listed.out) return head; // nothing in range to rewrite
  const remap = new Map(); // old sha -> re-authored sha
  for (const line of listed.out.split('\n')) {
    const [sha, ...parents] = line.trim().split(/\s+/).filter(Boolean);
    const tree = gitOrThrow(repoDir, ['rev-parse', `${sha}^{tree}`]);
    // committer identity + both dates come straight from the original commit;
    // only the author name/email are overridden.
    const meta = gitOrThrowRaw(repoDir, ['show', '-s', `--format=%cn${US}%ce${US}%cD${US}%aD`, sha]).replace(/\n$/, '');
    const [cn, ce, cD, aD] = meta.split(US);
    const message = gitOrThrowRaw(repoDir, ['log', '-1', '--format=%B', sha]).replace(/\n+$/, '\n');
    const args = ['-C', repoDir, 'commit-tree', tree];
    for (const p of parents) args.push('-p', remap.get(p) || p); // remap in-range parents
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_AUTHOR_DATE: aD,
      GIT_COMMITTER_NAME: cn,
      GIT_COMMITTER_EMAIL: ce,
      GIT_COMMITTER_DATE: cD,
    };
    const res = spawnSync('git', args, { encoding: 'utf8', input: message, env });
    if (res.status !== 0) throw new Error(`commit-tree for ${sha} failed: ${(res.stderr || '').trim()}`);
    remap.set(sha, res.stdout.trim());
  }
  return remap.get(head) || head;
}

// Re-author a task branch's own commits (those in `baseSha..tip`) to the host
// repo's configured git author, then point the clone's task branch at the
// rewritten tip so the caller's `git fetch … refs/heads/<taskBranch>` imports
// the re-authored objects. No-op (returns the current tip) when the host has no
// configured author or the base tip is unknown (can't scope the range).
//
// @deprecated 2026-07-23 — since commits-as-user (github-integration-spike.md
// §1) the agent already authors/commits as the host user, so this reproduces
// identical SHAs and is a no-op; it survives only to normalize *legacy*
// agent-identity task branches (created before that change) on the way into the
// host repo. Safe to remove once no such pre-commits-as-user task branches
// remain to adopt/merge/publish.
function reauthorForHost(hostRepoDir: string, cloneRepoDir: string, taskBranch: string, baseSha: string | null) {
  const tip = gitOrThrow(cloneRepoDir, ['rev-parse', taskBranch]);
  const author = hostGitAuthor(hostRepoDir);
  if (!author || !baseSha) return tip;
  const rewritten = reauthorRange(cloneRepoDir, baseSha, tip, author);
  if (rewritten !== tip) {
    gitOrThrow(cloneRepoDir, ['update-ref', `refs/heads/${taskBranch}`, rewritten, tip]);
  }
  return rewritten;
}

// --- Materialize a task branch in the host repo ------------------------------
// Turn a clone's task branch into a real LOCAL branch in the host repo:
// re-author to the host git author if needed (a no-op now that the agent
// commits as the user — github-integration-spike.md §1 — so this only rewrites
// legacy agent-identity ranges), bring the objects across, and point
// `newBranch` at the (possibly rewritten) tip. Never touches the base branch,
// HEAD, or the working tree — it only creates a ref. This is the shared seam
// between Adopt and a future Publish-to-GitHub (being scoped as a separate
// task): both materialize the branch host-side, and Publish additionally
// pushes it to the remote.
// What it takes to put a task's branch into the human's own repository.
export type MaterializeBranchArgs = {
  hostRepoDir: string;
  cloneRepoDir: string;
  taskBranch: string;
  newBranch: string;
  // Null when the base tip could not be resolved — the branch is still
  // materialized, only its recorded base is unknown.
  baseSha: string | null;
};

export function materializeBranch(
  { hostRepoDir, cloneRepoDir, taskBranch, newBranch, baseSha }: MaterializeBranchArgs,
) {
  if (!newBranch) throw new Error('a branch name is required');

  // never clobber an existing branch
  if (git(hostRepoDir, ['show-ref', '--verify', '--quiet', `refs/heads/${newBranch}`]).code === 0) {
    throw new Error(`branch "${newBranch}" already exists — choose another name`);
  }

  // re-author the agent's commits to the host git author before importing them
  const sha = reauthorForHost(hostRepoDir, cloneRepoDir, taskBranch, baseSha);

  // bring the commits' objects into the host repo, then create the ref
  gitOrThrow(hostRepoDir, ['fetch', cloneRepoDir, `refs/heads/${taskBranch}`]);
  gitOrThrow(hostRepoDir, ['branch', newBranch, sha]);
  return { branch: newBranch, sha };
}

// Bring a task branch's objects into the host repo under a namespaced ref
// (`refs/greenhouse/tasks/<taskId>`) instead of a real branch — invisible to
// `git branch`/the Codebase tab's picker, but enough to keep the commit (and
// everything it can reach) from ever being garbage-collected. This is what
// lets a doc reference (or the file-sheet's revision selector, DocSheet.tsx)
// keep reading a task's own commits by sha through `readFileAtRevision`
// forever — including a task that's later abandoned and has its clone deleted,
// which otherwise would have taken those commits with it (mcp-contract.md §3
// documents that exact tradeoff for the *review diff*'s commit list; this
// gives file content at those commits the same durability). Called from
// applySignal whenever a free-text field is resolved for doc references, so
// the ref tracks the clone's tip as of every point one might have been taken.
// Best-effort by design — the caller swallows a failure, since a doc
// reference still resolves once a later signal succeeds in preserving it.
export function preserveTaskRevision({ hostRepoDir, cloneRepoDir, taskBranch, taskId }: { hostRepoDir: string; cloneRepoDir: string; taskBranch: string; taskId: string }) {
  gitOrThrow(hostRepoDir, ['fetch', '--no-tags', cloneRepoDir, `+refs/heads/${taskBranch}:refs/greenhouse/tasks/${taskId}`]);
}

// --- Adopt -------------------------------------------------------------------
// Import the task's work into the host repo as a NEW branch. The base branch was
// just the starting point the agent built on; the human decides how to integrate
// the new branch (merge/PR) afterward. Adopt is exactly "materialize the branch
// and stop" — the thin wrapper keeps that intent named at the call site.
export function adopt(args: MaterializeBranchArgs) {
  return materializeBranch(args);
}

// Thrown specifically when the merge itself conflicts (as opposed to setup
// problems like a missing base branch or a dirty working tree) — callers use
// this to tell "the work needs a rebase" apart from "fix your repo state".
export class MergeConflictError extends Error {}

// Is `branch` the one the host worktree has checked out? Only then does an
// integration touch that worktree, and only then does its state constrain what
// the integration may do. A bare repo has no worktree, and a detached HEAD is
// on no branch at all (symbolic-ref fails), so both answer false.
function isCheckedOutBranch(hostRepoDir: string, branch: string) {
  if (git(hostRepoDir, ['rev-parse', '--is-bare-repository']).out === 'true') return false;
  const head = git(hostRepoDir, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return head.code === 0 && head.out === branch;
}

// Refuse to write a worktree the human has unsaved work in. Called only for the
// branch that worktree is actually on: an integration into any other branch
// moves a ref and leaves every file on disk alone, so it goes ahead however
// dirty the tree is. Untracked files count here, unlike in the task clone,
// because a fast-forward or a reset that would overwrite one stops anyway, and
// the reader of this message is the person whose files they are.
function requireCleanWorktree(hostRepoDir: string, branch: string) {
  if (!git(hostRepoDir, ['status', '--porcelain']).out) return;
  throw new Error(
    `${branch} is checked out in your repo with uncommitted changes; commit or stash them first`,
  );
}

// --- Merge to base -----------------------------------------------------------
// Integrate the task's work directly into the host repo's base branch. Unlike
// adopt, this DOES advance the base branch — for small projects where a
// separate branch + PR is unnecessary. The task's commits are always rebased
// onto the base tip first (in the clone's working tree, which is still around
// at this point) so the result is a linear fast-forward — no merge commit, no
// history interleaved with whatever landed on base in the meantime. If base is
// the branch checked out in the host worktree it must be clean, and the
// fast-forward lands in the working tree; otherwise the ref is advanced
// without touching any worktree. Throws on conflicts, leaving every
// ref/worktree untouched.
export function mergeToBase({ hostRepoDir, cloneRepoDir, taskBranch, base }: { hostRepoDir: string; cloneRepoDir: string; taskBranch: string; base: string }) {
  if (!base) throw new Error('a base branch is required');

  if (git(hostRepoDir, ['show-ref', '--verify', '--quiet', `refs/heads/${base}`]).code !== 0) {
    throw new Error(`base branch "${base}" does not exist in the host repo`);
  }
  // The fully qualified spelling, not a bare `rev-parse <base>`: a tag sharing
  // the branch's name would win a bare lookup (see resolveBaseSha) and the
  // update-ref below would then fail on an old value the branch never had.
  const baseSha = gitOrThrow(hostRepoDir, ['rev-parse', `refs/heads/${base}`]);

  // Is the host worktree on the base? That decides the closing move below (a
  // real fast-forward, or a bare ref update) and, with it, whether the human's
  // own uncommitted work is in the way at all: a worktree sitting on some other
  // branch is never touched, so its state does not matter here.
  const isCheckedOut = isCheckedOutBranch(hostRepoDir, base);
  // Asked here rather than just before the fast-forward, which is where it used
  // to be: the merge rebases and re-authors the task's commits in the clone on
  // the way there, so refusing that late rewrote the branch for a merge that
  // never happened.
  if (isCheckedOut) requireCleanWorktree(hostRepoDir, base);

  // An unclean clone worktree makes `git rebase` refuse before it looks at a
  // single commit, and that refusal used to be reported as merge conflicts,
  // triggering the ask-the-agent-to-rebase recovery for something no rebase
  // can fix. Say what is actually wrong instead. Untracked files (the .agent/
  // runtime state always present in a task clone) don't block a rebase, so
  // only tracked-file changes count.
  if (git(cloneRepoDir, [...CLONE_GUARD, 'status', '--porcelain', '-uno']).out) {
    throw new Error('the task workspace has uncommitted changes; ask the agent to commit or discard them first');
  }

  // Rebase the task branch onto the base tip inside the clone's own working
  // tree, so the history that lands on base is linear. Fetch by SHA so the
  // clone imports the exact commit resolved above.
  gitOrThrow(cloneRepoDir, ['fetch', hostRepoDir, baseSha]);
  gitOrThrow(cloneRepoDir, [...CLONE_GUARD, 'checkout', taskBranch]);
  const preRebaseTip = gitOrThrow(cloneRepoDir, ['rev-parse', taskBranch]);
  const r = git(cloneRepoDir, [...CLONE_GUARD, 'rebase', baseSha]);
  if (r.code !== 0) {
    git(cloneRepoDir, [...CLONE_GUARD, 'rebase', '--abort']);
    throw new MergeConflictError(`rebase onto ${base} has conflicts — resolve them manually`);
  }
  const rebasedTip = gitOrThrow(cloneRepoDir, ['rev-parse', taskBranch]);
  // Did the rebase actually rewrite the task's commits (base had moved since the
  // agent last committed)? Decide this from the rebase alone, BEFORE re-authoring
  // (which always changes the shas) so a no-op rebase isn't misreported.
  const didRebase = rebasedTip !== preRebaseTip;

  // Re-author the task's commits to the host git author (see reauthorForHost).
  const sha = reauthorForHost(hostRepoDir, cloneRepoDir, taskBranch, baseSha);

  // If the commits were rewritten (rebase and/or re-author), the ones that land
  // on base carry brand-new hashes — the ones recorded at submit time are now
  // superseded. Describe the move so the caller can publish an "auto-rebased"
  // timeline event listing the real merged commits (a no-op rebase onto an
  // unchanged base leaves the tip unchanged and yields null).
  const short = (s: string) => git(cloneRepoDir, ['rev-parse', '--short', s]).out || s.slice(0, 7);
  const rebased =
    didRebase
      ? {
          base,
          from: preRebaseTip,
          fromShort: short(preRebaseTip),
          to: sha,
          toShort: short(sha),
          commits: commitList(cloneRepoDir, baseSha, sha).map(({ sha, shortSha, subject }: { sha: string; shortSha: string; subject: string }) => ({
            sha,
            shortSha,
            subject,
          })),
        }
      : null;

  // bring the rebased commits' objects into the host repo
  gitOrThrow(hostRepoDir, ['fetch', cloneRepoDir, `refs/heads/${taskBranch}`]);

  if (isCheckedOut) {
    // Working tree is on base, and was clean when this started (checked
    // above), so fast-forward for real: the result shows up in that worktree.
    gitOrThrow(hostRepoDir, ['merge', '--ff-only', sha]);
  } else {
    // base isn't checked out — the rebase guarantees base is now an ancestor,
    // so this is always a fast-forward.
    gitOrThrow(hostRepoDir, ['update-ref', `refs/heads/${base}`, sha, baseSha]);
  }
  return { branch: base, baseSha, taskSha: sha, rebased };
}

// --- Force apply to a branch -------------------------------------------------
// Force-overwrite an existing local branch of the host repo to point at the
// task's work exactly as it is — no rebase, no fast-forward requirement, NOT
// gated by mergeability. The point is to let a rework that diverged from its
// starting point *become* that branch: when the agent was told to rework a
// branch, the result generally isn't a descendant of that branch's current tip,
// so neither Adopt (new branch) nor Merge (linear fast-forward) fits. Commits
// currently on the branch that aren't part of the task's work are discarded.
//
// The target is either the task's base branch or its `tip` — the branch the
// request was forked off to rework — so `base` is passed separately from
// `branch`: it only scopes the legacy re-authoring range below, and is not
// necessarily the ref being overwritten.
//
// If the target is checked out in the host worktree it must be clean, and the
// working tree is reset to the new tip; otherwise the ref is force-updated
// without touching any worktree.
export function forceApplyToBranch({ hostRepoDir, cloneRepoDir, taskBranch, branch, base }: { hostRepoDir: string; cloneRepoDir: string; taskBranch: string; branch: string; base: string }) {
  if (!branch) throw new Error('a target branch is required');
  if (!base) throw new Error('a base branch is required');

  if (git(hostRepoDir, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).code !== 0) {
    throw new Error(`branch "${branch}" does not exist in the host repo`);
  }
  // Fully qualified for the same reason as in mergeToBase: a same-named tag
  // must not win the lookup.
  const baseTipSha = git(hostRepoDir, ['rev-parse', `refs/heads/${base}`]).out || null;
  // What the target pointed at before the overwrite — returned so the caller
  // can name the commits this discards.
  const previousSha = gitOrThrow(hostRepoDir, ['rev-parse', `refs/heads/${branch}`]);

  // As in mergeToBase: the human's own uncommitted work only stands in the way
  // when the target is the branch their worktree is on, and asking before the
  // re-authoring below means a refusal leaves the task's commits alone.
  const isCheckedOut = isCheckedOutBranch(hostRepoDir, branch);
  if (isCheckedOut) requireCleanWorktree(hostRepoDir, branch);

  // re-author the agent's commits (those not already on base) to the host git
  // author before importing them
  const sha = reauthorForHost(hostRepoDir, cloneRepoDir, taskBranch, baseTipSha);

  // bring the task commits' objects into the host repo
  gitOrThrow(hostRepoDir, ['fetch', cloneRepoDir, `refs/heads/${taskBranch}`]);

  if (isCheckedOut) {
    // Working tree is on the target, and was clean when this started (checked
    // above), so reset hard: the overwrite shows up in that worktree too.
    gitOrThrow(hostRepoDir, ['reset', '--hard', sha]);
  } else {
    // the target isn't checked out — force-update the ref, no ancestry check.
    gitOrThrow(hostRepoDir, ['update-ref', `refs/heads/${branch}`, sha]);
  }
  return { branch, previousSha, taskSha: sha };
}

// --- project Containerfile extension (container-sandbox.md §3) -------------
// The project config dir was renamed .adoption -> .greenhouse: read EVERYTHING
// from .greenhouse if it exists at the base tip, else EVERYTHING from
// .adoption, else (neither committed yet) .greenhouse. Never a mix of the two.
const PROJECT_CONFIG_DIRS = ['.greenhouse', '.adoption'];

// One file out of a project's developer-local, uncommitted `.greenhouse/` overlay
// (project-config.ts, which owns where that directory is and what may go in it),
// or null when the project has no override for it. Lives here rather than there so
// the dependency runs one way: the git-layer readers below need only "is there an
// override?", and project-config.ts is free to import them for its validation.
export function readLocalConfigFile(overlayDir: string | null, name: string) {
  if (!overlayDir) return null;
  try {
    return fs.readFileSync(path.join(overlayDir, name), 'utf8');
  } catch {
    return null; // absent, or unreadable — either way there's no override
  }
}

export function resolveProjectConfigDir(repoDir: string, baseBranch: string) {
  for (const dir of PROJECT_CONFIG_DIRS) {
    if (git(repoDir, ['cat-file', '-e', `${baseBranch}:${dir}`]).code === 0) return dir;
  }
  return PROJECT_CONFIG_DIRS[0];
}

// Read `<project-config-dir>/<name>` from the given ref (the BASE branch tip for
// a task — never the task branch/clone — so the agent can extend its own sandbox
// only by getting a change merged into base first, not unilaterally mid-task),
// unless the project has a developer-local override for that file, which wins
// outright. Returns `{ source: 'local' | 'committed', text }`, or null when
// neither has it.
//
// `overlayDir` is the project's uncommitted `.greenhouse/` overlay directory
// (project-config.ts; null for a caller with no project in hand). Whole-file, per
// file, never a merge — see that module's header for why, and which readers this
// therefore applies to.
export function resolveProjectConfigFile(repoDir: string, ref: string, name: string, overlayDir: string | null = null) {
  const local = readLocalConfigFile(overlayDir, name);
  if (local != null) return { source: 'local', text: local };
  const dir = resolveProjectConfigDir(repoDir, ref);
  const r = git(repoDir, ['show', `${ref}:${dir}/${name}`]);
  return r.code === 0 ? { source: 'committed', text: r.out } : null;
}

export function readProjectConfigFile(repoDir: string, ref: string, name: string, overlayDir: string | null = null) {
  return resolveProjectConfigFile(repoDir, ref, name, overlayDir)?.text ?? null;
}

export function readProjectContainerfile(repoDir: string, baseBranch: string, overlayDir: string | null = null) {
  return readProjectConfigFile(repoDir, baseBranch, 'Containerfile', overlayDir);
}

// Dependency manifests/lockfiles a project's Containerfile extension may want at
// build time, so it can pre-install the repo's OWN dependencies (`bun install`,
// `uv sync`, `cargo fetch`, …) and not just system packages. Basenames only —
// matched anywhere in the tree, so a monorepo's per-package manifests all come
// along.
const DEP_MANIFEST_FILES = new Set([
  'package.json', 'bun.lock', 'bun.lockb', 'package-lock.json', 'npm-shrinkwrap.json',
  'yarn.lock', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc',
  'pyproject.toml', 'uv.lock', 'poetry.lock', 'Pipfile', 'Pipfile.lock', 'requirements.txt',
  'Cargo.toml', 'Cargo.lock', 'go.mod', 'go.sum',
  'Gemfile', 'Gemfile.lock', 'composer.json', 'composer.lock', 'mix.exs', 'mix.lock',
]);

// A manifest inside a vendored dependency tree describes a *dependency*, not
// this repo, and is already pinned by the lockfile above it — staging those
// would bloat the context and make the image rebuild on things that aren't
// this repo's pins. (Usually they aren't committed at all; some repos do.)
const VENDORED_DIRS = new Set(['node_modules', 'vendor', 'bower_components', 'third_party', '.venv', 'venv']);

// Same `git cat-file` as git(), but keeping stdout as raw bytes: a lockfile can
// be binary (bun.lockb), and utf8-decoding one would corrupt it.
function gitBlob(repoDir: string, sha: string) {
  const r = spawnSync('git', ['-C', repoDir, 'cat-file', 'blob', sha], { maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git cat-file blob ${sha} failed: ${String(r.stderr || '').trim()}`);
  return r.stdout;
}

// Every dependency manifest committed at `ref`, as the build context for that
// project's derived image (podman.ts's ensureProjectImage): the `files` found and
// a `stage()` that writes them into a build dir.
//
// Manifests only, never the whole tree, and that's the point of the mechanism.
// podman keys the `COPY` that brings this context into the image on the staged
// files' *content*, so the install step rebuilds exactly when one of them is
// edited: staging the whole tree would rebuild it on every commit, and staging
// nothing leaves a project unable to install its own dependencies at all (the
// build context is otherwise empty — design/container-sandbox.md §3.1).
//
// Read from the same ref as the Containerfile — the BASE tip for a task — so a
// pin the agent bumps mid-task doesn't silently re-cut its own sandbox.
export function readProjectDepManifests(repoDir: string, ref: string) {
  const files: { path: string; blob: string }[] = [];
  // -z: NUL-separated records, and no path quoting/escaping to undo.
  const r = git(repoDir, ['ls-tree', '-r', '-z', ref]);
  if (r.code === 0) {
    for (const entry of r.out.split('\0')) {
      const tab = entry.indexOf('\t'); // "<mode> <type> <sha>\t<path>"
      if (tab < 0) continue;
      const [mode, type, blob] = entry.slice(0, tab).split(' ');
      // Regular files only (100644/100755). A symlinked manifest's blob is its
      // target *path*, which staged as a file is a manifest that parses as
      // garbage — skip it and let the install fail on the missing file instead.
      if (type !== 'blob' || !mode.startsWith('100')) continue;
      const filePath = entry.slice(tab + 1);
      const dirs = filePath.split('/');
      if (!DEP_MANIFEST_FILES.has(dirs.pop()!)) continue;
      // `..` can't appear in a valid git tree, but stage() writes these paths to
      // a host directory, so don't take that on trust.
      if (dirs.some((d) => d === '..' || VENDORED_DIRS.has(d))) continue;
      files.push({ path: filePath, blob });
    }
    // Sorted for determinism: callers report what was staged, and a list that
    // moved with git's traversal order would make that read as a change.
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }
  return {
    files,
    // Write them into `destDir`, keeping their repo-relative paths, so a
    // Containerfile finds `app/bun.lock` next to `app/package.json` exactly as
    // its install command expects. Returns the paths staged.
    stage(destDir: string) {
      for (const f of files) {
        const dest = path.join(destDir, f.path);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, gitBlob(repoDir, f.blob));
      }
      return files.map((f) => f.path);
    },
  };
}

// `<project-config-dir>/lsp.json` — the language→server registry a repo commits
// alongside the servers its Containerfile installs
// (`{"zig": {"command": ["zls"], "extensions": [".zig"]}}`). It is the *whole*
// registry (LspManager#_registry): we ship no defaults, and a global setting
// would only ever be half a configuration, since the binary it names has to come
// from this repo's own image anyway. Same ref rule and same trust boundary as the
// Containerfile: read from the base tip, so a change lands only through review.
//
// An entry needs a usable `command` argv and, to match any file, `extensions`.
// It may also carry `preopenFiles` (`{extensions?, skipIfProjectFile?}`), for a
// server that only sees the files it is handed — see LspManager#_preopenProject.
// Anything malformed is dropped rather than half-applied, and a malformed file is
// ignored entirely: a review must never hard-fail on it, and a broken entry
// should read as "this language isn't configured" rather than as a lookup that
// mysteriously fails.
export function readProjectLspServers(repoDir: string, ref: string, overlayDir: string | null = null) {
  return parseLspServers(readProjectConfigFile(repoDir, ref, 'lsp.json', overlayDir));
}

// The parsing/normalizing half of readProjectLspServers, over already-read text —
// so the settings UI can tell the human which entries of a local `lsp.json` this
// would drop (project-config.ts's validateLocalConfigFile) instead of leaving them
// to discover it as a peek that never offers itself.
export function parseLspServers(raw: string | null) {
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const out: any = {};
  for (const [langId, entry] of Object.entries(parsed as Record<string, any>)) {
    const command = entry?.command;
    if (!Array.isArray(command) || !command.length) continue;
    if (!command.every((a) => typeof a === 'string' && a.length)) continue;
    const extensions = Array.isArray(entry.extensions)
      ? entry.extensions.filter((e: unknown) => typeof e === 'string' && e.length)
      : [];
    const preopenFiles = preopenOf(entry.preopenFiles);
    out[langId] = {
      command,
      ...(extensions.length ? { extensions } : {}),
      ...(preopenFiles ? { preopenFiles } : {}),
    };
  }
  return Object.keys(out).length ? out : null;
}

// The `preopenFiles` half of a registry entry, normalized the same defensive way:
// both keys optional, anything that isn't a list of non-empty strings dropped. An
// empty object is still meaningful ("pre-open, using my own extensions, with no
// project file to skip on"), so only a non-object yields null.
function preopenOf(rule: unknown): { extensions?: string[]; skipIfProjectFile?: string[] } | null {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return null;
  const r = rule as Record<string, unknown>;
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((e) => typeof e === 'string' && e) : []);
  const extensions = strings(r.extensions);
  const skipIfProjectFile = strings(r.skipIfProjectFile);
  return {
    ...(extensions.length ? { extensions } : {}),
    ...(skipIfProjectFile.length ? { skipIfProjectFile } : {}),
  };
}

// --- codebase browser --------------------------------------------------
// Tracked + untracked-but-not-ignored files, relative to repoDir — lets the
// Codebase tab's directory tree reuse git's own .gitignore handling instead
// of reimplementing it. -z / NUL-split survives filenames with newlines.
export function listTrackedFiles(repoDir: string) {
  const r = git(repoDir, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  if (r.code !== 0 || !r.out) return [];
  return r.out.split('\0').filter(Boolean).sort();
}

// --- Codebase tab: filename search over the working tree --------------------
// Match `query` as a literal substring against the repo-relative paths that
// listTrackedFiles returns, so "search by filename" sits alongside the ripgrep
// content search. Smart-case like rg (case-insensitive unless the query holds
// an uppercase letter). Basename matches rank above ones that only hit a
// directory segment; within each, earlier match position then shorter/earlier
// path. Returns `{ path, ranges }` where `ranges` are char-index [start,end]
// spans of every occurrence of the query in the path, for the renderer to
// <mark>. Cheap in-memory filter, so it's safe to run on every keystroke.
export function searchFilenames(repoDir: string, query: string, maxResults = 50) {
  return filterFilenames(listTrackedFiles(repoDir), query, maxResults);
}

// The filename-search core, factored out so it can run over any file list — the
// working tree's (searchFilenames) or a revision's (`git ls-tree`, see
// listFilesAtRevision). Same smart-case + ranking + range computation.
export function filterFilenames(files: string[], query: string, maxResults = 50) {
  const q = String(query || '');
  if (!q.trim()) return [];
  const caseSensitive = /[A-Z]/.test(q);
  const needle = caseSensitive ? q : q.toLowerCase();
  const matched = [];
  for (const p of files) {
    const hay = caseSensitive ? p : p.toLowerCase();
    if (!hay.includes(needle)) continue;
    const ranges = [];
    for (let from = 0; ; ) {
      const idx = hay.indexOf(needle, from);
      if (idx === -1) break;
      ranges.push([idx, idx + needle.length]);
      from = idx + needle.length;
    }
    const baseStart = p.lastIndexOf('/') + 1;
    const inBase = ranges[0][0] >= baseStart;
    matched.push({ path: p, ranges, inBase, pos: ranges[0][0] });
  }
  matched.sort((a, b) => {
    if (a.inBase !== b.inBase) return a.inBase ? -1 : 1;
    if (a.pos !== b.pos) return a.pos - b.pos;
    if (a.path.length !== b.path.length) return a.path.length - b.path.length;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  return matched.slice(0, maxResults).map(({ path: p, ranges }) => ({ path: p, ranges }));
}

// --- Codebase tab: ripgrep search over the working tree ---------------------
// Shell out to the system `rg` (ripgrep) inside the repo's working tree. rg
// honors .gitignore by default, so hits line up with what `listTrackedFiles`
// shows in the file tree. `--hidden` makes rg also search dotfiles/dotdirs
// (e.g. `.gitignore`), which it otherwise skips even though `listTrackedFiles`
// includes them; `.git` itself is excluded explicitly since `--hidden` doesn't
// imply ripgrep's usual implicit skip of it. `query` is matched literally (`--fixed-strings`) —
// regex search isn't offered, so characters like `(` or `*` search for
// themselves instead of erroring out as bad regex syntax; smart-case still
// applies. A missing `rg` binary surfaces as `{ error }` rather than throwing.
// Results are capped so a pathological query can't flood
// the stdio channel. Each match carries char-index `ranges` (converted from
// rg's byte offsets) so the renderer can highlight the matched span directly.
const MAX_MATCH_LINE = 400;
// How much of the line before the first match a clipped window keeps, so a hit
// clipped out of the middle of a long line still shows what precedes it.
const CLIP_LEAD = 40;

// Clip a long line for display, keeping its *first match* inside the window.
// Clipping the head of the line instead (which is what this used to do) meant a
// match past column 400, which is routine in a minified bundle, a data blob or
// a long generated line, came back as a hit whose 400 shown characters held no
// match at all: every range fell outside the clip and was dropped, so the row
// rendered with nothing marked in it. Ranges outside the window are dropped and
// the rest are rebased onto it. Shared by both search backends, which clip
// identically. Ranges must be sorted ascending.
function clipMatchLine(text: string, ranges: [number, number][]): { text: string; ranges: [number, number][] } {
  if (text.length <= MAX_MATCH_LINE) return { text, ranges };
  const first = ranges[0];
  // A first match that already fits in the head of the line keeps the old
  // window, so an ordinary long line still reads from its start.
  const from = !first || first[1] <= MAX_MATCH_LINE ? 0 : Math.max(0, first[0] - CLIP_LEAD);
  const to = from + MAX_MATCH_LINE;
  return {
    text: text.slice(from, to),
    ranges: ranges
      .filter(([start, end]) => start >= from && start < to && end > start)
      .map(([start, end]) => [start - from, Math.min(end, to) - from] as [number, number]),
  };
}

// Async so it never blocks the orchestrator's event loop while rg runs — a slow
// search on a huge tree can't stall task scheduling or a later keystroke's
// search. Pass `signal` (an AbortSignal) to kill an in-flight rg when a newer
// search supersedes it; a killed search resolves as `{ aborted: true }` and the
// caller ignores it. Returns a Promise; the shape is otherwise unchanged.
// One matching line, with the byte ranges of the matches within it mapped to
// character offsets so a multibyte line still highlights correctly.
export type SearchHit = {
  path: string;
  line: number;
  text: string;
  ranges: [number, number][];
};

export type SearchResult = {
  results: SearchHit[];
  truncated: boolean;
  aborted?: boolean;
  error?: string;
};

// One `--json` event from ripgrep, as far as this reads it.
type RipgrepEvent = {
  type?: string;
  data?: {
    path?: { text?: string };
    lines?: { text?: string };
    line_number?: number;
    submatches?: { start: number; end: number }[];
  };
};

// Both searches are line-oriented and literal, so a query holding a newline can
// never match a line, but neither tool said so. ripgrep rejected the pattern
// outright, which reached the results panel as a raw regex error ("the literal
// '\n' is not allowed in a regex. Consider enabling multiline mode…"), and
// `git grep -F` reads a multi-line pattern as one alternative per line, so a
// pasted snippet came back as a pile of hits for its individual lines with
// nothing marked in them. Both now answer the same way an unmatchable query
// does. Reachable by pasting into either search box, which is the only way to
// get a newline into them (a multi-line *selection* is already refused a search
// by searchQueryFor).
const searchableQuery = (q: string): boolean => !!q.trim() && !q.includes('\n');

export function searchWorkingTree(
  repoDir: string,
  query: string,
  maxResults = 500,
  { signal }: { signal?: AbortSignal } = {},
): Promise<SearchResult> {
  const q = String(query || '');
  if (!searchableQuery(q)) return Promise.resolve({ results: [], truncated: false });
  if (signal?.aborted) return Promise.resolve({ results: [], truncated: false, aborted: true });

  return new Promise<any>((resolve) => {
    let child;
    try {
      // `--sort=path` is what makes the result set *stable*: without it rg walks
      // the tree on several threads and prints each file's matches as that
      // worker finishes, so the order, and therefore which matches survive the
      // `maxResults` cap, differs between two runs of the same query. That was
      // visible as a list that reshuffled on every keystroke and dropped a
      // different ~70% of a common query's hits each time it was run. Sorting
      // costs rg its parallelism (measured 9ms → 22ms over this repo, 125ms →
      // 657ms over a 793MB unignored node_modules), which the 120ms typing
      // debounce absorbs, and it keeps the cap deterministic *and* early: the
      // parse below can still stop at maxResults rather than reading every
      // match to sort them here, on the orchestrator's own event loop.
      child = spawn('rg', ['--json', '--sort=path', '--smart-case', '--fixed-strings', '--hidden', '-g', '!.git', '--', q, '.'], { cwd: repoDir, signal });
    } catch (e) {
      resolve({ results: [], truncated: false, error: String((e instanceof Error && e.message) || e) });
      return;
    }
    const MAX_BYTES = 64 * 1024 * 1024;
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outBytes = 0;
    child.stdout!.on('data', (d: Buffer) => {
      if (outBytes < MAX_BYTES) outChunks.push(d);
      outBytes += d.length;
    });
    child.stderr!.on('data', (d: Buffer) => errChunks.push(d));

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.name === 'AbortError') return resolve({ results: [], truncated: false, aborted: true });
      const msg = err.code === 'ENOENT' ? 'ripgrep (rg) is not installed on the host' : String(err.message || err);
      resolve({ results: [], truncated: false, error: msg });
    });

    child.on('close', (code) => {
      if (signal?.aborted) return resolve({ results: [], truncated: false, aborted: true });
      // rg exit codes: 0 = matches found, 1 = no matches, 2 = error (e.g. bad regex).
      if (code === 2) {
        return resolve({ results: [], truncated: false, error: Buffer.concat(errChunks).toString('utf8').trim() || 'search failed' });
      }
      const stdout = Buffer.concat(outChunks).toString('utf8');
      const results: SearchHit[] = [];
      let truncated = false;
      for (const line of stdout.split('\n')) {
        if (!line) continue;
        let evt: RipgrepEvent;
        try { evt = JSON.parse(line); } catch { continue; }
        if (evt.type !== 'match') continue;
        if (results.length >= maxResults) { truncated = true; break; }
        const d = evt.data ?? {};
        const raw = d.lines?.text ?? '';
        const text = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
        // rg reports submatch offsets in bytes; map them to JS string (char)
        // indices via a Buffer so highlighting stays correct for multibyte lines.
        const buf = Buffer.from(text, 'utf8');
        const byteToChar = (off: number) => buf.subarray(0, off).toString('utf8').length;
        const ranges: [number, number][] = (d.submatches || []).map(
          (m: { start: number; end: number }) => [byteToChar(m.start), byteToChar(m.end)] as [number, number],
        );
        const clipped = clipMatchLine(text, ranges);
        // Searching '.' prefixes paths with './'; drop it so they match the
        // repo-relative paths listTrackedFiles/the file tree use.
        const relPath = (d.path?.text ?? '').replace(/^\.\//, '');
        results.push({ path: relPath, line: d.line_number ?? 0, text: clipped.text, ranges: clipped.ranges });
      }
      resolve({ results, truncated });
    });
  });
}

// --- Codebase tab: browsing a specific revision -----------------------------
// The Codebase tab defaults to the live working tree, but a revision (branch or
// commit) can be selected instead; these read the tree/files/search at that
// revision via git rather than off disk. `rev` is any commit-ish git resolves.

// Resolve a commit-ish to its full SHA, or null if it doesn't resolve. Used to
// validate a typed revision and to key the LSP index by concrete commit.
export function resolveCommitish(repoDir: string, rev: string) {
  const r = git(repoDir, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]);
  return r.code === 0 && r.out ? r.out : null;
}

// The tracked file list at a revision (the `listTrackedFiles` analog for a
// commit): everything in the tree, repo-relative, sorted.
export function listFilesAtRevision(repoDir: string, rev: string) {
  const r = git(repoDir, ['ls-tree', '-r', '--name-only', '-z', rev]);
  if (r.code !== 0 || !r.out) return [];
  return r.out.split('\0').filter(Boolean).sort();
}

// One file's content at a revision, matching readCodebaseFile's shape
// (truncated/binary flags + size), read from the blob rather than disk.
export function readFileAtRevision(repoDir: string, rev: string, filePath: string, maxSize: number) {
  const spec = `${rev}:${filePath}`;
  const sizeR = git(repoDir, ['cat-file', '-s', spec]);
  if (sizeR.code !== 0) throw new Error(`not a file at ${rev}: ${filePath}`);
  const size = Number(sizeR.out) || 0;
  if (maxSize != null && size > maxSize) return { path: filePath, size, truncated: true, binary: false, content: '' };
  const blob = spawnSync('git', ['-C', repoDir, 'cat-file', 'blob', spec], { maxBuffer: 256 * 1024 * 1024 });
  if (blob.status !== 0) throw new Error(`cannot read ${filePath} at ${rev}: ${(blob.stderr || '').toString().trim()}`);
  const buf = blob.stdout;
  const binary = buf.subarray(0, 8000).includes(0);
  return { path: filePath, size, truncated: false, binary, content: binary ? '' : buf.toString('utf8') };
}

// One file's raw *bytes* at a revision — for a blob the renderer needs whole
// and undecoded (an image a Markdown doc embeds; see readCodebaseImage).
// readFileAtRevision can't serve that: it decodes to utf8 and reports a binary
// verdict instead of the bytes.
export function readBlobAtRevision(repoDir: string, rev: string, filePath: string, maxSize: number) {
  const spec = `${rev}:${filePath}`;
  const sizeR = git(repoDir, ['cat-file', '-s', spec]);
  if (sizeR.code !== 0) throw new Error(`not a file at ${rev}: ${filePath}`);
  const size = Number(sizeR.out) || 0;
  if (maxSize != null && size > maxSize) throw new Error(`file too large: ${filePath}`);
  const blob = spawnSync('git', ['-C', repoDir, 'cat-file', 'blob', spec], { maxBuffer: 256 * 1024 * 1024 });
  if (blob.status !== 0) throw new Error(`cannot read ${filePath} at ${rev}: ${(blob.stderr || '').toString().trim()}`);
  return blob.stdout;
}

// A window of a file's lines at a revision (the readTaskFile analog for the LSP
// peek snippets when a revision is selected). Whole file when `fromLine` is null.
export function readFileLinesAtRevision(repoDir: string, rev: string, filePath: string, fromLine: number, count: number) {
  const blob = spawnSync('git', ['-C', repoDir, 'cat-file', 'blob', `${rev}:${filePath}`], {
    maxBuffer: 256 * 1024 * 1024,
  });
  if (blob.status !== 0) throw new Error(`cannot read ${filePath} at ${rev}: ${(blob.stderr || '').toString().trim()}`);
  const all = blob.stdout.toString('utf8').split('\n');
  if (fromLine == null) return { path: filePath, content: all.join('\n'), totalLines: all.length };
  const start = Math.max(1, fromLine);
  const end = Math.min(all.length, start + (count || 1) - 1);
  return { path: filePath, fromLine: start, lines: all.slice(start - 1, end), totalLines: all.length };
}

// Char-index [start,end] spans of every occurrence of `query` in `text`, smart-
// case (case-insensitive unless the query has an uppercase letter) — the
// highlight ranges `git grep` doesn't hand us, computed the same way
// filterFilenames does for paths, then clipped to MAX_MATCH_LINE.
function occurrenceRanges(text: string, query: string): [number, number][] {
  const caseSensitive = /[A-Z]/.test(query);
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const ranges: [number, number][] = [];
  for (let from = 0; needle; ) {
    const idx = hay.indexOf(needle, from);
    if (idx === -1) break;
    ranges.push([idx, idx + needle.length]);
    from = idx + needle.length;
  }
  return ranges;
}

// Content search at a revision — the `searchWorkingTree` (ripgrep) analog for a
// committed tree, via `git grep` (ripgrep can't search a git object). Same
// literal, smart-case matching and result shape (`{ path, line, text, ranges }`
// capped at maxResults); ranges are computed host-side (occurrenceRanges) since
// git grep doesn't report submatch offsets. Async + abortable like
// searchWorkingTree so a superseded keystroke search is killed.
export function searchAtRevision(repoDir: string, rev: string, query: string, maxResults = 500, { signal }: any = {}) {
  const q = String(query || '');
  if (!searchableQuery(q)) return Promise.resolve({ results: [], truncated: false });
  if (signal?.aborted) return Promise.resolve({ results: [], truncated: false, aborted: true });
  const smartCase = /[A-Z]/.test(q) ? [] : ['-i'];
  return new Promise<any>((resolve) => {
    let child;
    try {
      // -z separates fields with NUL so paths/text are parsed unambiguously; -I
      // skips binary blobs; -F is literal like rg's --fixed-strings.
      child = spawn('git', ['-C', repoDir, 'grep', '--no-color', '-z', '-I', '-n', '-F', ...smartCase, '-e', q, rev], { signal });
    } catch (e) {
      resolve({ results: [], truncated: false, error: String((e instanceof Error && e.message) || e) });
      return;
    }
    const MAX_BYTES = 64 * 1024 * 1024;
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outBytes = 0;
    const prefix = rev + ':';
    child.stdout!.on('data', (d: Buffer) => {
      if (outBytes < MAX_BYTES) outChunks.push(d);
      outBytes += d.length;
    });
    child.stderr!.on('data', (d: Buffer) => errChunks.push(d));
    child.on('error', (err) => {
      if (err.name === 'AbortError') return resolve({ results: [], truncated: false, aborted: true });
      resolve({ results: [], truncated: false, error: String(err.message || err) });
    });
    child.on('close', (code) => {
      if (signal?.aborted) return resolve({ results: [], truncated: false, aborted: true });
      // git grep exit: 0 = matches, 1 = none, >1 = error.
      if (code != null && code > 1) {
        return resolve({ results: [], truncated: false, error: Buffer.concat(errChunks).toString('utf8').trim() || 'search failed' });
      }
      const stdout = Buffer.concat(outChunks).toString('utf8');
      const results: SearchHit[] = [];
      let truncated = false;
      for (const rec of stdout.split('\n')) {
        if (!rec) continue;
        // `<rev>:<path>\0<lineno>\0<text>` — the rev prefix is what we passed.
        const parts = rec.split('\0');
        if (parts.length < 3) continue;
        const path = parts[0].startsWith(prefix) ? parts[0].slice(prefix.length) : parts[0];
        const line = Number(parts[1]) || 0;
        const text = parts.slice(2).join('\0');
        if (results.length >= maxResults) { truncated = true; break; }
        const clipped = clipMatchLine(text, occurrenceRanges(text, q));
        results.push({ path, line, text: clipped.text, ranges: clipped.ranges });
      }
      resolve({ results, truncated });
    });
  });
}

// --- live line migration (review-view.md §5) --------------------------------
// How something anchored at commit A is found again at commit B: by walking the
// hunks of the diff of its file between the two. `migrateLine` answers for one
// line, saying 'TOUCHED' where that line was rewritten and 'GONE' where the file
// went; `migrateFile` answers for the file itself; and `lineMap` answers for
// every line of a file at once, which is what the review's code gestures ask for.

// The file-level counterpart of migrateLine (review-view.md §5): where a
// *line* anchor is invalidated by the anchored line being rewritten, a file
// anchor only cares that the file still exists — so a rename it can simply
// follow. Returns the path at commitB (unchanged, or the rename target), or
// 'GONE' if the file was deleted between A and B.
export function migrateFile(repoDir: string, fileA: string, commitA: string, commitB: string) {
  if (commitA === commitB) return fileA;
  // Deliberately NO pathspec: git applies one *before* rename detection, so
  // limiting the diff to the old path turns every rename into a bare deletion
  // (`D <old>`) and loses the target. --diff-filter=RD keeps the scan small.
  const names = git(repoDir, [...PARSED_DIFF_CONFIG, 'diff', '--name-status', '-M', '--diff-filter=RD', `${commitA}..${commitB}`]);
  for (const l of names.out.split('\n')) {
    const parts = l.split('\t').map(unquoteGitPath);
    if (parts[0] === 'D' && parts[1] === fileA) return 'GONE';
    // R<score>\t<old>\t<new> — the pathspec matches either side, so a rename
    // *into* fileA (parts[2]) must not be mistaken for one away from it.
    if (parts[0]?.startsWith('R') && parts[1] === fileA && parts[2]) return parts[2];
  }
  return fileA;
}

// One run of lines that a change left alone: every line in `[from, to]` at
// commit A is the same line of content at commit B, `delta` further down. `to`
// is null on the last run, which reaches the end of the file. A line in no run
// at all is one the change rewrote, so it has no counterpart at B.
export type LineSegment = { from: number; to: number | null; delta: number };

// The hunk walk behind every line migration: A..B's `-U0` hunks for one file,
// read as the runs of lines between them. Both callers below are this walk plus
// a policy: one line for a comment anchor, or the whole file for the review's
// code gestures.
function lineSegments(hunks: DiffHunk[]): LineSegment[] {
  const segments: LineSegment[] = [];
  let cursor = 1; // first old line not yet accounted for
  let delta = 0;
  for (const h of hunks) {
    // A hunk with oldCount=0 is a pure insertion, and git's `-<n>,0` header
    // names the old line *before* the insertion point: that line itself does
    // not move, only the lines after it do. A hunk that does cover old lines
    // rewrote every one of them, so the run ends the line before it starts and
    // resumes past its end.
    const lastKept = h.oldCount === 0 ? h.oldStart : h.oldStart - 1;
    if (lastKept >= cursor) segments.push({ from: cursor, to: lastKept, delta });
    cursor = h.oldCount === 0 ? h.oldStart + 1 : h.oldStart + h.oldCount;
    delta += h.newCount - h.oldCount;
  }
  segments.push({ from: cursor, to: null, delta });
  return segments;
}

// The run `line` falls in, or undefined where the change rewrote it. Exported
// because the renderer mirrors this lookup over the segments it is handed
// (app/src/renderer/src/tree-lines.ts) rather than asking per line.
export function segmentAt(segments: LineSegment[], line: number): LineSegment | undefined {
  return segments.find((s) => line >= s.from && (s.to == null || line <= s.to));
}

export function migrateLine(
  repoDir: string, fileA: string, commitA: string, commitB: string, line: number,
): number | 'GONE' | 'TOUCHED' {
  if (commitA === commitB) return line;
  // follow renames A..B
  const names = git(repoDir, [...PARSED_DIFF_CONFIG, 'diff', '--name-status', '-M', `${commitA}..${commitB}`, '--', fileA]);
  // if the file was deleted between A and B, it's gone
  const del = names.out.split('\n').find((l) => l.startsWith('D\t') && unquoteGitPath(l.slice(2)) === fileA);
  if (del) return 'GONE';

  const r = git(repoDir, [...PARSED_DIFF_CONFIG, 'diff', ...PARSED_DIFF_FLAGS, '-U0', `${commitA}..${commitB}`, '--', fileA]);
  if (r.code !== 0) return 'GONE';
  const parsed = parseDiff(r.out);
  const f = parsed.files[0];
  if (!f) return line; // no changes to this file → same line
  const seg = segmentAt(lineSegments(f.hunks), line);
  return seg ? line + seg.delta : 'TOUCHED'; // in no run → the line itself changed
}

// Where a whole file's lines at `commitA` sit at `commitB`: the path the file
// has at B, and one entry per run of lines that survived the way between them.
// `path: null` says the file is not at B at all, so none of its lines are.
export type LineMap = { path: string | null; segments: LineSegment[] };

const WHOLE_FILE: LineSegment[] = [{ from: 1, to: null, delta: 0 }];

export function identityLineMap(file: string): LineMap {
  return { path: file, segments: WHOLE_FILE };
}

// migrateLine over a whole file at once, for the review's *code* gestures
// rather than for a comment anchor: a peek, a hover highlight or a deep dive
// resolves against the tree at the review's head, while a commit-by-commit
// diff numbers its lines as that commit did. Answering every line in one walk
// is what keeps a hover from costing a `git diff` per identifier.
//
// It differs from migrateLine in following a rename, because the path is half
// of the answer here: the tree knows the file by whatever name it has at B, and
// asking a language server about the old one gets nothing.
export function lineMap(repoDir: string, fileA: string, commitA: string, commitB: string): LineMap {
  if (commitA === commitB) return identityLineMap(fileA);
  const path = migrateFile(repoDir, fileA, commitA, commitB);
  if (path === 'GONE') return { path: null, segments: [] };
  // Blob against blob rather than a pathspec'd commit range: a pathspec is
  // applied before rename detection (see migrateFile), and naming the two blobs
  // sidesteps that question entirely, since `path` has already answered it.
  const r = git(repoDir, [
    ...PARSED_DIFF_CONFIG, 'diff', ...PARSED_DIFF_FLAGS, '-U0', `${commitA}:${fileA}`, `${commitB}:${path}`,
  ]);
  if (r.code !== 0) return { path: null, segments: [] };
  const f = parseDiff(r.out).files[0];
  return { path, segments: f ? lineSegments(f.hunks) : WHOLE_FILE };
}
