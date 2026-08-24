import { spawn } from 'node:child_process';

import { git } from './git.ts';

// Reading a project's GitHub pull requests, so the review surface we already have — threaded-free diff, LSP peek,
// string search, file sheets — can be pointed at somebody else's PR.
//
// **Read-only, and that is the absence of code rather than a policy.** The only
// things here are `gh pr list` and a `git fetch`; there is no write path to guard.
//
// The integration is the **`gh` CLI**, not octokit and not a GitHub App: it is
// read-only, `gh` owns the credential so *we store no secret*, it handles hosts /
// SSO / enterprise for us, and the precedent is already in the tree — ripgrep is
// the other host binary we shell out to and don't bundle, reporting its own
// absence rather than failing obscurely. This deliberately reopens (rather than
// sits beside) github-integration-spike.md's decision #3; two GitHub clients with
// two auth stories is the thing to avoid.

const GH_TIMEOUT_MS = 30_000;

// The fields the list needs, and no more. Deliberately absent: `commits`,
// `comments`, `reviews`, `files`, `statusCheckRollup` — each expands to a nested
// `(first: 100)` GraphQL connection, so asking for `commits` across 100 PRs is
// 10,000 commit nodes in one response. The commit list comes from git instead
// (§3a), which also has no 100-node cap to lose commits to, and the rest we are
// not backfilling at all.
const PR_FIELDS = [
  'number',
  'title',
  'state',
  'isDraft',
  'createdAt',
  'updatedAt',
  'url',
  'author',
  'headRefName',
  'headRefOid',
  'baseRefName',
  'baseRefOid',
  'isCrossRepository',
  'additions',
  'deletions',
  'changedFiles',
].join(',');

// Parse a git remote URL into `{host, owner, repo}`, accepting the forms in the
// wild (scp-style ssh, https, ssh://, with or without `.git`). Returns null for
// anything that isn't a recognizable host/owner/repo — which is how a project
// gets no GitHub PRs tab at all.
// A GitHub remote taken apart: the host (github.com, or an Enterprise one), the
// owner and repository, and the `host/owner/repo` slug `gh -R` takes.
export type GitHubRepo = { host: string; owner: string; repo: string; slug: string };

export function parseGitHubRemote(url: string): GitHubRepo | null {
  const raw = String(url || '').trim();
  if (!raw) return null;
  // scp-style: git@github.com:owner/repo(.git)
  let m = /^[A-Za-z0-9._-]+@([^:/]+):(.+)$/.exec(raw);
  let host;
  let path;
  if (m) {
    host = m[1];
    path = m[2];
  } else {
    // Any URL scheme git accepts: https://, ssh://, git://
    m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/(?:[^@/]*@)?([^:/]+)(?::\d+)?\/(.+)$/.exec(raw);
    if (!m) return null;
    host = m[1];
    path = m[2];
  }
  const parts = path.replace(/\.git$/, '').replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  if (parts.length < 2) return null;
  // GHE repos are still owner/repo; anything deeper isn't GitHub's shape.
  const repo = parts.pop();
  const owner = parts.pop();
  if (!owner || !repo) return null;
  return { host, owner, repo, slug: `${host}/${owner}/${repo}` };
}

// Which GitHub repo, if any, a project's repo points at — read from
// `remote.origin.url`, the key the sandbox entrypoint already treats as "the host
// repo's real upstream". A pure local read: no subprocess beyond one `git config`,
// no network, so the tab strip can decide from it synchronously.
//
// Deliberately NOT letting `gh` resolve the repo from its cwd: `gh`'s own
// resolution depends on remote ordering, on `gh repo set-default` state and on the
// cwd being a non-bare worktree, and a project's host_gitdir may be a bare repo or
// a `.git` dir. Parsing it ourselves and always passing `-R <host>/<owner>/<repo>`
// makes the behaviour deterministic.
export function githubRepoFor(repoDir: string) {
  const r = git(repoDir, ['config', '--get', 'remote.origin.url']);
  return r.code === 0 ? parseGitHubRemote(r.out) : null;
}

// Run `gh` and hand back its stdout, or an `error` describing why not — never a
// throw, because every caller's job is to *render* the failure. A missing binary
// and a missing login are the two the human can act on, so they read as
// instructions; anything else surfaces `gh`'s own stderr verbatim, since it is a
// good error reporter and paraphrasing it loses the actionable half.
// What one `gh` invocation answers with: its stdout, or the reason there is none.
type GhResult = { out?: string; error?: string; code?: number };

