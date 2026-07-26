import type { Task, TaskUsage } from './env';

// Fold a 'task:usage' event into a task row we already hold. The orchestrator
// sends a running turn's live token/cost counters as their own small event, at
// most a few times a second, instead of re-sending the whole task row per
// assistant message (its `emitUsage` — the row carries the request's inline
// screenshots), so this patches the counters onto the row rather than replacing
// it. A row we don't have yet is nobody's to patch: whatever loads it next
// carries the current totals anyway.
export function withUsage(task: Task, usage: TaskUsage): Task {
  const { taskId: _taskId, ...counters } = usage;
  return { ...task, ...counters };
}
