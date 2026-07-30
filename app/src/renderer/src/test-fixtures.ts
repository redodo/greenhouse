// Shared fixtures for the renderer tests.
//
// The point of these living in one place and being typed *without* an `as Task` /
// `as Review` assertion: a column added to `Task` (or a field to `Review`) fails
// to compile here, once, loudly — instead of every test's own literal drifting
// out of sync with the type in silence. That drift is real: five `Review`
// fixtures sat missing `baseRemote` because `as Task` next door had trained the
// files to tolerate it, and Vitest transpiles without typechecking so nothing
// complained.
//
// Fixtures that are deliberately *partial* — a bare row that stands in for what
// one event put on the wire — stay where they are; they mean something narrower
// than "a task".
import type { DiffFile, Review, Task } from './env';

export function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'demo',
    request_text: 'do a thing',
    base_branch: 'main',
    tip: null,
    project_id: 'p1',
    lifecycle: 'AWAITING_REVIEW',
    run_state: 'idle',
    phase: null,
    waiting_for: null,
    mergeability: 'CLEAN',
    tokens_used: 0,
    cache_read_tokens: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_tokens: 0,
    context_tokens: 0,
    cost_usd: 0,
    current_turn_tokens_used: null,
    current_turn_cache_read_tokens: null,
    current_turn_input_tokens: null,
    current_turn_output_tokens: null,
    current_turn_cache_creation_tokens: null,
    current_turn_cost_usd: null,
    head_commit: 'deadbeef',
    pending_payload: null,
    error: null,
    context_dirs: null,
    model: null,
    effort: null,
    account_id: null,
    draft_saved: 0,
    paused: 0,
    unread: 0,
    adopted_branch: null,
    scroll_top: null,
    created_at: 0,
    updated_at: 0,
    ...overrides,
  };
}

export function makeReview(overrides: Partial<Review> = {}): Review {
  return {
    task: makeTask(),
    diff: { files: [] },
    diffError: null,
    threads: [],
    commits: [],
    mergeability: 'CLEAN',
    headCommit: 'deadbeef',
    adopted: false,
    adoptedBranch: null,
    viewedFiles: {},
    checks: [],
    checksConfigured: false,
    baseRemote: null,
    ...overrides,
  };
}

// A review of exactly these files, the shape every diff test wants.
export function makeReviewOf(files: DiffFile[], overrides: Partial<Review> = {}): Review {
  return makeReview({ diff: { files }, ...overrides });
}
