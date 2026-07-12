import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Task } from './env';
import ReviewView, { Summary, ThreadCard, type ReviewTab, type ReviewMeta } from './ReviewView';
import { useActivity, ActivityPeek, ActivitySheet } from './ActivityPane';
import { LIFECYCLE_COLORS } from './lifecycle';
import { AttachImageButton, useImageAttach } from './attachments';

// Right-pane detail for the selected task, organized in GitHub-PR-style tabs:
// Conversation (request, activity, clarification, summary), Commits, Checks,
// and Files changed (the review diff).
export default function TaskDetail({ task }: { task: Task }): React.ReactElement {
  const [answer, setAnswer] = useState('');
  const answerAttach = useImageAttach(answer, setAnswer);
  const [sending, setSending] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(task.title);
  const [tab, setTab] = useState<ReviewTab>('conversation');
  const [commitView, setCommitView] = useState('ALL'); // 'ALL' | commit sha
  const [meta, setMeta] = useState<ReviewMeta | null>(null); // tab badges
  const activity = useActivity(task.id);

  // GitHub-style sticky header: the title + tabs stick to the scroller top and
  // shrink continuously with scroll position. A scroll handler maps the first
  // 120px of scroll to --shrink (0..1); CSS interpolates the header's sizes
  // from it (see .detail-sticky). The spacer below the header is set to
  // exactly (expanded height − current height) in the same frame, so total
  // content height stays constant — no scroll feedback or jump-back. The
  // current height is also published as --head-h so the review bar / commit
  // rail / file headers stack seamlessly below.
  const paneRef = useRef<HTMLDivElement>(null);
  const stickyRef = useRef<HTMLDivElement>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const pane = paneRef.current;
    const sticky = stickyRef.current;
    const spacer = spacerRef.current;
    const scroller = pane?.closest('.detail') as HTMLElement | null;
    if (!pane || !sticky || !spacer || !scroller) return;
    const RANGE = 120; // scroll distance over which the header collapses
    let h0 = 0; // expanded (p=0) header height

    const measureExpanded = () => {
      pane.style.setProperty('--shrink', '0');
      h0 = sticky.getBoundingClientRect().height;
    };
    const apply = () => {
      const p = Math.min(1, Math.max(0, scroller.scrollTop / RANGE));
      pane.style.setProperty('--shrink', String(p));
      const h = sticky.getBoundingClientRect().height;
      // -1px: tuck the next sticky layer 1px underneath so rounding can't open a seam
      pane.style.setProperty('--head-h', `${h - 1}px`);
      spacer.style.height = `${Math.max(0, h0 - h)}px`;
    };
    measureExpanded();
    apply();
    // re-measure the expanded height when header content changes (e.g. the
    // title wraps after a rename) — only trustworthy while fully expanded
    const ro = new ResizeObserver(() => {
      if (scroller.scrollTop <= 0) {
        measureExpanded();
        apply();
      }
    });
    ro.observe(sticky);
    scroller.addEventListener('scroll', apply, { passive: true });
    return () => {
      ro.disconnect();
      scroller.removeEventListener('scroll', apply);
    };
  }, [task.id]);

  // reset transient state when switching tasks
  useEffect(() => {
    setAnswer('');
    setConfirmingDelete(false);
    setSheetOpen(false);
    setEditingTitle(false);
    setTab('conversation');
    setCommitView('ALL');
    setMeta(null);
  }, [task.id]);
  // keep the rename draft in sync without resetting the tab on rename
  useEffect(() => {
    setEditingTitle(false);
    setTitleDraft(task.title);
  }, [task.id, task.title]);

  const running = task.run_state === 'running';

  // Current agent status, shown as the activity box title.
  const status: { label: string; spin: boolean } = task.paused
    ? { label: 'Agent is paused', spin: false }
    : task.run_state === 'running'
      ? { label: 'Agent is working…', spin: true }
      : task.run_state === 'blocked'
        ? { label: 'Rate-limited — waiting', spin: false }
        : task.waiting_for === 'human'
          ? { label: 'Waiting for your answer', spin: false }
          : task.lifecycle === 'AWAITING_REVIEW'
            ? { label: 'Awaiting review', spin: false }
            : task.lifecycle === 'ADOPTED'
              ? { label: 'Adopted', spin: false }
              : task.lifecycle === 'MERGED'
              ? { label: 'Merged', spin: false }
              : task.lifecycle === 'FAILED'
                ? { label: 'Failed', spin: false }
                : { label: 'Idle', spin: false };

  // The review is shown once the task has produced a reviewable head, and it
  // stays shown while the agent re-works submitted comments.
  const inReview =
    task.lifecycle === 'AWAITING_REVIEW' ||
    task.lifecycle === 'ADOPTED' ||
    task.lifecycle === 'MERGED' ||
    (['WORKING', 'REBASING'].includes(task.lifecycle) && !!task.head_commit);

  const doDelete = async () => {
    setDeleting(true);
    try {
      await window.api.deleteTask(task.id);
      // the 'task:deleted' event clears selection in App
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }
  };

  let questions: { id: string; text: string }[] = [];
  let context: string | undefined;
  if (task.lifecycle === 'CLARIFYING' && task.pending_payload) {
    try {
      const p = JSON.parse(task.pending_payload);
      questions = p.questions || [];
      context = p.context;
    } catch {
      /* ignore */
    }
  }

  const sendAnswers = async () => {
    if (!answer.trim()) return;
    setSending(true);
    try {
      await window.api.answerClarification(task.id, answer);
      setAnswer('');
    } finally {
      setSending(false);
    }
  };

  const saveTitle = async () => {
    const t = titleDraft.trim();
    if (t && t !== task.title) await window.api.renameTask(task.id, t);
    setEditingTitle(false);
  };

  const contextDirs: string[] = (() => {
    try {
      return JSON.parse(task.context_dirs || '[]');
    } catch {
      return [];
    }
  })();

  return (
    <div className="detail-pane" ref={paneRef}>
      <div className="detail-sticky" ref={stickyRef}>
      <div className="detail-head">
        {editingTitle ? (
          <input
            className="title-edit"
            autoFocus
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={saveTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveTitle();
              if (e.key === 'Escape') {
                setTitleDraft(task.title);
                setEditingTitle(false);
              }
            }}
          />
        ) : (
          <h2 className="detail-title" title="Click to rename" onClick={() => setEditingTitle(true)}>
            {task.title}
          </h2>
        )}

        <div className="detail-subhead">
          {!['ADOPTED', 'MERGED', 'ABANDONED'].includes(task.lifecycle) &&
            (task.paused ? (
              <button
                className="pause-btn"
                title="Resume the agent"
                onClick={() => window.api.resumeTask(task.id)}
              >
                ▶ Resume
              </button>
            ) : running ? (
              <button
                className="pause-btn"
                title="Pause the agent (freezes it; resume continues)"
                onClick={() => window.api.pauseTask(task.id)}
              >
                ⏸ Pause
              </button>
            ) : (
              <button className="pause-btn" disabled title="The agent isn't running right now">
                Idle
              </button>
            ))}
          <span className="badge" style={{ background: LIFECYCLE_COLORS[task.lifecycle] ?? '#888' }}>
            {task.lifecycle}
          </span>
          <code className="id">{task.id}</code>
          <span className="base">base: {task.base_branch}</span>
          <button className="delete-btn" onClick={() => setConfirmingDelete(true)}>
            Delete
          </button>
        </div>
      </div>

      {/* GitHub-PR-style tabs */}
      <nav className="req-tabs">
        {(
          [
            ['conversation', 'Conversation', null],
            ['commits', 'Commits', meta?.commits ?? null],
            ['checks', 'Checks', null],
            ['files', 'Files changed', meta?.files ?? null],
          ] as [ReviewTab, string, number | null][]
        ).map(([id, label, count]) => (
          <button
            key={id}
            className={`req-tab ${tab === id ? 'active' : ''}`}
            onClick={() => setTab(id)}
          >
            {label}
            {count != null && <span className="tab-count">{count}</span>}
          </button>
        ))}
      </nav>
      </div>
      {/* sized to (expanded − current) header height each frame so the total
          layout height stays constant — prevents scroll feedback/jump-back */}
      <div className="head-spacer" ref={spacerRef} aria-hidden />

      {sheetOpen && <ActivitySheet items={activity} onClose={() => setSheetOpen(false)} />}

      {confirmingDelete && (
        <div className="confirm-backdrop" onClick={() => !deleting && setConfirmingDelete(false)}>
          <div className="confirm" onClick={(e) => e.stopPropagation()}>
            <h3>Delete this request?</h3>
            <p>
              This permanently removes the task <code>{task.id}</code>, its container, its
              workspace clone, and all review comments. The host repo is not affected. This
              cannot be undone.
            </p>
            <div className="confirm-actions">
              <button onClick={() => setConfirmingDelete(false)} disabled={deleting}>
                Cancel
              </button>
              <button className="danger" onClick={doDelete} disabled={deleting}>
                {deleting ? 'Deleting…' : 'Delete request'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="detail-body">
        {tab === 'conversation' && (
          <>
            <section className="request">
              <h3>Request</h3>
              <p>{task.request_text}</p>
              <div className="req-meta">
                {task.model && <span>model: {task.model}</span>}
                {task.effort && <span>effort: {task.effort}</span>}
                {contextDirs.length > 0 && (
                  <span title={contextDirs.join('\n')}>context: {contextDirs.length} dir(s)</span>
                )}
              </div>
            </section>

            {(activity.length > 0 || running || task.paused) && (
              <ActivityPeek
                items={activity}
                status={status.label}
                spin={status.spin}
                tokens={task.tokens_used}
                cost={task.cost_usd}
                onOpen={() => setSheetOpen(true)}
              />
            )}

            {(task.progress || task.error) && (
              <section className="status-line">
                {running && !task.paused && <span className="spinner">●</span>}
                {task.progress && <span>{task.progress}</span>}
                {task.error && <span className="err">{task.error}</span>}
                {task.lifecycle === 'FAILED' && (
                  <button onClick={() => window.api.retryTask(task.id)}>Retry</button>
                )}
              </section>
            )}

            {task.lifecycle === 'CLARIFYING' && (
              <section className="clarify">
                <h3>The agent needs clarification</h3>
                {context && <p className="ctx">{context}</p>}
                <ul>
                  {questions.map((q) => (
                    <li key={q.id}>{q.text}</li>
                  ))}
                </ul>
                <textarea
                  rows={3}
                  placeholder="Your answers… (paste a screenshot or sketch to attach it)"
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                  onPaste={answerAttach.onPaste}
                  onDrop={answerAttach.onDrop}
                />
                <div className="clarify-actions">
                  <button className="primary" onClick={sendAnswers} disabled={sending || !answer.trim()}>
                    {sending ? 'Sending…' : 'Send answers'}
                  </button>
                  <AttachImageButton attach={answerAttach} />
                </div>
              </section>
            )}

            {task.lifecycle === 'ADOPTED' && (
              <section className="adopted">
                ✓ Adopted as branch <code>{task.adopted_branch}</code> in your repo (the diff in
                Files changed is read-only).
              </section>
            )}

            {task.lifecycle === 'MERGED' && (
              <section className="adopted">
                ✓ Merged into <code>{task.adopted_branch}</code> in your repo (the diff in Files
                changed is read-only).
              </section>
            )}

            {/* Agent's markdown summary of the submitted work */}
            <Summary source={task.summary} />

            {/* Review threads as a GitHub-style conversation timeline */}
            {meta && meta.threads.length > 0 && (
              <section className="convo">
                <h3>Review conversations</h3>
                {meta.threads.map((t) => (
                  <div className="convo-item" key={t.id}>
                    <button
                      className="convo-loc"
                      onClick={() => setTab('files')}
                      title="Open in Files changed"
                    >
                      <code>{t.anchor_file}</code>
                      <span>
                        {t.anchor_start_line != null
                          ? `lines ${t.anchor_start_line}–${t.anchor_line}`
                          : `line ${t.anchor_line}`}
                        {t.anchor_side === 'LEFT' ? ' (old)' : ''}
                      </span>
                    </button>
                    {/* refreshes ride the thread:updated events ReviewView already handles */}
                    <ThreadCard
                      thread={t}
                      taskId={task.id}
                      onReload={() => {}}
                      readOnly={task.lifecycle === 'ADOPTED' || task.lifecycle === 'MERGED'}
                    />
                  </div>
                ))}
              </section>
            )}
          </>
        )}

        {tab !== 'conversation' && !inReview && (
          <p className="empty tab-empty">
            Nothing here yet — the agent hasn’t submitted work for review.
          </p>
        )}

        {/* The review stays mounted across tab switches (it renders nothing on
            Conversation) so the data and tab badges stay fresh. It shows once
            the task has a reviewable head — including during re-work — and
            after Adopt (read-only, diff from the host repo). */}
        {inReview && (
          <ReviewView
            taskId={task.id}
            tab={tab}
            view={commitView}
            setView={setCommitView}
            onOpenCommit={(sha) => {
              setCommitView(sha);
              setTab('files');
            }}
            onMeta={setMeta}
          />
        )}
      </div>
    </div>
  );
}
