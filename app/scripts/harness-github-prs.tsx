// The GitHub PRs page harness: the REAL PrList and PrDetail
// (src/renderer/src/PrList.tsx, PrDetail.tsx) inside the real workspace shell — nav
// tab strip, sidebar, detail pane — mounted against a stubbed `window.api`, so the
// page can be captured without `gh`, a GitHub token or a repo full of PRs.
//
// Everything downstream of the stub is production code, including the review view
// the Files-changed tab is: the diff below is a real unified diff parsed into the
// same shape the orchestrator's `structuredDiff` hands over, so the peek gestures,
// the file rail, the viewed checkboxes and the expand arrows are all the real ones.
// The stub answers `listProjectPrs` from a fixture list and `getReview` for the PR
// source, and *persists* viewed marks the way the orchestrator does, so a capture
// after a click doesn't look like it lost them. `?diff=tall` gives the open PR a
// diff long enough to scroll (see TALL_FILES).
import React, { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import PrList from '../src/renderer/src/PrList';
import PrDetail from '../src/renderer/src/PrDetail';
import PrWindow from '../src/renderer/src/PrWindow';
import { makeCommit, makeConfig, makeProject } from '../src/renderer/src/test-fixtures';
import { PullRequestIcon, InboxIcon, CodeIcon } from '../src/renderer/src/icons';
import { NewRequestButton } from '../src/renderer/src/NewRequestButton';
import { installStubApi, type StubApi } from './lib/stub-api';
import type { DiffFile, PullRequest, Review } from '../src/renderer/src/env';

const PROJECT = makeProject({
  id: 'p1',
  name: 'widgets',
  github: { host: 'github.com', owner: 'acme', repo: 'widgets', slug: 'github.com/acme/widgets' },
});

const DAY = 86_400_000;
const NOW = Date.parse('2026-08-05T09:00:00Z');

function pr(over: Partial<PullRequest>): PullRequest {
  return {
    number: 0,
    title: '',
    state: 'OPEN',
    isDraft: false,
    createdAt: NOW,
    updatedAt: NOW,
    url: 'https://github.com/acme/widgets/pull/0',
    author: 'someone',
    headRefName: 'topic',
    headRefOid: 'aaaa1111',
    baseRefName: 'main',
    baseRefOid: 'bbbb2222',
    isCrossRepository: false,
    additions: 12,
    deletions: 4,
    changedFiles: 2,
    ...over,
  };
}

// A plausible repo's worth: one of each state, so every section header shows.
const PRS: PullRequest[] = [
  pr({ number: 412, title: 'Extract the rate limiter into its own module', state: 'DRAFT', author: 'nadia', createdAt: NOW - 2 * 3600_000, headRefName: 'nadia/rate-limiter' }),
  pr({ number: 411, title: 'Fix the retry backoff off-by-one', author: 'jonas', createdAt: NOW - 5 * 3600_000, headRefName: 'fix/backoff', additions: 6, deletions: 3, changedFiles: 1 }),
  pr({ number: 409, title: 'Add a health endpoint to the worker', author: 'priya', createdAt: NOW - 1 * DAY, headRefName: 'priya/health', isCrossRepository: true }),
  pr({ number: 405, title: 'Bump the Postgres driver to 3.4', author: 'dependabot', createdAt: NOW - 3 * DAY, headRefName: 'dependabot/pg-3.4' }),
  pr({ number: 398, title: 'Cache the tenant lookup per request', state: 'MERGED', author: 'jonas', createdAt: NOW - 9 * DAY, headRefName: 'jonas/tenant-cache' }),
  pr({ number: 391, title: 'Move the CLI under cmd/', state: 'MERGED', author: 'nadia', createdAt: NOW - 14 * DAY, headRefName: 'nadia/cmd-layout' }),
  pr({ number: 377, title: 'Spike: replace the scheduler with a work queue', state: 'CLOSED', author: 'priya', createdAt: NOW - 40 * DAY, headRefName: 'priya/work-queue' }),
];

// The diff the Files-changed tab shows for #411, in the orchestrator's own shape.
const FILES: DiffFile[] = [
  {
    path: 'src/retry.ts',
    oldPath: 'src/retry.ts',
    status: 'modified',
    hunks: [
      {
        oldStart: 14,
        oldCount: 11,
        newStart: 14,
        newCount: 14,
        header: 'function backoffFor',
        lines: [
          { type: 'context', oldNo: 14, newNo: 14, text: '// Exponential backoff with full jitter, capped at MAX_DELAY_MS.' },
          { type: 'context', oldNo: 15, newNo: 15, text: 'export function backoffFor(attempt: number): number {' },
          { type: 'del', oldNo: 16, newNo: null, text: '  const exp = 2 ** attempt;' },
          { type: 'add', oldNo: null, newNo: 16, text: '  // `attempt` is 1-based at every call site, so the first retry must wait' },
          { type: 'add', oldNo: null, newNo: 17, text: '  // BASE_DELAY_MS and not twice it.' },
          { type: 'add', oldNo: null, newNo: 18, text: '  const exp = 2 ** (attempt - 1);' },
          { type: 'context', oldNo: 17, newNo: 19, text: '  const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * exp);' },
          { type: 'context', oldNo: 18, newNo: 20, text: '  return Math.random() * delay;' },
          { type: 'context', oldNo: 19, newNo: 21, text: '}' },
          { type: 'context', oldNo: 20, newNo: 22, text: '' },
          { type: 'context', oldNo: 21, newNo: 23, text: 'export function shouldRetry(status: number): boolean {' },
          { type: 'context', oldNo: 22, newNo: 24, text: '  return status === 429 || status >= 500;' },
          { type: 'context', oldNo: 23, newNo: 25, text: '}' },
        ],
      },
    ],
  },
];

const COMMITS = [
  makeCommit({ sha: 'c0ffee1111', shortSha: 'c0ffee1', subject: 'Fix the retry backoff off-by-one', author: 'jonas', date: '2026-08-05' }),
  makeCommit({ sha: 'c0ffee2222', shortSha: 'c0ffee2', subject: 'Say why attempt is 1-based', author: 'jonas', date: '2026-08-05' }),
];

// `?diff=tall` swaps that one short hunk for a diff worth scrolling — three
// files, the first with three hunks each about a viewport tall. It's what
// scripts/screenshot-pr-sticky.sh drives: the page's sticky layers (the PR
// header, the review bar, a file header, a pinned hunk row) only stack visibly
// once there is enough diff under them to scroll past.
function tallHunk(start: number, count: number, header: string) {
  const lines = Array.from({ length: count }, (_, i) => {
    const no = start + i;
    if (i === 3) return { type: 'del' as const, oldNo: no, newNo: null, text: '  const exp = 2 ** attempt;' };
    if (i === 4) return { type: 'add' as const, oldNo: null, newNo: no, text: '  const exp = 2 ** (attempt - 1);' };
    return { type: 'context' as const, oldNo: no, newNo: no, text: `  step(${no}); // ${header.trim()} body` };
  });
  return { oldStart: start, oldCount: count, newStart: start, newCount: count, header, lines };
}

const TALL_FILES: DiffFile[] = [
  {
    path: 'src/retry.ts',
    oldPath: 'src/retry.ts',
    status: 'modified',
    hunks: [
      tallHunk(20, 40, 'function backoffFor'),
      tallHunk(90, 40, 'function shouldRetry'),
      tallHunk(160, 40, 'function nextAttempt'),
    ],
  },
  { ...FILES[0], path: 'src/queue.ts', oldPath: 'src/queue.ts' },
  { ...FILES[0], path: 'test/retry.test.ts', oldPath: 'test/retry.test.ts' },
];

const filesFor = (): DiffFile[] =>
  new URLSearchParams(location.search).get('diff') === 'tall' ? TALL_FILES : FILES;

function reviewFor(number: number, viewed: Record<string, string>): Review {
  return {
    task: null,
    pr: PRS.find((p) => p.number === number) ?? PRS[1],
    diff: { files: filesFor() },
    diffError: null,
    threads: [],
    commits: COMMITS,
    mergeability: 'UNKNOWN',
    headCommit: 'aaaa1111',
    adopted: true,
    adoptedBranch: null,
    // A copy, not the live map: a real reply is freshly parsed JSON, so a later
    // mark can't reach back into a review already on screen. Handing the mutable
    // map over made the page look like it re-read its marks when it hadn't.
    viewedFiles: { ...viewed },
    viewedHunks: {},
    checks: [],
    checksConfigured: false,
    baseRemote: null,
  };
}

const viewed: Record<string, string> = {};

const stub: StubApi = {
  getConfig: async () => makeConfig(),
  listProjects: async () => [PROJECT],
  getProject: async () => PROJECT,
  // `?prs=<url>` swaps the fixture list for a JSON one fetched at runtime — how
  // scripts/screenshot-pr-order.sh feeds this page a real `listPullRequests`
  // answer (stub `gh`, real orchestrator code) instead of the list above.
  listProjectPrs: async (_projectId, opts) => {
    const url = new URLSearchParams(location.search).get('prs');
    if (url) {
      const listed = (await (await fetch(url)).json()) as PullRequest[];
      return { prs: listed, limit: opts?.limit ?? 50, enabled: true, error: null };
    }
    return {
      prs: PRS.slice(0, opts?.limit ?? 50),
      limit: opts?.limit ?? 50,
      enabled: true,
      error: null,
    };
  },
  savePrListScroll: async () => undefined,
  saveLastSelectedPr: async () => undefined,
  getReview: async (source) => reviewFor(source.kind === 'pr' ? source.number : 411, viewed),
  getDiff: async (_source, ref) => ({ ref, files: filesFor() }),
  getDiffContext: async () => ({ lines: [] }),
  setFileViewed: async (_source, file, hash) => {
    if (hash) viewed[file] = hash;
    else delete viewed[file];
  },
  setHunkViewed: async () => undefined,
  openExternal: async () => true,
  // Ctrl/⌘-click or middle-click on a row asks the main process for a popout
  // window; here it's recorded so a capture can assert the row really asked.
  openPrWindow: (projectId, number) => {
    (window as unknown as { popouts: string[] }).popouts ??= [];
    (window as unknown as { popouts: string[] }).popouts.push(`${projectId}:${number}`);
  },
  onEvent: () => () => {},
};
installStubApi(stub);

// The workspace shell the page lives in, so a capture shows the tab strip that
// puts "GitHub PRs" between Requests and Codebase.
const PAGES = [
  { key: 'requests', label: 'Requests', Icon: InboxIcon },
  { key: 'prs', label: 'GitHub PRs', Icon: PullRequestIcon },
  { key: 'codebase', label: 'Codebase', Icon: CodeIcon },
];

function Harness(): React.ReactElement {
  const params = new URLSearchParams(location.search);
  // `?window=1` mounts the popout route instead of the page — the real PrWindow,
  // which is what ctrl/middle-clicking a row opens.
  if (params.get('window')) return <PrWindow projectId={PROJECT.id} number={Number(params.get('pr') ?? 411)} />;
  const [selected, setSelected] = useState<number | null>(
    params.get('pr') === 'none' ? null : Number(params.get('pr') ?? 411),
  );
  const project = useMemo(() => PROJECT, []);
  // The real New request button, which sizes its own label off this row (see
  // NewRequestButton.tsx). A hand-written stand-in would go stale the moment
  // that changed.
  const noop = (): void => {};
  const [headRow, setHeadRow] = useState<HTMLDivElement | null>(null);
  const [headTitle, setHeadTitle] = useState<HTMLSpanElement | null>(null);
  return (
    <div className="layout">
      <div className="workspace">
        <aside className="sidebar" style={{ width: 320, flexBasis: 320 }}>
          <div className="side-head" ref={setHeadRow}>
            <span className="side-head-title" ref={setHeadTitle}>
              <span className="brand">{project.name}</span>
            </span>
            <NewRequestButton row={headRow} title={headTitle} disabled={false} onNew={noop} onNewWindow={noop} />
          </div>
          <div className="project-tabs">
            {PAGES.map((p) => (
              <button key={p.key} className={`project-tab ${p.key === 'prs' ? 'active' : ''}`} title={p.label}>
                <p.Icon />
                <span className="project-tab-label">{p.label}</span>
              </button>
            ))}
          </div>
          <PrList project={project} selected={selected} onSelect={setSelected} />
        </aside>
        <div className="resizer" />
        <main className="detail">
          {selected == null ? (
            <div className="placeholder">Select a pull request.</div>
          ) : (
            <PrDetail key={selected} project={project} number={selected} />
          )}
        </main>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