function runGh(args: readonly string[]): Promise<GhResult> {
  return new Promise<GhResult>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('gh', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ error: String((e instanceof Error && e.message) || e) });
      return;
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), GH_TIMEOUT_MS);
    child.stdout!.on('data', (d: Buffer) => out.push(d));
    child.stderr!.on('data', (d: Buffer) => err.push(d));
    child.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({
        error:
          e.code === 'ENOENT'
            ? 'GitHub CLI not found. Install `gh` and run `gh auth login`.'
            : String(e.message || e),
      });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const stderr = Buffer.concat(err).toString('utf8').trim();
      if (code !== 0) {
        resolve({ error: stderr || `gh ${args[0]} exited ${code}`, code: code ?? undefined });
        return;
      }
      resolve({ out: Buffer.concat(out).toString('utf8') });
    });
  });
}

// Is `gh` authenticated for this host? `gh auth status --hostname <host>` exits
// non-zero and writes its reason to stderr when it isn't, so this is one probe
// whose own message is the one worth showing.
export async function ghAuthStatus(host: string) {
  const r = await runGh(['auth', 'status', '--hostname', host]);
  return r.error ? { ok: false, error: r.error } : { ok: true };
}

// One PR as the list renders it. Parsed defensively: `gh`'s field names are a CLI
// contract rather than a typed API, so unknown fields are ignored and missing ones
// tolerated (the user's `gh` is whatever their package manager gave them).
// One pull request as the list renders it: `gh`'s own field names, narrowed to
// the ones this reads and to the types it forces them into.
export type PullRequest = {
  number: number;
  title: string;
  state: string;
  isDraft: boolean;
  createdAt: number;
  updatedAt: number;
  url: string | null;
  author: string | null;
  headRefName: string | null;
  headRefOid: string | null;
  baseRefName: string | null;
  baseRefOid: string | null;
  isCrossRepository: boolean;
  additions: number;
  deletions: number;
  changedFiles: number;
};

function normalizePr(raw: Record<string, any>): PullRequest | null {
  const number = Number(raw?.number);
  if (!Number.isFinite(number)) return null;
  // `state` is OPEN | CLOSED | MERGED and `isDraft` is a *separate* boolean, so a
  // draft is `state: OPEN, isDraft: true`. The requested section order — Draft >
  // Open > Merged > Closed — falls straight out of the pair.
  const state = String(raw.state || '').toUpperCase();
  return {
    number,
    title: String(raw.title ?? `#${number}`),
    state: raw.isDraft && state === 'OPEN' ? 'DRAFT' : state || 'OPEN',
    isDraft: !!raw.isDraft,
    // What the human asked the row's timestamp to be: when the PR was opened.
    createdAt: Date.parse(raw.createdAt || '') || 0,
    updatedAt: Date.parse(raw.updatedAt || '') || 0,
    url: typeof raw.url === 'string' ? raw.url : null,
    author: raw.author?.login ? String(raw.author.login) : null,
    headRefName: raw.headRefName ? String(raw.headRefName) : null,
    headRefOid: raw.headRefOid ? String(raw.headRefOid) : null,
    baseRefName: raw.baseRefName ? String(raw.baseRefName) : null,
    baseRefOid: raw.baseRefOid ? String(raw.baseRefOid) : null,
    // A fork PR. Doesn't force us to add the fork as a remote or handle a second
    // credential — GitHub serves every PR's head under the *base* repo's
    // `refs/pull/*` (see fetchPrObjects) — but it's worth carrying.
    isCrossRepository: !!raw.isCrossRepository,
    additions: Number(raw.additions) || 0,
    deletions: Number(raw.deletions) || 0,
    changedFiles: Number(raw.changedFiles) || 0,
  };
}

// How many open PRs a page carries at minimum, regardless of how small the
// recency page is. Open work is what a reviewer comes here for, and GitHub's own
// list defaults to `is:open`, so this is the floor a "first 50" can't cut into.
const OPEN_FLOOR = 100;

