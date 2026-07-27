import React, { useEffect, useState } from 'react';
import type { Task, TaskUpdate, TaskUsage } from './env';
import RequestDetail from './RequestDetail';
import { withUsage } from './task-usage';
import { mergeTaskUpdate } from './task-merge';
import DraftDetail from './DraftDetail';
import ServerCrashBanner from './ServerCrashBanner';
import ErrorBoundary from './ErrorBoundary';

// Standalone popout window showing a single request (no sidebar) — opened via
// ctrl/cmd-click on a request. Subscribes to updates for just this task. A
// DRAFT task shows the same in-pane compose form as the main window; once it's
// started (Submit request) it flips lifecycle and this re-renders as RequestDetail,
// and Cancel/Delete emits task:deleted which closes the window below.
export default function RequestWindow({ taskId }: { taskId: string }): React.ReactElement {
  const [task, setTask] = useState<Task | null>(null);

  useEffect(() => {
    // A 'task:updated' is a partial row (the fat unchanged fields are withheld —
    // see TaskUpdate), so it's merged into the row we hold. While a fetch is in
    // flight there's nothing to merge into and nothing to lose: the reply is
    // written after everything emitted before it, so it already includes them.
    let fetching = false;
    const fetchRow = () => {
      fetching = true;
      window.api.getTask(taskId).then((t) => {
        fetching = false;
        setTask(t ?? null);
      });
    };
    fetchRow();
    return window.api.onEvent(({ name, data }) => {
      if (name === 'task:updated' && data.id === taskId) {
        if (fetching) return;
        setTask((prev) => {
          const merged = mergeTaskUpdate(prev, data as TaskUpdate);
          // Can't be merged into what we hold (we missed the event that carried
          // a withheld field) — re-read the row instead of showing a partial one.
          if (!merged) {
            if (!fetching) fetchRow();
            return prev;
          }
          return merged;
        });
      }
      // Live counters only (the orchestrator's emitUsage), patched onto the row.
      else if (name === 'task:usage' && data.taskId === taskId)
        setTask((prev) => (prev ? withUsage(prev, data as TaskUsage) : prev));
      else if (name === 'task:deleted' && data.taskId === taskId) window.close();
    });
  }, [taskId]);

  useEffect(() => {
    if (task) document.title = task.lifecycle === 'DRAFT' ? task.title || 'New request' : task.title;
  }, [task?.title, task?.lifecycle]);

  // Ctrl/⌘-W closes this popout window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'w') {
        e.preventDefault();
        window.close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <main className="detail popout-window">
      <ServerCrashBanner />
      {/* A popout has no sidebar to fall back on, but the boundary still beats a
          blank window: it names what threw and offers the reload. */}
      <ErrorBoundary label="request" resetKey={taskId}>
        {task ? (
          task.lifecycle === 'DRAFT' ? (
            <DraftDetail task={task} autoFocusTitle standalone />
          ) : (
            <RequestDetail task={task} standalone />
          )
        ) : (
          <div className="placeholder">Loading…</div>
        )}
      </ErrorBoundary>
    </main>
  );
}
