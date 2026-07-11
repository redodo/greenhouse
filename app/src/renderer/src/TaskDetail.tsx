import React, { useEffect, useState } from 'react';
import type { Task } from './env';
import ReviewView from './ReviewView';
import ActivityPane from './ActivityPane';
import { LIFECYCLE_COLORS } from './lifecycle';

// Right-pane detail for the selected task. Shows request + status, the
// clarification round-trip when the agent is waiting, and inlines the review
// once the task is AWAITING_REVIEW.
export default function TaskDetail({ task }: { task: Task }): React.ReactElement {
  const [answer, setAnswer] = useState('');
  const [sending, setSending] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(task.title);

  // reset transient state when switching tasks
  useEffect(() => {
    setAnswer('');
    setConfirmingDelete(false);
    setEditingTitle(false);
    setTitleDraft(task.title);
  }, [task.id, task.title]);

  // auto-open the activity pane while the agent is running
  const running = task.run_state === 'running';
  useEffect(() => {
    if (running) setShowActivity(true);
  }, [running]);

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
    <div className={`detail-pane ${showActivity ? 'with-activity' : ''}`}>
      <div className="detail-head">
        <span className="badge" style={{ background: LIFECYCLE_COLORS[task.lifecycle] ?? '#888' }}>
          {task.lifecycle}
        </span>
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
        <code className="id">{task.id}</code>
        <span className="base">base: {task.base_branch}</span>
        {!['ADOPTED', 'ABANDONED'].includes(task.lifecycle) && (
          <button
            className="pause-btn"
            title={task.paused ? 'Resume the agent' : 'Pause the agent (freezes it; resume continues)'}
            onClick={() =>
              task.paused ? window.api.resumeTask(task.id) : window.api.pauseTask(task.id)
            }
          >
            {task.paused ? '▶ Resume' : '⏸ Pause'}
          </button>
        )}
        <button
          className="docker-btn"
          title={
            task.docker_enabled
              ? 'Docker enabled — click to disable (recreates the container)'
              : 'Enable Docker for this task (recreates the container; work is preserved)'
          }
          onClick={() => window.api.setTaskDocker(task.id, !task.docker_enabled)}
        >
          {task.docker_enabled ? '🐳 Docker on' : '🐳 Enable Docker'}
        </button>
        <button className="activity-btn" onClick={() => setShowActivity((v) => !v)}>
          {running && <span className="spinner">●</span>} Activity
        </button>
        <button className="delete-btn" onClick={() => setConfirmingDelete(true)}>
          Delete
        </button>
      </div>

      {showActivity && <ActivityPane taskId={task.id} onClose={() => setShowActivity(false)} />}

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
            {task.docker_enabled ? <span>🐳 docker</span> : null}
            {contextDirs.length > 0 && (
              <span title={contextDirs.join('\n')}>context: {contextDirs.length} dir(s)</span>
            )}
          </div>
        </section>

        {(task.progress || task.error) && (
          <section className="status-line">
            {task.run_state === 'running' && <span className="spinner">●</span>}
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

        {/* Initial working (before any review exists yet). */}
        {['WORKING', 'REBASING'].includes(task.lifecycle) && !task.head_commit && (
          <section className="working">
            <span className="spinner">●</span> Agent is working…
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