// One `gh pr list` call, parsed into rows. Returns `{ prs, error }` — never throws.
async function ghPrList({ repo, state, limit }: { repo: GitHubRepo; state: string; limit: number }) {
  const r = await runGh([
    'pr', 'list',
    '-R', repo.slug,
    '--state', state,
    '--limit', String(limit),
    '--json', PR_FIELDS,
  ]);
  if (r.error) return { prs: [], error: r.error };
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.out || '[]');
  } catch (e) {
    return { prs: [], error: `could not parse gh output: ${(e as Error).message}` };
  }
  if (!Array.isArray(parsed)) return { prs: [], error: 'gh returned an unexpected shape' };
  return { prs: parsed.map(normalizePr).filter((pr): pr is PullRequest => pr !== null) };
}

// A page of a repo's pull requests, newest-opened first, **with every open and
// draft one in it**. `limit` is a hard cap (`gh pr list` exposes no cursor, only
// `--limit`, and paginates internally up to it), which is why "load more" re-runs
// with a larger limit rather than advancing a cursor: wasteful but correct and
// trivially simple at these sizes.
//
// The recency page alone answers by created-date across every state, so a repo
// that merges a lot buries its own open PRs below the cap — the human's own
// months-old draft falls off a page of 50 that a week of merges fills. GitHub
// shows open work first and everything else behind a filter, so the list is two
// calls: **every open PR** (drafts included; GitHub reports a draft as
// `state: OPEN`) plus the newest-`limit` across all states, unioned by number.
// `hasMore` is about the recency half — the only one a bigger limit adds to.
// Returns `{ prs, hasMore, error }` — never throws.
export async function listPullRequests({ repo, limit = 50 }: { repo: GitHubRepo; limit?: number }) {
  const capped = Math.max(1, Math.min(500, Number(limit) || 50));
  const [recent, open] = await Promise.all([
    ghPrList({ repo, state: 'all', limit: capped }),
    ghPrList({ repo, state: 'open', limit: Math.min(500, Math.max(capped, OPEN_FLOOR)) }),
  ]);
  const error = recent.error || open.error;
  if (error) return { prs: [], hasMore: false, error };
  const byNumber = new Map();
  for (const pr of [...open.prs, ...recent.prs]) byNumber.set(pr.number, pr);
  const prs = [...byNumber.values()];
  // Sorted by the timestamp the row actually *shows*: a list ordered by an
  // invisible key reads as unsorted (the request list sorts on its own displayed
  // `updated_at` for the same reason).
  prs.sort((a, b) => b.createdAt - a.createdAt);
  return { prs, hasMore: recent.prs.length >= capped };
}

// Bring a PR's objects into the human's own repo, under a ref that is not a
// branch. Three things about this:
//
//  1. `refs/pull/<n>/head` is served by the *base* repo even for a fork PR, which
//     is why `isCrossRepository` needs no special handling here. (`refs/pull/<n>/merge`
//     also exists and is NOT what we want: that's GitHub's test-merge commit.)
//  2. `refs/greenhouse/pr/<n>`, not a branch: refs outside `refs/heads` don't show
//     up in `git branch` or in listBranches, and can't be checked out by accident.
//     They do keep the objects from being garbage-collected, which is the point.
//  3. It writes to the human's repo — refs and objects only, never the working
//     tree or HEAD, which is the same thing `adopt()` does and strictly less than
//     `mergeToBase()`. Sharing the objects with the base branch is what makes a PR
//     cost almost nothing; a separate per-project mirror would re-download the
//     base branch for every project. Pruning these refs is deliberately deferred —
//     `git for-each-ref refs/greenhouse` is the manual answer until there's a button.
//
// The base ref is fetched in the same call so `base...head` resolves locally.
// Returns `{ ok }` or `{ error }`.
export function fetchPrObjects(
  repoDir: string,
  { number, baseRefName }: { number: number; baseRefName: string | null },
) {
  const refspecs = [`+refs/pull/${number}/head:refs/greenhouse/pr/${number}`];
  if (baseRefName) refspecs.push(`+refs/heads/${baseRefName}:refs/remotes/origin/${baseRefName}`);
  const r = git(repoDir, ['fetch', '--no-tags', 'origin', ...refspecs]);
  return r.code === 0 ? { ok: true } : { error: r.err || r.out || 'git fetch failed' };
}

// The local ref a fetched PR head lives at.
export function prHeadRef(number: number) {
  return `refs/greenhouse/pr/${number}`;
}
