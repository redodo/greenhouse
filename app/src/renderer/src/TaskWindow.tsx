import React, { useEffect, useState } from 'react';
import type { Task } from './env';
import TaskDetail from './TaskDetail';

// Standalone popout window showing a single request (no sidebar) — opened via
// ctrl/cmd-click on a request. Subscribes to updates for just this task.
export default function TaskWindow({ taskId }: { taskId: string }): React.ReactElement {
  const [task, setTask] = useState<Task | null>(null);

  useEffect(() => {
    window.api.getTask(taskId).then((t) => setTask(t ?? null));
    return window.api.onEvent(({ name, data }) => {
      if (name === 'task:updated' && data.id === taskId) setTask(data as Task);
      else if (name === 'task:deleted' && data.taskId === taskId) window.close();
    });
  }, [taskId]);

  useEffect(() => {
    if (task) document.title = task.title;
  }, [task?.title]);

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
        <TaskDetail task={task} />
      ) : (
        <div className="placeholder">Loading…</div>
      )}
    </main>
  );
}
