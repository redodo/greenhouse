import React, { useEffect, useState } from 'react';
import type { Task } from './env';
import ReviewView from './ReviewView';
import { useActivity, ActivityPeek, ActivitySheet } from './ActivityPane';
import { LIFECYCLE_COLORS } from './lifecycle';

// Right-pane detail for the selected task. Shows request + status, the
// clarification round-trip when the agent is waiting, and inlines the review
// once the task is AWAITING_REVIEW.
export default function TaskDetail({ task }: { task: Task }): React.ReactElement {
  const [answer, setAnswer] = useState('');
  const [sending, setSending] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(task.title);
  const activity = useActivity(task.id);

  // reset transient state when switching tasks
  useEffect(() => {
    setAnswer('');
    setConfirmingDelete(false);
    setSheetOpen(false);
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
              : task.lifecycle === 'FAILED'
                ? { label: 'Failed', spin: false }
                : { label: 'Idle', spin: false };

  // The review is shown once the task has produced a reviewable head, and it
  // stays shown while the agent re-works submitted comments.
  const inReview =
    task.lifecycle === 'AWAITING_REVIEW' ||
    task.lifecycle === 'ADOPTED' ||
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
    <div className="detail-pane">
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
          {!['ADOPTED', 'ABANDONED'].includes(task.lifecycle) &&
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
              placeholder="Your answers…"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
            />
            <button className="primary" onClick={sendAnswers} disabled={sending || !answer.trim()}>
              {sending ? 'Sending…' : 'Send answers'}
            </button>
          </section>
        )}


        {/* Review stays visible once the task has been submitted for review at
            least once (head_commit set) — including while the agent re-works
            comments. Comments added during re-work queue and are picked up
            after the current turn finishes. */}
        {task.lifecycle === 'ADOPTED' && (
          <section className="adopted">
            ✓ Adopted as branch <code>{task.adopted_branch}</code> in your repo (read-only below).
          </section>
        )}

        {/* Review stays visible once the task has been submitted for review at
            least once (head_commit set) — including while the agent re-works
            comments, and after Adopt (read-only, diff from the host repo). */}
        {inReview && (
          <section className="review-section">
            <h3>Review</h3>
            <ReviewView taskId={task.id} />
          </section>
        )}
      </div>
    </div>
  );
}
