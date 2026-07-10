import React, { useEffect, useState } from 'react';
import type { Task } from './env';
import ReviewView from './ReviewView';
import { LIFECYCLE_COLORS } from './lifecycle';

// Right-pane detail for the selected task. Shows request + status, the
// clarification round-trip when the agent is waiting, and inlines the review
// once the task is AWAITING_REVIEW.
export default function TaskDetail({ task }: { task: Task }): React.ReactElement {
  const [answer, setAnswer] = useState('');
  const [sending, setSending] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // reset transient state when switching tasks
  useEffect(() => {
    setAnswer('');
    setConfirmingDelete(false);
  }, [task.id]);

  // The review is shown once the task has produced a reviewable head, and it
  // stays shown while the agent re-works submitted comments.
  const inReview =
    task.lifecycle === 'AWAITING_REVIEW' ||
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

  return (
    <div className="detail-pane">
      <div className="detail-head">
        <span className="badge" style={{ background: LIFECYCLE_COLORS[task.lifecycle] ?? '#888' }}>
          {task.lifecycle}
        </span>
        <h2 className="detail-title">{task.title}</h2>
        <code className="id">{task.id}</code>
        <span className="base">base: {task.base_branch}</span>
        <button className="delete-btn" onClick={() => setConfirmingDelete(true)}>
          Delete
        </button>
      </div>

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
        {inReview && (
          <section className="review-section">
            <h3>Review</h3>
            <ReviewView taskId={task.id} />
          </section>
        )}

        {task.lifecycle === 'ADOPTED' && (
          <section className="adopted">
            ✓ Adopted — the base branch <code>{task.base_branch}</code> now includes this work.
          </section>
        )}
      </div>
    </div>
  );
}
