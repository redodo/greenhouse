// Shared fixtures for the renderer tests — and for the capture harnesses under
// app/scripts/, which mount the same components against the same shapes.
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
import type {
  AppSettings,
  Comment,
  Commit,
  Config,
  DiffFile,
  LineMap,
  Message,
  Project,
  Review,
  Task,
  TaskSuggestion,
  Thread,
} from './env';
import type { ReviewMeta } from './ReviewView';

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
    is_waiting_on_user: 0,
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
    container: 'greenhouse-t1',
    pending_payload: null,
    error: null,
    context_dirs: null,
    model: null,
    resolved_model: null,
    effort: null,
    advisor: null,
    account_id: null,
    draft_saved: 0,
    paused: 0,
    unread: 0,
    adopted_branch: null,
    abandoned_from: null,
    conversation_scroll_top: null,
    commits_scroll_top: null,
    checks_scroll_top: null,
    files_scroll_top: null,
    created_at: 0,
    updated_at: 0,
    ...overrides,
  };
}

// A *task* review: `Review.task` is nullable now that a GitHub PR is also a review
// source, but every fixture here is a request's own work, so the return type keeps
// it non-null — that's what lets these feed the surfaces that need a task (the
// Checks tab) without a cast at each call site.
export function makeReview(overrides: Partial<Review> = {}): Review & { task: Task } {
  const review: Review = {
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
    viewedHunks: {},
    checks: [],
    checksConfigured: false,
    baseRemote: null,
    ...overrides,
  };
  return { ...review, task: review.task ?? makeTask() };
}

// A review of exactly these files, the shape every diff test wants.
export function makeReviewOf(
  files: DiffFile[],
  overrides: Partial<Review> = {},
): Review & { task: Task } {
  return makeReview({ diff: { files }, ...overrides });
}

// The `headLineMap` answer for a diff whose lines are already the tree's, which
// is what any test not *about* commit-by-commit line drift wants from it: the
// file under its own name, every line where it is (tree-lines.ts). A commit
// view leaves the peek and hover gestures inert until this resolves, so a test
// that renders one has to answer it.
export async function stubLineMap(_source: unknown, file: string): Promise<LineMap> {
  return { path: file, segments: [{ from: 1, to: null, delta: 0 }] };
}

export function makeFile(overrides: Partial<DiffFile> = {}): DiffFile {
  return {
    path: 'src/foo.ts',
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 1,
        oldCount: 1,
        newStart: 1,
        newCount: 1,
        header: 'fn demo',
        lines: [{ type: 'context', oldNo: 1, newNo: 1, text: 'const a = 1;' }],
      },
    ],
    ...overrides,
  };
}

export function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: 'th1',
    anchor_commit: 'deadbeef',
    anchor_file: 'src/foo.ts',
    anchor_side: 'RIGHT',
    anchor_line: 1,
    anchor_start_line: null,
    display_line: 1,
    display_file: null,
    status: 'open',
    agent_action: null,
    submitted: 1,
    comments: [],
    suggestions: [],
    ...overrides,
  };
}

export function makeComment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: 'c1',
    author: 'human',
    body: 'please rename this',
    linked_commits: null,
    created_at: 0,
    ...overrides,
  };
}

export function makeCommit(overrides: Partial<Commit> = {}): Commit {
  return {
    sha: 'deadbeef',
    shortSha: 'deadbee',
    subject: 'app: do a thing',
    author: 'agent',
    date: 'today',
    body: '',
    ...overrides,
  };
}

export function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'm1',
    task_id: 't1',
    author: 'agent',
    kind: 'reply',
    body: 'hello',
    payload: null,
    turn_id: null,
    created_at: 0,
    ...overrides,
  };
}

// A general (turn-linked) task suggestion, as suggest_task stores it.
export function makeSuggestion(overrides: Partial<TaskSuggestion> = {}): TaskSuggestion {
  return {
    id: 's1',
    task_id: 't1',
    turn_id: 'turn1',
    comment_id: null,
    title: 'Add rate limiting',
    request_text: 'The login endpoint should be rate-limited per IP.',
    base_branch: 'main',
    created_task_id: null,
    dismissed: 0,
    created_at: 0,
    ...overrides,
  };
}

// The *derived* review meta RequestDetail gets back from ReviewView (counts +
// threads for the tabs and badges), not the `Review` the API returns.
export function makeReviewMeta(overrides: Partial<ReviewMeta> = {}): ReviewMeta {
  return {
    commits: 1,
    commitShas: ['deadbeef'],
    files: 1,
    additions: 1,
    deletions: 0,
    pending: 0,
    threads: [],
    threadCode: {},
    diffError: null,
    ...overrides,
  };
}

