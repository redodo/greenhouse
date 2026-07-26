import React, { useEffect, useRef, useState } from 'react';
import { SHEET_OUT_MS, SheetPanel, SheetScrim } from './sheets';
import type { CheckRun } from './env';

// A CI check's live output, opened by clicking it in the Checks tab
// (ChecksTab.tsx). Docked-right side sheet on the shared chrome (sheets.tsx) —
// simpler than the stacked ones: nothing here names a file or a symbol, so
// there's nowhere further to go and the stack stays one deep.
//
// `check` is looked up by the caller from the live `review.checks` array (by
// id) on every re-render, so it tracks status/exitCode/duration as normal
// review reloads land (on `checks:updated`). Real-time output *while running*
// doesn't wait on that, though — a review reload is a full git-diff recompute
// (getReview), too expensive to drive several times a second. Instead
// orchestrator.js's runTaskChecks broadcasts a whole output-so-far snapshot
// via `checks:output` at most every 200ms; this just renders whatever
// snapshot arrived last, seeded from `check.output` so a sheet opened mid-run
// (or a check that already finished) shows something before the first event.

function statusText(c: CheckRun): string {
  const dur = c.startedAt && c.finishedAt ? ` · ${((c.finishedAt - c.startedAt) / 1000).toFixed(1)}s` : '';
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

export default function CheckOutputSheet({
  taskId,
  check,
  onClose,
}: {
  taskId: string;
  check: CheckRun;
  onClose: () => void;
}) {
  const [output, setOutput] = useState(check.output ?? '');
  const [closing, setClosing] = useState(false);
  const bodyRef = useRef<HTMLPreElement>(null);
  const atBottomRef = useRef(true);

  // A fresh run reuses this component (same check id survives a re-run only
  // if the caller keeps it selected across a status reset to 'pending' —
  // otherwise a new id mounts a new instance). Re-seed whenever the
  // underlying row's own output changes to something this sheet didn't
  // itself just stream in, e.g. first mount or a review reload.
  useEffect(() => {
    setOutput(check.output ?? '');
  }, [check.id]);

  useEffect(() => {
    return window.api.onEvent(({ name, data }) => {
      if (name === 'checks:output' && data?.taskId === taskId && data?.checkId === check.id) {
        setOutput(data.output ?? '');
      }
    });
  }, [taskId, check.id]);

  useEffect(() => {
    const el = bodyRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [output]);

  const requestClose = (): void => {
    if (closing) return;
    setClosing(true);
    setTimeout(onClose, SHEET_OUT_MS);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const waiting = !output && (check.status === 'pending' || check.status === 'running');

  return (
    <SheetScrim closing={closing} onDismiss={requestClose}>
      <SheetPanel
        kind="check"
        ariaLabel={`Output of ${check.name}`}
        title={
          <div className="check-out-title">
            <span className="check-out-name">{check.name}</span>
            <span className={`check-out-status ${check.status === 'running' ? 'busy' : ''}`}>
              {check.status === 'running' && <span className="spinner" />} {statusText(check)}
            </span>
            <code className="check-out-cmd" title={check.command}>
              {check.command}
            </code>
          </div>
        }
        depth={0}
        active={!closing}
        leaving={closing}
        canBack={false}
        onBack={requestClose}
        onCloseAll={requestClose}
        onActivate={() => {}}
      >
        <pre
          className={`check-out-body${waiting ? ' empty' : ''}`}
          ref={bodyRef}
          onScroll={() => {
            const el = bodyRef.current;
            if (el) atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
          }}
        >
          {waiting ? (check.status === 'running' ? 'Waiting for output…' : 'Not started yet.') : output || 'No output.'}
        </pre>
      </SheetPanel>
    </SheetScrim>
  );
}
