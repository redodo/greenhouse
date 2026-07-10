import React, { useEffect, useState } from 'react';
import type { Review, Thread, DiffFile, DiffLine } from './env';

// GitHub-PR-style review of an Adoption Request: a commit selector (all changes
// or per-commit), the diff with inline comment threads anchored to lines, a
// Submit-review action that batches pending comments to the agent, and an Adopt
// button gated on mergeability. Embedded in the task detail pane.
export default function ReviewView({ taskId }: { taskId: string }): React.ReactElement {
  const [review, setReview] = useState<Review | null>(null);
  const [view, setView] = useState<string>('ALL'); // 'ALL' | commit sha
  const [viewFiles, setViewFiles] = useState<DiffFile[] | null>(null); // per-commit diff
  const [composingAt, setComposingAt] = useState<string | null>(null); // `${file}:${line}`
  const [draft, setDraft] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');

  const load = () => window.api.getReview(taskId).then(setReview);

  useEffect(() => {
    load();
    return window.api.onEvent(({ name, data }) => {
      if ((name === 'thread:updated' || name === 'task:updated') && (!data || data.taskId === taskId || data.id === taskId)) {
        load();
      }
    });
  }, [taskId]);

  // Fetch the per-commit diff when a specific commit is selected. 'ALL' uses
  // the full diff already in `review`.
  useEffect(() => {
    if (view === 'ALL') {
      setViewFiles(null);
      return;
    }
    window.api.getDiff(taskId, view).then((d) => setViewFiles(d.files));
  }, [view, taskId, review?.headCommit]);

  if (!review) return <div className="review-panel">Loading…</div>;

  const files = view === 'ALL' ? review.diff.files : (viewFiles ?? []);
  // In ALL view show every thread on its (migrated) display line; in a commit
  // view show only threads anchored to that commit, on their anchor line.
  const threadsByLine = new Map<string, Thread[]>();
  for (const t of review.threads) {
    if (view !== 'ALL' && t.anchor_commit !== view) continue;
    const line = view === 'ALL' ? (t.display_line ?? t.anchor_line) : t.anchor_line;
    const key = `${t.anchor_file}:${line}`;
    (threadsByLine.get(key) ?? threadsByLine.set(key, []).get(key)!).push(t);
  }
  const pendingCount = review.threads.filter((t) => t.submitted === 0).length;
  const working = review.task.run_state === 'running' || review.task.run_state === 'blocked';
  const canAdopt = review.mergeability === 'CLEAN' && !working;

  const addComment = async (file: string, line: number, side: string) => {
    if (!draft.trim()) return;
    // Anchor to the viewed commit; 'ALL' → default (head).
    await window.api.addComment({
      taskId,
      file,
      line,
      side,
      body: draft,
      commit: view === 'ALL' ? undefined : view,
    });
    setDraft('');
    setComposingAt(null);
    load();
  };
  const submit = async () => {
    setBusy('submitting');
    try {
      await window.api.submitReview(taskId, note || undefined);
      setNote('');
    } finally {
      setBusy('');
      load();
    }
  };
  const adopt = async () => {
    setBusy('adopting');
    try {
      await window.api.adoptTask(taskId);
    } catch (e: any) {
      alert('Adopt failed: ' + (e?.message || e));
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="review-panel">
      <div className="review-bar">
        {working ? (
          <span className="merge working">
            <span className="spinner">●</span>{' '}
            {review.task.run_state === 'blocked' ? 'rate-limited' : 'agent working'}
          </span>
        ) : (
          <span className={`merge ${review.mergeability}`}>{review.mergeability}</span>
        )}
        <input
          className="note"
          placeholder="Overall review note (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <button onClick={submit} disabled={!!busy || (pendingCount === 0 && !note)}>
          {busy === 'submitting'
            ? 'Submitting…'
            : `Submit review${pendingCount ? ` (${pendingCount})` : ''}`}
        </button>
        <button
          className="adopt"
          onClick={adopt}
          disabled={!!busy || !canAdopt}
          title={
            working
              ? 'Wait for the agent to finish'
              : canAdopt
                ? 'Advance the base branch and destroy the task'
                : `Blocked: ${review.mergeability}`
          }
        >
          {busy === 'adopting' ? 'Adopting…' : 'Adopt'}
        </button>
      </div>

      {working && (
        <div className="working-note">
          Agent is working. Comments you submit now are queued and picked up after it finishes
          the current step.
        </div>
      )}
      {review.diffError && <div className="banner">diff error: {review.diffError}</div>}

      <div className="review-cols">
        <div className="commit-rail">
          <button
            className={`commit-item ${view === 'ALL' ? 'active' : ''}`}
            onClick={() => setView('ALL')}
          >
            <span className="ci-title">All changes</span>
            <span className="ci-meta">{review.commits.length} commits</span>
          </button>
          {review.commits.map((c) => (
            <button
              key={c.sha}
              className={`commit-item ${view === c.sha ? 'active' : ''}`}
              onClick={() => setView(c.sha)}
              title={`${c.author} · ${c.date}`}
            >
              <span className="ci-title">{c.subject}</span>
              <span className="ci-meta">
                <code>{c.shortSha}</code> {c.author}
              </span>
            </button>
          ))}
        </div>

        <div className="diff">
          {view !== 'ALL' && (
            <div className="commit-banner">
              Viewing commit <code>{view.slice(0, 7)}</code> — comments here anchor to this commit.
            </div>
          )}
          {files.length === 0 && <p className="empty">No changes.</p>}
          {files.map((f) => (
            <FileDiff
              key={f.path}
              file={f}
              taskId={taskId}
              onReload={load}
              threadsByLine={threadsByLine}
              composingAt={composingAt}
              setComposingAt={setComposingAt}
              draft={draft}
              setDraft={setDraft}
              onAdd={addComment}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function FileDiff({
  file,
  taskId,
  onReload,
  threadsByLine,
  composingAt,
  setComposingAt,
  draft,
  setDraft,
  onAdd,
}: {
  file: DiffFile;
  taskId: string;
  onReload: () => void;
  threadsByLine: Map<string, Thread[]>;
  composingAt: string | null;
  setComposingAt: (s: string | null) => void;
  draft: string;
  setDraft: (s: string) => void;
  onAdd: (file: string, line: number, side: string) => void;
}): React.ReactElement {
  return (
    <div className="file">
      <div className="file-head">
        <span className={`fstatus ${file.status}`}>{file.status[0].toUpperCase()}</span>
        <code>{file.path}</code>
      </div>
      <table className="lines">
        <tbody>
          {file.hunks.map((h, hi) => (
            <React.Fragment key={hi}>
              <tr className="hunk">
                <td className="ln" />
                <td className="ln" />
                <td className="code">{`@@ -${h.oldStart} +${h.newStart} @@ ${h.header}`}</td>
              </tr>
              {h.lines.map((l: DiffLine, li) => {
                const line = l.newNo ?? l.oldNo!;
                const side = l.type === 'del' ? 'LEFT' : 'RIGHT';
                const key = `${file.path}:${line}`;
                const threads = l.type !== 'del' ? threadsByLine.get(key) : undefined;
                const anchorKey = `${file.path}:${line}:${side}`;
                return (
                  <React.Fragment key={li}>
                    <tr className={`row ${l.type}`}>
                      <td className="ln">{l.oldNo ?? ''}</td>
                      <td className="ln">{l.newNo ?? ''}</td>
                      <td className="code">
                        <button
                          className="add-comment"
                          title="Comment on this line"
                          onClick={() => setComposingAt(composingAt === anchorKey ? null : anchorKey)}
                        >
                          +
                        </button>
                        <span className="sign">{l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}</span>
                        {l.text}
                      </td>
                    </tr>
                    {threads?.map((t) => (
                      <tr key={t.id} className="thread-row">
                        <td className="ln" colSpan={2} />
                        <td className="code">
                          <ThreadCard thread={t} taskId={taskId} onReload={onReload} />
                        </td>
                      </tr>
                    ))}
                    {composingAt === anchorKey && (
                      <tr className="thread-row">
                        <td className="ln" colSpan={2} />
                        <td className="code">
                          <div className="composer">
                            <textarea
                              autoFocus
                              rows={2}
                              value={draft}
                              placeholder={`Comment on line ${line}…`}
                              onChange={(e) => setDraft(e.target.value)}
                            />
                            <div>
                              <button onClick={() => onAdd(file.path, line, side)}>Add comment</button>
                              <button onClick={() => setComposingAt(null)}>Cancel</button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ThreadCard({
  thread,
  taskId,
  onReload,
}: {
  thread: Thread;
  taskId: string;
  onReload: () => void;
}): React.ReactElement {
  const [reply, setReply] = useState('');
  const [replying, setReplying] = useState(false);

  const sendReply = async () => {
    if (!reply.trim()) return;
    setReplying(true);
    try {
      await window.api.replyToThread(taskId, thread.id, reply);
      setReply('');
    } finally {
      setReplying(false);
      onReload();
    }
  };
  const setStatus = async (status: 'open' | 'resolved') => {
    await window.api.setThreadStatus(taskId, thread.id, status);
    onReload();
  };

  return (
    <div className={`thread ${thread.status}`}>
      <div className="thread-tags">
        <span className={`tag ${thread.status}`}>{thread.status}</span>
        {thread.submitted === 0 && <span className="tag pending">pending</span>}
        {thread.agent_action && <span className="tag action">agent: {thread.agent_action}</span>}
      </div>
      {thread.comments.map((c) => (
        <div key={c.id} className={`msg ${c.author}`}>
          <span className="who">{c.author}</span>
          <span className="body">{c.body}</span>
          {c.linked_commits && (
            <span className="linked">
              {JSON.parse(c.linked_commits).map((s: string) => (
                <code key={s}>{s.slice(0, 7)}</code>
              ))}
            </span>
          )}
        </div>
      ))}

      <div className="thread-reply">
        <textarea
          rows={1}
          placeholder="Reply…"
          value={reply}
          onChange={(e) => setReply(e.target.value)}
        />
        <div className="thread-actions">
          <button onClick={sendReply} disabled={replying || !reply.trim()}>
            {replying ? 'Replying…' : 'Reply'}
          </button>
          {thread.status === 'resolved' ? (
            <button onClick={() => setStatus('open')}>Reopen</button>
          ) : (
            <button onClick={() => setStatus('resolved')}>Resolve</button>
          )}
        </div>
      </div>
    </div>
  );
}
