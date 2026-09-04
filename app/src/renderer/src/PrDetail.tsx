import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Project, PullRequest } from './env';
import ReviewView, { type ReviewMeta, type ReviewTab } from './ReviewView';
import ErrorBoundary from './ErrorBoundary';
import { LiveRevisionButton } from './LiveRevision';
import { PR_STATE_COLORS } from './lifecycle';
import { useStickyHead } from './sticky-head';
import { HeaderChip } from './HeaderChip';

// Where each tab of each pull request was left this session, keyed by project,
// number and tab: the PR view's counterpart of RequestDetail's scroll memory,
// minus the row to store it on.
const prScrollMemory = new Map<string, number>();

// The PR view: a cut-down request view for
// somebody else's pull request. **Commits and Files changed only** — no
// Conversation and no Checks, which are simply absent from the tab strip rather
// than present-and-disabled, because there is nothing behind them to backfill (a
// PR's discussion lives on GitHub, and running a PR author's `checks.yaml` would
// be executing a stranger's shell on the reviewer's machine).
//
// Files changed *is* the request view's, minus commenting and minus leaving a
// review: `ReviewView` already renders exactly that for an integrated request, and
// forces it here because a PR source has no task (see its `readOnly`). What the
// human gets over GitHub's own view is everything the diff already carries —
// click an identifier to peek its definition, select a span to search the tree,
// open a whole file, add a selection to a Greenhouse request.

const PR_TABS: { id: ReviewTab; label: string }[] = [
  { id: 'commits', label: 'Commits' },
  { id: 'files', label: 'Files changed' },
];

function DiffStat({ additions, deletions }: { additions: number; deletions: number }): React.ReactElement {
  return (
    <span className="req-tabs-diffstat">
      <span className="add">+{additions}</span>
      <span className="del">−{deletions}</span>
    </span>
  );
}

