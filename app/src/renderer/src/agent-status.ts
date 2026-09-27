import type { Task } from './env';

export type AgentStatus = { label: string; spin: boolean };

// While run_state='running', `phase` narrates what the turn is *actually* doing
// before the agent is engaged; null means it is.
const PHASE_LABELS: Record<string, string> = {
  building_image: 'Building podman container…',
  launching: 'Launching agent…',
};

// Terminal/resting lifecycles that name themselves once nothing is running and
// nobody is being waited on. Anything not listed here reads as 'Idle'.
const LIFECYCLE_LABELS: Record<string, string> = {
  AWAITING_REVIEW: 'Awaiting review',
  ADOPTED: 'Adopted',
  MERGED: 'Merged',
  FAILED: 'Failed',
};

// The activity box's title: the one thing this task is doing (or waiting on)
// right now, in precedence order — an explicit pause outranks whatever the
// scheduler last recorded, a live turn outranks any resting lifecycle, and
// being blocked on the rate limit or on the human outranks the lifecycle the
// task is nominally sitting in (a task waiting for your answer is still
// WORKING; a resubmitted one is AWAITING_REVIEW while it waits on you).
export function agentStatus(task: Task): AgentStatus {
  if (task.paused) return { label: 'Agent is paused', spin: false };
  if (task.run_state === 'running') {
    return { label: (task.phase && PHASE_LABELS[task.phase]) || 'Agent is working…', spin: true };
  }
  if (task.run_state === 'blocked') return { label: 'Rate-limited — waiting', spin: false };
  if (task.is_waiting_on_user === 1) return { label: 'Waiting for your answer', spin: false };
  return { label: LIFECYCLE_LABELS[task.lifecycle] ?? 'Idle', spin: false };
}

// Is this task's turn waiting on a `podman build` right now — i.e. is the status
// above the 'building_image' one? Same precedence as agentStatus, so a task the
// human paused reads as paused rather than as building.
export function buildingImage(task: Task): boolean {
  return !task.paused && task.run_state === 'running' && task.phase === 'building_image';
}