export function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    name: 'greenhouse',
    host_gitdir: '/home/you/greenhouse/.git',
    last_used_branch: null,
    context_dirs: null,
    list_scroll: null,
    last_selected_task_id: null,
    codebase_expanded_dirs: null,
    codebase_active_file: null,
    codebase_scroll_top: null,
    codebase_revision: null,
    codebase_metric: null,
    sort_order: 0,
    memories_enabled: 0,
    request_query_enabled: 1,
    github_prs_enabled: 1,
    last_selected_pr: null,
    pr_list_scroll: null,
    last_selected_page: null,
    icon: null, // the disc of initials; pass an emoji or an attachment:// URL for the other two
    // On GitHub by default, so the GitHub PRs page is exercised by the fixture the
    // way a real project would have it; pass `github: null` for the other case.
    github: { host: 'github.com', owner: 'you', repo: 'greenhouse', slug: 'github.com/you/greenhouse' },
    created_at: 0,
    updated_at: 0,
    ...overrides,
  };
}

// Every string setting defaults to '' and every flag to false — i.e. "unset",
// which is what the renderer's `settings.x || fallback` reads see when a stub
// leaves a field out. Spelling them satisfies the type without any setting
// quietly acquiring a value the component then acts on.
export function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    baseDir: '',
    // The two settings that are never empty in a real install (the pickers offer
    // no "default" entry to leave them on) — orchestrator/src/settings.ts.
    model: 'opus',
    effort: 'medium',
    maxConcurrent: '',
    agentCpus: '',
    agentMemoryGib: '',
    gpuDevices: '',
    agentDisplay: false,
    agentDesktop: false,
    previewIdleTimeoutSec: '',
    containerIdleTimeoutSec: '',
    lspIdleTimeoutSec: '',
    liveRevisionImageTimeoutSec: '',
    desktopSoundLatencyMs: '',
    additionalPrompt: '',
    diffLayout: '',
    loadingIndicator: '',
    theme: '',
    themePalette: null,
    mode: '',
    animateProjectIcon: false,
    mainFont: '',
    monoFont: '',
    terminalCommand: '',
    editorCommand: '',
    monoLigatures: false,
    soundNewRequest: '',
    soundNewRequestEnabled: false,
    soundReadyForReview: '',
    soundReadyForReviewEnabled: false,
    soundNewComment: '',
    soundNewCommentEnabled: false,
    soundWidgetScreenshot: '',
    soundWidgetScreenshotEnabled: false,
    narrationEnabled: false,
    narrationVoice: '',
    narrationSpeed: 0,
    narrationVolume: 0.8,
    devMode: false,
    apiEnabled: false,
    heapSnapshotOnOom: false,
    claudeAutoUpdate: false,
    lastProjectId: '',
    ...overrides,
  };
}

// `settings` is a *partial* here, unlike the rest: every caller wants to pin the
// one or two settings its component reads and let makeSettings fill the others
// in with "unset", which is what a plain Partial<Config> can't express (it makes
// the key optional, not its contents).
export function makeConfig(
  overrides: Partial<Omit<Config, 'settings'>> & { settings?: Partial<AppSettings> } = {},
): Config {
  const models = overrides.models ?? [];
  const efforts = overrides.efforts ?? [];
  // Derive the per-vendor `agents` table from the flat lists when a test doesn't
  // set it, so a test that only overrides `models`/`efforts` still sees them in
  // the form's (Claude) dropdowns.
  const defaultEffort = efforts.includes('medium') ? 'medium' : (efforts[0] ?? 'medium');
  const agents = overrides.agents ?? {
    claude: { models: models.map((id) => ({ id, label: id, efforts, defaultEffort })) },
    codex: { models: [] },
  };
  return {
    models,
    efforts,
    agents,
    defaultMaxConcurrent: 1,
    hostCpuCount: 8,
    hostMemoryGib: 32,
    defaultPreviewIdleTimeoutSec: 0,
    defaultContainerIdleTimeoutSec: 0,
    defaultLspIdleTimeoutSec: 0,
    defaultLiveRevisionImageTimeoutSec: 0,
    defaultDesktopSoundLatencyMs: 0,
    apiSocket: '/home/human/.greenhouse/api.sock',
    accounts: [],
    ...overrides,
    settings: makeSettings(overrides.settings),
  };
}