export default function PrDetail({
  project,
  number,
  standalone = false,
}: {
  project: Project;
  number: number;
  // In the popout window (PrWindow.tsx) there is no sidebar naming the project,
  // so the title carries the project badge instead — the same thing RequestDetail
  // does when it stands alone.
  standalone?: boolean;
}): React.ReactElement {
  const [tab, setTab] = useState<ReviewTab>('files');
  const [commitView, setCommitView] = useState('ALL');
  const [meta, setMeta] = useState<ReviewMeta | null>(null);
  // Memoized so ReviewView's fetch effects — and the sheet sources it hands down —
  // don't re-trigger on an unrelated re-render of this header.
  const source = useMemo(() => ({ kind: 'pr' as const, projectId: project.id, number }), [project.id, number]);
  // The PR's own metadata (there is no task row to carry a title/author/state)
  // rides in on the review ReviewView already fetched, rather than a getReview of
  // our own — that one costs a `git diff` plus a `git log`, and this header wants
  // none of it.
  const pr: PullRequest | null = meta?.pr ?? null;
  // The request view's header, for the same reason as the frame classes below:
  // this page's diff is the review's, shown in a scroller of its own per tab
  // (tab-body.tsx) under the same shrinking header. A PR has no row of its own
  // to store an offset on, so each tab's offset is kept for the session only:
  // what a request keeps across restarts, a PR keeps until the app closes.
  //
  // The diff arrives after the tab has mounted, so a remembered offset the box
  // has no room for yet lands clamped: it is re-applied as the content grows,
  // until it sticks or the human scrolls. What tells the two apart is the echo,
  // as in the request view: a 'scroll' event reporting exactly where the last
  // re-apply landed is that re-apply's own.
  const scrollKey = `${project.id}:${number}:${tab}`;
  const chasing = useRef<number | null>(null); // the remembered offset still to reach
  const echo = useRef<number | null>(null);
  const reach = useCallback((scroller: HTMLElement): void => {
    const target = chasing.current;
    if (target == null) return;
    scroller.scrollTop = target;
    echo.current = scroller.scrollTop; // post-clamp: what the 'scroll' event will report
    if (scroller.scrollTop === target) chasing.current = null;
  }, []);
  const restoreScroll = useCallback(
    (scroller: HTMLElement) => {
      chasing.current = prScrollMemory.get(scrollKey) ?? null;
      reach(scroller);
    },
    [scrollKey, reach],
  );
  const { paneRef, stickyRef } = useStickyHead(scrollKey, restoreScroll);
  useLayoutEffect(() => {
    const scroller = paneRef.current?.querySelector<HTMLElement>('.tab-body') ?? null;
    const content = scroller?.querySelector<HTMLElement>(':scope > .tab-content') ?? null;
    if (!scroller || !content) return;
    const onScroll = (): void => {
      const ours = scroller.scrollTop === echo.current;
      echo.current = null;
      if (ours) return;
      chasing.current = null;
      prScrollMemory.set(scrollKey, scroller.scrollTop);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(() => reach(scroller));
    ro.observe(content);
    return () => {
      ro.disconnect();
      scroller.removeEventListener('scroll', onScroll);
    };
  }, [scrollKey, reach, paneRef]);

  const openCommit = (sha: string): void => {
    setCommitView(sha);
    setTab('files');
  };
  // Clicking a tab, as opposed to clicking a commit: Files changed means the
  // whole diff, so it resets the scope a commit opened from the Commits tab set
  // (same rule as the request view's).
  const showTab = (id: ReviewTab): void => {
    if (id === 'files') setCommitView('ALL');
    setTab(id);
  };

  return (
    // The request view's own frame classes, deliberately: the point of this page is
    // that it *is* the review the human already knows, minus what a PR can't carry.
    <div className="detail-pane" ref={paneRef}>
      <div className="detail-sticky" ref={stickyRef}>
        <div className="detail-head">
          <div className="title-with-badge">
            {standalone && <span className="project-badge">{project.name}</span>}
            {/* The tooltip names the whole title: the compact header cuts it to one line. */}
            <h2 className="detail-title" title={pr?.title}>
              {pr?.title ?? `Pull request #${number}`}
            </h2>
          </div>

          {/* Inside .detail-head, like the request view's: that's the box the
              header's scroll-driven FLIP measures against and positions this row
              in as it rides up beside the shrinking title (sticky-head.ts). */}
          <div className="detail-subhead">
            {/* The same two halves as the request header's row: the state and
                the properties, which the compact header replaces with a chip,
                then the actions, which never wrap (styles.css .subhead-props). */}
            <div className="subhead-props">
              <span className="pr-number">#{number}</span>
              {pr && (
                <span className="pr-state" style={{ borderColor: PR_STATE_COLORS[pr.state] }}>
                  <span className="dot" style={{ background: PR_STATE_COLORS[pr.state] }} />
                  {pr.state.toLowerCase()}
                </span>
              )}
              {pr?.author && <span className="base">by {pr.author}</span>}
              {pr?.baseRefName && pr?.headRefName && (
                <span className="base" title="base ← head">
                  {pr.baseRefName} ← {pr.headRefName}
                  {pr.isCrossRepository ? ' (fork)' : ''}
                </span>
              )}
              <span className="base">read-only</span>
              {pr?.url && (
                <button className="pr-open-github" onClick={() => window.api.openExternal(pr.url!)}>
                  Open on GitHub ↗
                </button>
              )}
              {pr?.baseRefName && pr?.headRefName && (
                <HeaderChip
                  summary={`${pr.baseRefName} ← ${pr.headRefName}${pr.isCrossRepository ? ' (fork)' : ''}`}
                  rows={[
                    ...(pr.author ? [{ label: 'author', value: pr.author }] : []),
                    { label: 'base', value: pr.baseRefName },
                    { label: 'head', value: `${pr.headRefName}${pr.isCrossRepository ? ' (fork)' : ''}` },
                  ]}
                />
              )}
            </div>
            {/* Offered here too (decision 6): a Live Revision of a pull request
                builds its HEAD, which rests on trusting whoever opened it rather
                than on containment — the review's own base-tip rule for reading a
                PR's `.greenhouse/` config is untouched. Read-only still holds:
                this writes nothing back to GitHub. */}
            <span className="header-actions">
              <LiveRevisionButton source={source} label={`#${number}`} />
            </span>
          </div>
        </div>

        <nav className="req-tabs">
          {PR_TABS.map(({ id, label }) => {
            const count = id === 'commits' ? (meta?.commits ?? null) : (meta?.files ?? null);
            return (
              <button
                key={id}
                className={`req-tab ${tab === id ? 'active' : ''}`}
                onClick={() => showTab(id)}
              >
                {label}
                {count != null && count !== 0 && <span className="tab-count">{count}</span>}
              </button>
            );
          })}
          {meta && (meta.additions > 0 || meta.deletions > 0) && (
            <DiffStat additions={meta.additions} deletions={meta.deletions} />
          )}
        </nav>
      </div>
      <div className="detail-body">
        {/* Its own boundary, like the request view's: a diff that can't render
            should leave the header and the list reachable. Reset on the head it was
            rendering, so a force-push gets it back. */}
        <ErrorBoundary label="pull request" resetKey={`${number}:${pr?.headRefOid ?? ''}`}>
          <ReviewView
            source={source}
            tab={tab}
            view={commitView}
            setView={setCommitView}
            onOpenCommit={openCommit}
            onOpenCommitList={() => showTab('commits')}
            onMeta={setMeta}
          />
        </ErrorBoundary>
      </div>
    </div>
  );
}
