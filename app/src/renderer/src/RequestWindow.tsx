import React, { useEffect, useState } from 'react';
import type { Task, TaskUsage } from './env';
import RequestDetail from './RequestDetail';
import { withUsage } from './task-usage';
import DraftDetail from './DraftDetail';

// Standalone popout window showing a single request (no sidebar) — opened via
// ctrl/cmd-click on a request. Subscribes to updates for just this task. A
// DRAFT task shows the same in-pane compose form as the main window; once it's
// started (Submit request) it flips lifecycle and this re-renders as RequestDetail,
// and Cancel/Delete emits task:deleted which closes the window below.
export default function RequestWindow({ taskId }: { taskId: string }): React.ReactElement {
  const [task, setTask] = useState<Task | null>(null);

  useEffect(() => {
    window.api.getTask(taskId).then((t) => setTask(t ?? null));
    return window.api.onEvent(({ name, data }) => {
      if (name === 'task:updated' && data.id === taskId) setTask(data as Task);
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
      {task ? (
        task.lifecycle === 'DRAFT' ? (
          <DraftDetail task={task} autoFocusTitle standalone />
        ) : (
          <RequestDetail task={task} standalone />
        )
      ) : (
        <div className="placeholder">Loading…</div>
      )}
    </main>
  );
}
