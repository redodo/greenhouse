import type { Task, TaskUpdate } from './env';

// The task-row fields a `task:updated` withholds while they haven't changed (the
// orchestrator's BULK_TASK_FIELDS): the human's request — pasted screenshots and
// all, as inline `data:` URIs — the last ask_human/submit_for_review payload, and
// the activity snapshot taken on Adopt/Merge. Together they're most of a row's
// bytes and none of them move when an agent commits or a lifecycle advances, so
// the event is a *partial* row that we merge into the one we already hold.
export const WITHHELD_TASK_FIELDS = ['request_text', 'pending_payload', 'activity_log'] as const;

// Fold a `task:updated` payload into the row we hold. `null` means this payload
// can't make a complete row on its own and the caller has to refetch instead:
//
//   - we hold no row for that task at all, and the event withheld fields (a
//     task's *first* event carries everything, so this only happens for a task
//     whose stream we joined late — e.g. a window opened mid-life, whose own
//     getTask is already in flight and is the newer answer anyway);
//   - a withheld field's revision doesn't match the one our copy came from,
//     i.e. we missed the event that carried its new value.
//
// A row that came from getTask/listTasks has no `bulk_rev` yet — nothing has
// accumulated on it that could be stale, since the fetch is newer than any event
// we can still receive for it — so an unknown revision merges as-is and takes
// the stamp of the event that told us about it.
export function mergeTaskUpdate(prev: Task | null | undefined, patch: TaskUpdate): Task | null {
  // No stamp: a payload that withheld nothing, i.e. a whole row. It stands on
  // its own whether or not we hold one.
  if (!patch.bulk_rev) return prev ? { ...prev, ...patch } : (patch as Task);
  for (const f of WITHHELD_TASK_FIELDS) {
    if (f in patch) continue;
    if (!prev) return null;
    const held = prev.bulk_rev?.[f];
    if (held !== undefined && held !== patch.bulk_rev?.[f]) return null;
  }
  return prev ? { ...prev, ...patch } : (patch as Task);
}
