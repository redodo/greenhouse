import React, { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import 'highlight.js/styles/base16/gruvbox-dark-hard.css';
import type { Review, Thread, DiffFile, DiffLine } from './env';
import { Markdown } from './markdown';
import { langFor, highlightLine } from './highlight';

// Stable hash of a file's diff content, so "viewed" auto-clears when it changes.
function fileHash(file: DiffFile): string {
  let h = 5381;
  const s = file.status + '\0' + file.path + '\0' + file.hunks.map((k) => k.lines.map((l) => l.type + l.text).join('\n')).join('\n');
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

// Agent's markdown rationale, shown above the diff.
function Summary({ source }: { source: string | null }): React.ReactElement | null {
  if (!source?.trim()) return null;
  return (
    <details className="review-summary" open>
      <summary className="rs-toggle">Summary</summary>
      <Markdown source={source} />
    </details>
  );
}

const slug = (s: string) =>
  (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);

// GitHub-PR-style review of an Adoption Request: a commit selector (all changes
// or per-commit), the diff with inline comment threads, a Submit-review action
// that batches pending comments to the agent, mergeability against the base
// (e.g. real origin/master), and Adopt-as-a-new-branch. Embedded in the detail.
export default function ReviewView({ taskId }: { taskId: string }): React.ReactElement {
  const [review, setReview] = useState<Review | null>(null);
  const [view, setView] = useState<string>('ALL'); // 'ALL' | commit sha
  const [viewFiles, setViewFiles] = useState<DiffFile[] | null>(null); // per-commit diff
  const [composingAt, setComposingAt] = useState<string | null>(null); // `${file}:${line}`
  const [draft, setDraft] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [adoptBranch, setAdoptBranch] = useState<string | null>(null); // non-null = adopt form open
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set()); // collapsed file paths
  const seededCollapse = useRef(false);
  // Rendering the diff (highlight every line of every file) is expensive. Apply
  // the fetched data inside a transition so that render is interruptible and
  // doesn't lock up input — a new task selection can preempt it.
  const [rendering, startRender] = useTransition();

  const load = () =>
    window.api.getReview(taskId).then((r) => startRender(() => setReview(r)));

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
    window.api.getDiff(taskId, view).then((d) => startRender(() => setViewFiles(d.files)));
  }, [view, taskId, review?.headCommit]);

  // Seed collapse state once: files already marked viewed start collapsed.
  useEffect(() => {
    if (!review || seededCollapse.current) return;
    seededCollapse.current = true;
    const viewed = new Set<string>();
    for (const f of review.diff.files) {
      if (review.viewedFiles[f.path] === fileHash(f)) viewed.add(f.path);
    }
    if (viewed.size) setCollapsed(viewed);
  }, [review]);

  if (!review) return <div className="review-panel">Loading…</div>;

  const files = view === 'ALL' ? review.diff.files : (viewFiles ?? []);
  // In ALL view show every thread on its (migrated) display line; in a commit
  // view show only threads anchored to that commit, on their anchor line.
  // Key threads by file + side + line so comments on deleted (LEFT) lines show
  // too. Migration only moves RIGHT-side anchors, so LEFT anchors use their
  // original line.
  const threadsByLine = new Map<string, Thread[]>();
  for (const t of review.threads) {
    if (view !== 'ALL' && t.anchor_commit !== view) continue;
    const line =
      t.anchor_side === 'RIGHT' && view === 'ALL' ? (t.display_line ?? t.anchor_line) : t.anchor_line;
    const key = `${t.anchor_file}:${t.anchor_side}:${line}`;
    (threadsByLine.get(key) ?? threadsByLine.set(key, []).get(key)!).push(t);
  }
  const pendingCount = review.threads.filter((t) => t.submitted === 0).length;
  const working = review.task.run_state === 'running' || review.task.run_state === 'blocked';
  const base = review.task.base_branch;
  const readOnly = review.adopted; // adopted → history view, no editing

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
  const toggleCollapse = (path: string) =>
    setCollapsed((prev) => {
      const n = new Set(prev);
      n.has(path) ? n.delete(path) : n.add(path);
      return n;
    });
  const toggleViewed = (file: DiffFile, viewed: boolean) => {
    window.api.setFileViewed(taskId, file.path, viewed ? fileHash(file) : null);
    setCollapsed((prev) => {
      const n = new Set(prev);
      viewed ? n.add(file.path) : n.delete(file.path); // viewing collapses; unviewing expands
      return n;
    });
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
    const branch = (adoptBranch || '').trim();
    if (!branch) return;
    setBusy('adopting');
    try {
      await window.api.adoptTask(taskId, branch);
      setAdoptBranch(null);
    } catch (e: any) {
      alert('Adopt failed: ' + (e?.message || e));
    } finally {
      setBusy('');
    }
  };
  const refresh = async () => {
    setBusy('refreshing');
    try {
      await window.api.refreshUpstream(taskId);
    } catch (e: any) {
      alert('Refresh failed: ' + (e?.message || e));
    } finally {
      setBusy('');
      load();
    }
  };
  const rebase = async () => {
    await window.api.rebaseWithAgent(taskId);
    load();
  };

  if (readOnly) {
    return (
      <div className="review-panel">
        <div className="review-bar">
          <span className="merge ADOPTED">adopted → {review.adoptedBranch}</span>
          <span className="ro-note">Read-only history — {review.commits.length} commit(s)</span>
        </div>
        <Summary source={review.summary} />
        <div className="review-cols">
          <div className="commit-rail">
            <button className={`commit-item ${view === 'ALL' ? 'active' : ''}`} onClick={() => setView('ALL')}>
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
            {review.diffError && <div className="banner">diff error: {review.diffError}</div>}
            {files.length === 0 && <p className="empty">No changes.</p>}
            {files.map((f) => (
              <FileDiff
                key={f.path}
                file={f}
                taskId={taskId}
                onReload={load}
                readOnly
                collapsed={collapsed.has(f.path)}
                viewed={review.viewedFiles[f.path] === fileHash(f)}
                onToggleCollapse={() => toggleCollapse(f.path)}
                onToggleViewed={(v) => toggleViewed(f, v)}
                threadsByLine={threadsByLine}
                composingAt={null}
                setComposingAt={() => {}}
                draft=""
                setDraft={() => {}}
                onAdd={() => {}}
              />
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="review-panel">
      <div className="review-bar">
        {review.task.paused ? (
          <span className="merge working">⏸ paused</span>
        ) : working ? (
          <span className="merge working">
            <span className="spinner">●</span>{' '}
            {review.task.run_state === 'blocked' ? 'rate-limited' : 'agent working'}
          </span>
        ) : (
          <span
            className={`merge ${review.mergeability}`}
            title={`Does this merge cleanly into ${base}?`}
          >
            {review.mergeability === 'CLEAN'
              ? `mergeable with ${base}`
              : review.mergeability === 'CONFLICTS'
                ? `conflicts with ${base}`
                : review.mergeability}
          </span>
        )}
        {rendering && (
          <span className="merge working" title="Rendering the diff…">
            <span className="spinner">●</span> rendering…
          </span>
        )}
        <button onClick={refresh} disabled={!!busy || working} title={`git fetch origin + recheck against ${base}`}>
          {busy === 'refreshing' ? 'Refreshing…' : 'Refresh'}
        </button>
        {review.mergeability === 'CONFLICTS' && !working && (
          <button onClick={rebase} title={`Have the agent rebase onto ${base}`}>
            Rebase onto {base}
          </button>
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
          onClick={() => setAdoptBranch(`feature/${slug(review.task.title)}`)}
          disabled={!!busy || working}
          title={working ? 'Wait for the agent to finish' : 'Import as a new branch'}
        >
          Adopt…
        </button>
      </div>

      {adoptBranch !== null && (
        <div className="adopt-form">
          <span>Import as new branch:</span>
          <input
            autoFocus
            value={adoptBranch}
            onChange={(e) => setAdoptBranch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && adopt()}
          />
          <button className="adopt" onClick={adopt} disabled={busy === 'adopting' || !adoptBranch.trim()}>
            {busy === 'adopting' ? 'Adopting…' : 'Create branch'}
          </button>
          <button onClick={() => setAdoptBranch(null)}>Cancel</button>
          <span className="adopt-hint">
            Creates the branch in your repo from this work. Does not touch {base} or push.
          </span>
        </div>
      )}

      {review.task.paused ? (
        <div className="working-note">Agent is paused — resume to continue. Comments are saved as drafts.</div>
      ) : working ? (
        <div className="working-note">
          Agent is working. Comments you submit now are queued and picked up after it finishes
          the current step.
        </div>
      ) : null}
      {review.diffError && <div className="banner">diff error: {review.diffError}</div>}

      <Summary source={review.summary} />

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
              readOnly={false}
              collapsed={collapsed.has(f.path)}
              viewed={review.viewedFiles[f.path] === fileHash(f)}
              onToggleCollapse={() => toggleCollapse(f.path)}
              onToggleViewed={(v) => toggleViewed(f, v)}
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
  readOnly,
  collapsed,
  viewed,
  onToggleCollapse,
  onToggleViewed,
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
  readOnly: boolean;
  collapsed: boolean;
  viewed: boolean;
  onToggleCollapse: () => void;
  onToggleViewed: (viewed: boolean) => void;
  threadsByLine: Map<string, Thread[]>;
  composingAt: string | null;
  setComposingAt: (s: string | null) => void;
  draft: string;
  setDraft: (s: string) => void;
  onAdd: (file: string, line: number, side: string) => void;
}): React.ReactElement {
  // Precompute syntax-highlighted HTML per line once per file (not on every
  // keystroke in the comment composer).
  const lang = useMemo(() => langFor(file.path), [file.path]);
  const html = useMemo(
    () => file.hunks.map((h) => h.lines.map((l) => highlightLine(l.text, lang))),
    [file, lang],
  );
  return (
    <div className={`file ${viewed ? 'viewed' : ''}`}>
      <div className="file-head">
        <button className="collapse-toggle" onClick={onToggleCollapse} title={collapsed ? 'Expand' : 'Collapse'}>
          {collapsed ? '▸' : '▾'}
        </button>
        <span className={`fstatus ${file.status}`}>{file.status[0].toUpperCase()}</span>
        <code>{file.path}</code>
        <label className="viewed-toggle" title="Mark file as viewed">
          <input type="checkbox" checked={viewed} onChange={(e) => onToggleViewed(e.target.checked)} />
          Viewed
        </label>
      </div>
      {!collapsed && (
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
                // deleted lines are LEFT-side (old line no); add/context are
                // RIGHT-side (new line no). Threads attach per side.
                const side = l.type === 'del' ? 'LEFT' : 'RIGHT';
                const line = side === 'LEFT' ? l.oldNo! : l.newNo!;
                const key = `${file.path}:${side}:${line}`;
                const threads = threadsByLine.get(key);
                const anchorKey = `${file.path}:${line}:${side}`;
                return (
                  <React.Fragment key={li}>
                    <tr className={`row ${l.type}`}>
                      <td className="ln">{l.oldNo ?? ''}</td>
                      <td className="ln">{l.newNo ?? ''}</td>
                      <td className="code">
                        <div className="cell">
                          {!readOnly && (
                            <button
                              className="add-comment"
                              title="Comment on this line"
                              onClick={() => setComposingAt(composingAt === anchorKey ? null : anchorKey)}
                            >
                              +
                            </button>
                          )}
                          <span className="sign">{l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}</span>
                          <span dangerouslySetInnerHTML={{ __html: html[hi][li] }} />
                        </div>
                      </td>
                    </tr>
                    {threads?.map((t) => (
                      <tr key={t.id} className="thread-row">
                        <td className="ln" colSpan={2} />
                        <td className="code">
                          <ThreadCard thread={t} taskId={taskId} onReload={onReload} readOnly={readOnly} />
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
      )}
    </div>
  );
}

function ThreadCard({
  thread,
  taskId,
  onReload,
  readOnly,
}: {
  thread: Thread;
  taskId: string;
  onReload: () => void;
  readOnly: boolean;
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

      {!readOnly && (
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
      )}
    </div>
  );
}
