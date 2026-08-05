import React from 'react';
import type { Review, CheckRun, CheckStatus, Task } from './env';

// The review's "Checks" tab (GitHub-checks style): the host-computed
// Mergeability + Agent status, followed by the repo's CI checks
// (design/orchestrator.md §12 — commands from `.greenhouse/checks.yaml` run in
// the task container after each submission). Presentational: all state + the
// refresh/rebase/run/open-check actions are passed in, so it renders
// identically from the live app and from tests/screenshots with fixture data.
// Clicking a CI check calls `onOpenCheck`; the caller owns whether/how that
// opens the live-output side sheet (CheckOutputSheet.tsx) — this component
// doesn't reach into IPC itself.

const CHECK_CLASS: Record<CheckStatus, 'ok' | 'fail' | 'busy' | 'neutral'> = {
  passed: 'ok',
  failed: 'fail',
  error: 'fail',
  running: 'busy',
  pending: 'neutral',
};

function CheckIcon({ status }: { status: CheckStatus }) {
  if (status === 'running') return <span className="spinner" />;
  if (status === 'passed') return <>✓</>;
  if (status === 'failed') return <>✕</>;
  if (status === 'error') return <>!</>;
  return <>·</>;
}

function statusLabel(c: CheckRun): string {
  const dur =
    c.startedAt && c.finishedAt ? ` · ${((c.finishedAt - c.startedAt) / 1000).toFixed(1)}s` : '';
  switch (c.status) {
    case 'passed':
      return `passed${dur}`;
    case 'failed':
      return `failed${c.exitCode != null ? ` · exit ${c.exitCode}` : ''}${dur}`;
    case 'error':
      return 'errored';
    case 'running':
      return 'running…';
    default:
      return 'queued';
  }
}

function CiChecks({
  checks,
  configured,
  readOnly,
  working,
  running,
  generating,
  onRunChecks,
  onGenerateChecks,
  onOpenCheck,
}: {
  checks: CheckRun[];
  configured: boolean;
  readOnly: boolean;
  working: boolean;
  running: boolean;
  generating: boolean;
  onRunChecks: () => void;
  onGenerateChecks: () => void;
  onOpenCheck: (check: CheckRun) => void;
}) {
  const anyRunning = running || checks.some((c) => c.status === 'running' || c.status === 'pending');
  return (
    <div className="ci-checks">
      <div className="ci-checks-head">
        <span className="ci-checks-title">CI checks</span>
        {!readOnly && configured && (
          <button onClick={onRunChecks} disabled={working || anyRunning} title="Run .greenhouse/checks.yaml against the current head">
            {anyRunning ? 'Running…' : checks.length ? 'Re-run' : 'Run checks'}
          </button>
        )}
      </div>
      {!configured ? (
        <div className="check neutral">
          <span className="check-icon">·</span>
          <div className="check-main">
            <span className="check-name">No checks configured</span>
            <span className="check-desc">
              Add a <code>.greenhouse/checks.yaml</code> to run CI checks on each submission.
            </span>
          </div>
          {!readOnly && (
            <div className="check-actions">
              <button
                onClick={onGenerateChecks}
                disabled={generating}
                title="File a request that generates .greenhouse/checks.yaml from this repo's cloudbuild.yaml"
              >
                {generating ? 'Filing…' : 'Generate from cloudbuild.yaml'}
              </button>
            </div>
          )}
        </div>
      ) : checks.length === 0 ? (
        <div className="check neutral">
          <span className="check-icon">·</span>
          <div className="check-main">
            <span className="check-name">Not run yet</span>
            <span className="check-desc">Checks run automatically when the agent submits for review.</span>
          </div>
        </div>
      ) : (
        checks.map((c) => (
          <button
            type="button"
            className={`check-item check ${CHECK_CLASS[c.status]}`}
            key={c.id}
            onClick={() => onOpenCheck(c)}
            title="View output"
          >
            <span className="check-icon">
              <CheckIcon status={c.status} />
            </span>
            <div className="check-main">
              <span className="check-name">{c.name}</span>
              <span className="check-desc">
                <code className="check-cmd">{c.command}</code>
              </span>
            </div>
            <span className={`check-status ${CHECK_CLASS[c.status]}`}>{statusLabel(c)}</span>
          </button>
        ))
      )}
    </div>
  );
}

export default function ChecksTab({
  review,
  base,
  working,
  readOnly,
  busy,
  onRefresh,
  onRebase,
  onRunChecks,
  onGenerateChecks,
  onOpenCheck,
}: {
  // A task review specifically: the Checks tab is about the agent's own state and
  // the request's mergeability, neither of which a PR review has (its `task` is
  // null and this tab isn't offered).
  review: Review & { task: Task };
  base: string;
  working: boolean;
  readOnly: boolean;
  busy: string;
  onRefresh: () => void;
  onRebase: () => void;
  onRunChecks: () => void;
  onGenerateChecks: () => void;
  onOpenCheck: (check: CheckRun) => void;
}) {
  const merge = review.mergeability;
  const mergeState = review.adopted || merge === 'CLEAN' ? 'ok' : merge === 'CONFLICTS' ? 'fail' : 'neutral';
  return (
    <div className="review-panel">
      <div className="checks">
        <div className={`check ${mergeState}`}>
          <span className="check-icon">{mergeState === 'ok' ? '✓' : mergeState === 'fail' ? '✕' : '·'}</span>
          <div className="check-main">
            <span className="check-name">Mergeability</span>
            <span className="check-desc">
              {review.adopted
                ? review.task.lifecycle === 'MERGED'
                  ? `merged into ${review.adoptedBranch}`
                  : `adopted as ${review.adoptedBranch}`
                : merge === 'CLEAN'
                  ? `merges cleanly into ${base}`
                  : merge === 'CONFLICTS'
                    ? `has conflicts with ${base}`
                    : `not checked against ${base} yet`}
            </span>
          </div>
          {!readOnly && (
            <div className="check-actions">
              <button
                onClick={onRefresh}
                disabled={!!busy || working}
                title={
                  review.baseRemote
                    ? `git fetch ${review.baseRemote} + recheck against ${base}`
                    : `recheck against ${base}`
                }
              >
                {busy === 'refreshing' ? 'Refreshing…' : 'Refresh'}
              </button>
              {merge === 'CONFLICTS' && !working && (
                <button onClick={onRebase} title={`Have the agent rebase onto ${base}`}>
                  Rebase onto {base}
                </button>
              )}
            </div>
          )}
        </div>
        <div className={`check ${review.task.paused ? 'neutral' : working ? 'busy' : 'ok'}`}>
          <span className="check-icon">
            {review.task.paused ? '⏸' : working ? <span className="spinner" /> : '✓'}
          </span>
          <div className="check-main">
            <span className="check-name">Agent</span>
            <span className="check-desc">
              {review.task.paused
                ? 'paused'
                : review.task.run_state === 'running'
                  ? 'working on this request'
                  : review.task.run_state === 'blocked'
                    ? 'rate-limited — waiting to resume'
                    : 'idle'}
            </span>
          </div>
        </div>
      </div>
      <CiChecks
        checks={review.checks}
        configured={review.checksConfigured}
        readOnly={readOnly}
        working={working}
        running={busy === 'running-checks'}
        generating={busy === 'generating-checks'}
        onRunChecks={onRunChecks}
        onGenerateChecks={onGenerateChecks}
        onOpenCheck={onOpenCheck}
      />
    </div>
  );
}
