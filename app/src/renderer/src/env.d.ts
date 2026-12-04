export {};

// Where a review reads its code from — defined next to the sheet vocabulary that
// shares it (sheets.tsx), re-exported through the type surface every component
// already imports from here.
import type { LspSource, ReviewSource } from './sheets';
import type { TwoTone } from './two-tone';
export type { LspSource, ReviewSource };

export type TokenStatus = {
  present: boolean;
  validPrefix?: boolean;
  prefix?: string;
  length?: number;
  savedAt?: number;
};

// One host tool the welcome screen reports on — the app's mirror of
// orchestrator/src/prerequisites.ts's `Prerequisite`.
export type Prerequisite = {
  id: string;
  label: string;
  required: boolean;
  state: 'ok' | 'unconfigured' | 'missing';
  detail: string;
  hint: string;
};

// One subscription usage-limit bucket (5h session / weekly / per-model weekly) —
// see orchestrator/src/claude-usage.ts. null when the underlying data isn't
// available (no matching bucket in the response, or the endpoint hasn't
// been fetched yet).
export type UsageBucket = { utilization: number; resetsAt: number | null };
// The weekly window scoped to a single model (today: Fable) rather than to
// everything, carrying the model's name as the endpoint reports it — null on a
// plan that has no such limit.
export type ScopedUsageBucket = UsageBucket & { label: string };
export type UsageStatus = {
  fetchedAt: number | null;
  session: UsageBucket | null;
  week: UsageBucket | null;
  weekScoped: ScopedUsageBucket | null;
  error: string | null;
};
// One configured account's limits. The orchestrator answers with one of these
// per usage account (a Claude full login, or a Codex login), several when the
// human has more than one, which UsageBars.tsx shows side by side. `accountId`
// is null (and the label empty) for the placeholder entry that carries the "no
// account configured" error. `vendor` says which CLI it is for.
export type AccountUsage = UsageStatus & { accountId: string | null; label: string; vendor?: 'claude' | 'codex' };

// Claude Code CLI version freshness (installed-in-sandbox-image vs. npm's
// `latest`) — see orchestrator/src/claude-version.ts. installed/latest are
// null when that data isn't available yet (image not built, registry
// unreachable, see `error`). `updating` is true while the orchestrator is
// rebuilding the image onto a newer version, whether the Update button or the
// automatic update asked for it.
export type ClaudeUpdateStatus = {
  installed: string | null;
  latest: string | null;
  updateAvailable: boolean;
  updating: boolean;
  error: string | null;
  fetchedAt: number | null;
};

// One container this install has running or paused right now. See
// orchestrator/src/containers.ts: `kind` and the ids are podman labels every
// container Greenhouse creates is given, and a container without them is not
// ours and is not listed.
export type RunningContainer = {
  name: string;
  kind: 'agent' | 'lsp' | 'live-revision' | 'live-view' | 'demo';
  // What it is for in the human's words: a request's title, a revision, '#12'.
  // Null when this install no longer holds the row behind it.
  label: string | null;
  // The project it belongs to, for the disc the overview draws beside it. Absent
  // for a container whose project cannot be worked out (a live demo, which is an
  // attachment rather than a revision of anything).
  projectId?: string;
  // podman's own state ('running', 'paused') and status line ('Up 4 minutes').
  state: string;
  status: string;
  image: string;
  startedAt: number | null;
};

// One subscription, with no raw credentials. Claude 'login' accounts run
// requests and fetch usage; 'codex' accounts run Codex. Legacy 'setup-token'
// accounts are displayed only so they can be removed.
// `defaultModel`/`defaultEffort` are what the request form
// pre-fills for that account's vendor (null = the vendor's own default).
export type Account = {
  id: string;
  label: string;
  type: 'setup-token' | 'login' | 'codex';
  // The CLI it runs. Optional so a list from an older server (before Codex)
  // reads as Claude via the `?? 'claude'` fallback in accounts.ts.
  vendor?: 'claude' | 'codex';
  // The account a request runs under when it names none, the human's pick, else
  // the first runnable one. Never true for a legacy setup-token account.
  isDefault: boolean;
  present: boolean;
  validPrefix?: boolean;
  prefix?: string;
  length?: number;
  scopes?: string[];
  planType?: string | null;
  defaultModel?: string | null;
  defaultEffort?: string | null;
  savedAt?: number;
};

// One model choice offered for a vendor: the id the request runs under, the
// label shown, the effort ladder it accepts and its own default effort.
export type ModelChoice = { id: string; label: string; efforts: string[]; defaultEffort: string };

export type DiffLine = {
  type: 'context' | 'add' | 'del';
  oldNo: number | null;
  newNo: number | null;
  text: string;
  // Set when this is the last line of its side and that side's file has no
  // trailing newline (git's '\ No newline at end of file' marker). Drives the
  // small end-of-file indicator in the diff view.
  noNewline?: boolean;
};
export type DiffHunk = {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  header: string;
  lines: DiffLine[];
};
export type DiffFile = {
  path: string;
  oldPath: string | null;
  status: string;
  hunks: DiffHunk[];
};
// One LSP result location, repo-relative, with a one-line preview from the clone.
export type LspLocation = {
  path: string;
  line: number; // 1-based
  character: number; // 0-based
  preview: string;
};
// What a lookup is doing right now, pushed as an `lsp:status` orchestrator event
// tagged with the `queryId` the renderer passed in. Lets the peek sheet open
// instantly and narrate a slow start (cold container, cold index, a retry after
// a failure) instead of showing one undifferentiated spinner.
export type LspStatus = {
  queryId: string;
  phase:
    | 'starting'
    | 'image'
    | 'container'
    | 'container-retry'
    | 'server'
    | 'server-retry'
    | 'indexing'
    | 'query'
    | 'retry';
  attempt?: number;
  error?: string;
  // The tail of the image build this lookup is waiting on ('image'), as newline-
  // separated lines, re-sent whole as it grows (LspManager#_imageLog). Present
  // only while a build is actually running, so the sheet shows the log box for
  // exactly as long as there is a build to watch.
  log?: string;
};
// A peek lookup's answer (orchestrator/src/lsp.ts LspManager#query), tagged so
// each case carries only its own fields — no reading a location off a failure, or
// a reason off a hit.
export type LspResult =
  | {
      status: 'ok';
      kind: 'definition' | 'references' | 'hover';
      hover?: string | null;
      locations?: LspLocation[];
      // Why a hit has no locations, in the language server's own words: its error
      // on an import a definition dead-ended at (LspManager#_queryOnce). Shown in
      // place of "No definition found".
      note?: string;
    }
  // The lookup never ran: this project configures no language server for that
  // file type. Conclusive, not a failure — and what to tell the reviewer about it
  // is the UI's business (LspSetupHelp in lsp-peek.tsx), which needs only the
  // extension.
  | { status: 'no-server'; ext: string }
  // A lookup that should have worked didn't (server died, file unreadable, image
  // build failed); `reason` is the whole of what we know.
  | { status: 'error'; reason: string };
export type Comment = {
  id: string;
  author: 'human' | 'agent';
  body: string;
  linked_commits: string | null;
  created_at: number;
};
export type Thread = {
  id: string;
  anchor_commit: string;
  // The anchor coarsens as its trailing fields go null (review-view.md §2):
  // a line-level thread has both, a file-level one has anchor_line null, a
  // commit-level one has anchor_file null too.
  anchor_file: string | null;
  anchor_side: string;
  anchor_line: number | null;
  anchor_start_line: number | null; // range comments: first line (null = single-line)
  display_line: number | null;
  display_file: string | null; // file-level threads follow a rename; null = anchor path still holds
  status: 'open' | 'resolved' | 'outdated';
  agent_action: string | null;
  submitted: number;
  comments: Comment[];
  // Follow-up requests the agent suggested in response to this comment
  // (suggest_task, mcp-contract.md §4.3b) — usually 0 or 1, but the agent can
  // suggest_task the same comment_id more than once across review rounds.
  // Joined in server-side.
  suggestions: TaskSuggestion[];
};
// One turn of a side-question chat (design/review-view.md §7).
export type SideMessage = {
  id: string;
  author: 'human' | 'agent';
  body: string;
  turn_id: string | null;
  created_at: number;
};
// A reviewer's side question about a selected span of code, plus its chat.
// Anchored to (file, start_line, end_line) — re-selecting the same lines
// reopens this same conversation rather than forking a new one.
export type SideQuestion = {
  id: string;
  task_id: string;
  file: string;
  start_line: number;
  end_line: number;
  snippet: string;
  head_commit: string | null;
  created_at: number;
  updated_at: number;
  messages: SideMessage[];
};
export type Commit = {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  date: string;
  body?: string;
};
export type CheckStatus = 'pending' | 'running' | 'passed' | 'failed' | 'error';
export type CheckRun = {
  id: string;
  name: string;
  command: string;
  status: CheckStatus;
  exitCode: number | null;
  output: string | null;
  headCommit: string | null;
  startedAt: number | null;
  finishedAt: number | null;
};
export type Review = {
  // Set only for a GitHub PR review — its metadata, since there is no task row to
  // carry a title/author/state.
  pr?: PullRequest | null;
  // Null for a review that isn't a request's own work — a GitHub PR, which has no
  // task, no threads, no checks and no mergeability by construction. The surfaces
  // that need one (the Checks tab, the merge/adopt actions) are the ones a PR
  // review doesn't render.
  task: Task | null;
  diff: { files: DiffFile[] };
  diffError: string | null;
  threads: Thread[];
  commits: Commit[];
  mergeability: string;
  headCommit: string | null;
  adopted: boolean;
  adoptedBranch: string | null;
  viewedFiles: Record<string, string>;
  // Hunks marked viewed, per file: a hash of each hunk's own lines
  // (ReviewView's `hunkHashes`). Independent of viewedFiles.
  viewedHunks: Record<string, string[]>;
  checks: CheckRun[];
  checksConfigured: boolean;
  // Remote the base branch lives on (`origin` for a base like `origin/main`),
  // or null when the base is a local branch — a Refresh then fetches nothing.
  baseRemote: string | null;
};
export type DiffResult = { ref: string; files: DiffFile[]; error?: string };

// Mirrors orchestrator/src/git.ts's LineSegment/LineMap: where the lines of a
// file as some commit numbered them sit in the tree the review's code gestures
// resolve against. One entry per run of lines the commits in between left
// alone, `to: null` on the run that reaches the end of the file; a line in no
// run at all was rewritten and has no counterpart there. `path: null` says the
// file itself is not in that tree.
export type LineSegment = { from: number; to: number | null; delta: number };
export type LineMap = { path: string | null; segments: LineSegment[] };
export type ActivityItem = {
  kind: 'text' | 'tool' | 'result' | 'done';
  tool?: string;
  text: string;
  error?: boolean;
  ts?: number;
  turn?: string; // the turn that produced it (groups activity under the agent's reply)
  // A picture the agent *looked at* — a visual image read, whose bytes the
  // orchestrator kept in the request's own workspace
  // (`attachment://act/<taskId>/<hash>.<ext>`, activity.ts + attachments.ts),
  // taken out of the agent CLI's stream where it carries them, or copied out of
  // the container where the CLI reports only the path. So it lasts as long as
  // the request does and no longer. Set on the read's result
  // step as it arrives; the feed then folds it onto the `Read` step's path,
  // which is where it's shown (ActivityPane's mergeImageReads).
  image?: string;
};

// One entry in the task's linear conversation (Conversation tab).
export type Message = {
  id: string;
  task_id: string;
  author: 'human' | 'agent';
  kind:
    | 'request'
    | 'answer'
    | 'review'
    | 'rebase'
    | 'questions'
    | 'reply'
    | 'submission'
    | 'commits'
    | 'integration';
  body: string;
  payload: string | null; // JSON extras: questions, threadIds, commits…
  turn_id: string | null; // agent messages: the turn whose activity prepared this reply
  created_at: number;
};

// A follow-up request the agent proposed (suggest_task) but did not create —
// filing it is always the human's call (mcp-contract.md §4.3b). Renders as a
// button pre-filling the New request compose form; once created_task_id is
// set, the same card becomes a link to it instead. dismissed means the human
// declined it instead — reversible, unlike created_task_id.
export type TaskSuggestion = {
  id: string;
  task_id: string;
  turn_id: string | null;
  comment_id: string | null; // a thread id, or null for a general (turn-linked) suggestion
  title: string;
  request_text: string;
  base_branch: string;
  created_task_id: string | null;
  dismissed: number;
  created_at: number;
};

// One resolved request reference (mcp-contract.md §4.7): what a request id or an
// integrated commit sha written in a message resolves to, and what its hover peek
// shows. `commit` is the full sha when the token was one, `matched` says which of
// the two it was.
export type RequestRef = {
  id: string;
  title: string;
  status: string; // lifecycle
  base: string;
  branch: string | null; // where it was integrated, or null
  project: string;
  created: number;
  updated: number;
  excerpt: string; // the ask itself, screenshots stripped
  matched: 'id' | 'commit';
  commit?: string;
};

export type Project = {
  id: string;
  name: string;
  host_gitdir: string;
  last_used_branch: string | null;
  context_dirs: string | null; // JSON array of default extra context dirs new requests inherit
  list_scroll: number | null; // request-list scrollTop, restored across restarts
  last_selected_task_id: string | null; // last request open in this project
  codebase_expanded_dirs: string | null; // JSON array of expanded dir paths, Codebase tab tree
  codebase_active_file: string | null; // last file selected in the Codebase tab
  codebase_scroll_top: number | null; // codebase file viewer scrollTop, restored across restarts
  codebase_revision: string | null; // Codebase tab's selected revision (branch/commit); null/@worktree = working tree
  codebase_metric: string | null; // Codebase tab's selected tree statistic (codebase-metrics.ts MetricId); null = code lines
  sort_order: number; // nav-rail position, manually reorderable (Ctrl-Shift-K/J, Ctrl-PageUp/PageDown)
  memories_enabled: number; // 0/1 — Claude Code auto-memory persisted across this project's tasks
  request_query_enabled: number; // 0/1 — agents may look up this project's other requests (find_requests)
  github_prs_enabled: number; // 0/1 — show the GitHub PRs page (ANDed with `github` below)
  last_selected_pr: number | null; // last PR open in this project
  pr_list_scroll: number | null; // PR-list scrollTop, restored across restarts
  last_selected_page: string | null; // page this project's tab strip was last on (App.tsx PROJECT_PAGES key); null = never visited -> Requests
  icon: string | null; // nav-rail icon (project-icon.tsx): an emoji glyph, or an attachment:// URL for a picked image; null = initials
  // The project's repo as a GitHub repo, parsed from `remote.origin.url`, or null
  // when it isn't on GitHub — computed per read rather than stored, and what
  // decides whether the GitHub PRs page exists at all.
  github: { host: string; owner: string; repo: string; slug: string } | null;
  created_at: number;
  updated_at: number;
};

export type ProjectMemory = {
  file: string;
  name: string;
  description: string | null;
  size: number;
  modified: number;
};

// One file of a project's developer-local `.greenhouse/` overlay — the
// uncommitted counterpart of what the repo commits (design/configuration.md §1's
// "Project — developer" scope). `local` is the override this install holds, if
// any; `committed` says whether the repo carries one at HEAD, so the UI can name
// which layer is currently winning.
// One GitHub pull request, as `gh pr list` reports it and the PR page renders
// it. `state` folds `isDraft` in, because the
// list's sections are Draft > Open > Merged > Closed and GitHub reports a draft as
// `OPEN` + a separate boolean. `createdAt` is when the PR was *opened* — the
// timestamp the row shows, and what the list is sorted by.
export type PullRequest = {
  number: number;
  title: string;
  state: 'DRAFT' | 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  createdAt: number;
  updatedAt: number;
  url: string | null;
  author: string | null;
  headRefName: string | null;
  headRefOid: string | null;
  baseRefName: string | null;
  baseRefOid: string | null;
  isCrossRepository: boolean;
  additions: number;
  deletions: number;
  changedFiles: number;
};

// A page of them. `enabled` false means the project has no GitHub remote or the
// toggle is off (the page isn't offered); `error` is `gh`'s own words, and can
// arrive alongside a cached `prs` list rather than instead of it. `stale` marks an
// answer served from cache while a refresh runs. `hasMore` says the newest-first
// page came back full, so a bigger `limit` would reach further back — open and
// draft PRs are always all there, whatever the limit.
export type PrList = {
  prs: PullRequest[];
  limit: number;
  enabled: boolean;
  error?: string | null;
  hasMore?: boolean;
  stale?: boolean;
};

// One `.greenhouse/` surface the developer-local overlay can hold. All of them are
// single files except `live-revision/`, which is a directory of siblings (its
// Containerfile plus whatever that copies into the image) and so reports the files
// it holds rather than a size — design/live-revision-spike.md §2.1.
export type ProjectConfigFile = {
  name: string;
  kind: 'file' | 'dir';
  local: { size: number; modified: number } | { files: string[] } | null;
  committed: boolean;
};

// What the launcher can be *of* (design/live-revision-spike.md §5.1) — the two
// review sources and the Codebase tab's selected revision, which are revisions of
// the repo, plus a live **demo**, which is an archive an agent attached to a
// message (design/live-preview.md). Its own union rather than `LspSource`
// (sheets.tsx), which is the revision kinds answering a different question; this
// one is mirrored in the preload and in the orchestrator's
// LIVE_REVISION_SOURCE_KINDS.
export type LiveRevisionSource =
  | { kind: 'task'; taskId: string }
  | { kind: 'pr'; projectId: string; number: number }
  | { kind: 'codebase'; projectId: string; revision: string | null }
  | { kind: 'demo'; url: string; label?: string };

// Where a Live Revision is between the press and the frame. `building` is the long
// one (a first build is minutes, an unchanged revision is under a second), and the
// only one with a log worth showing. `exited` is only reached by a program that
// runs on the desktop (`display`), when the human quits it.
export type LiveRevisionPhase = 'idle' | 'building' | 'starting' | 'live' | 'exited' | 'error';

export type LiveRevisionStatus = {
  key: string;
  available: boolean;
  /** The Containerfile came from the human's local configuration, not the repo. */
  local?: boolean;
  revision?: string;
  /** Why it can't be launched — what the disabled button's tooltip says. */
  reason: string | null;
  phase: LiveRevisionPhase;
  url?: string | null;
  log?: string;
  error?: string | null;
  /** The image is labelled to run on the human's desktop rather than be served at `url`. */
  display?: boolean;
};

// A request's live view (orchestrator/src/live-view.ts): the project's dev
// command run in the request's container, as a window on the desktop
// (`kind: 'wayland'`) or a page at `url` (`kind: 'web'`).
export type LiveViewStatus = {
  taskId: string;
  phase: 'idle' | 'preparing' | 'live' | 'error';
  kind: 'wayland' | 'web' | null;
  url: string | null;
  error: string | null;
};

export type LiveViewAvailability = LiveViewStatus & {
  available: boolean;
  /** Why it can't be opened: what the disabled button's tooltip says. */
  reason: string | null;
  /** live-view.json came from the human's local configuration, not the repo. */
  local: boolean;
};

// One request the title bar's search box found (orchestrator/src/request-search.ts
// SearchResult): its id, the message text that matched when its title did not,
// and where the query's words are in the title and in that text, as [start, end)
// offsets for the row to highlight.
export type RequestSearchHit = {
  id: string;
  snippet?: string;
  titleMarks: [number, number][];
  snippetMarks?: [number, number][];
};

export type Task = {
  id: string;
  title: string;
  // Only present on a DRAFT — the one lifecycle whose surface (DraftDetail) shows
  // the raw request. Everywhere else it's the first message of the conversation
  // instead, and the orchestrator keeps this column (pasted screenshots as inline
  // `data:` URIs, so the fattest thing on the row) out of the rows it hands us —
  // see appTaskRow in orchestrator.ts.
  request_text?: string;
  base_branch: string; // merge target: diff base, mergeability, rebase target
  tip: string | null; // optional fork point (existing work to rework); null = fork off base_branch
  project_id: string;
  lifecycle: string;
  run_state: string;
  phase: string | null; // sub-status while run_state='running': building_image|launching|null (agent engaged)
  is_waiting_on_user: number; // 1 while an ask_human question waits for the human's answer
  mergeability: string;
  tokens_used: number;
  cache_read_tokens: number; // cumulative cache_read_input_tokens across turns; not included in tokens_used
  input_tokens: number; // cumulative raw input_tokens across turns
  output_tokens: number; // cumulative raw output_tokens across turns
  cache_creation_tokens: number; // cumulative raw cache_creation_input_tokens across turns
  // Not cumulative: how much context the task's Claude Code session is holding
  // right now (its last request's whole prompt, cached parts included). Falls as
  // well as rises — a compaction shrinks it. 0 = no turn has run yet.
  context_tokens: number;
  cost_usd: number;
  current_turn_tokens_used: number | null; // running turn's own usage; null when no turn is running
  current_turn_cache_read_tokens: number | null;
  current_turn_input_tokens: number | null;
  current_turn_output_tokens: number | null;
  current_turn_cache_creation_tokens: number | null;
  current_turn_cost_usd: number | null;
  head_commit: string | null;
  // The task's podman container, while it has one — null before the first turn
  // created it, and gone once the request is integrated (Adopt/Merge destroy it).
  // What the header's Terminal action is gated on.
  container: string | null;
  // Only present on a CLARIFYING task, where it's the legacy fallback for
  // questions asked before the conversation table existed (RequestDetail). Same
  // reasoning as request_text above — see appTaskRow in orchestrator.ts.
  pending_payload?: string | null;
  error: string | null;
  context_dirs: string | null;
  model: string | null;
  // The exact model `model`'s alias resolved to for this task ('claude-opus-5'),
  // as Claude Code reported it (recordModelInfo). Null until the first turn
  // spawns a `claude` process, and on tasks that ran before it was recorded.
  resolved_model: string | null;
  effort: string | null;
  // The model the agent can consult through Claude Code's advisor tool; null =
  // no advisor. Always null on a Codex request.
  advisor: string | null;
  account_id: string | null;
  draft_saved: number; // DRAFT lifecycle only: 1 = kept via "Save draft", 0 = freshly-composed
  paused: number;
  unread: number;
  adopted_branch: string | null;
  // ABANDONED only: the lifecycle Abandon interrupted, which Unabandon restores.
  abandoned_from: string | null;
  // Where each tab of the review pane was left (the scrollTop of the tab's own
  // scroller), restored across restarts: one column per tab (orchestrator db.ts).
  conversation_scroll_top: number | null;
  commits_scroll_top: number | null;
  checks_scroll_top: number | null;
  files_scroll_top: number | null;
  created_at: number;
  updated_at: number;
  // Write count per withheld field, stamped on every 'task:updated' (see
  // TaskUpdate/task-merge.ts). Absent on a row that came straight from
  // getTask/listTasks.
  bulk_rev?: Record<string, number>;
};

// Payload of a 'task:updated' event: a **partial** row. Everything about the
// task except the fields it withheld because they haven't changed since the last
// one — the request with its inline screenshots, the pending ask_human/
// submit_for_review payload: megabytes, re-sent to say
// that `head_commit` moved. Merged into the row we hold rather than replacing it
// (mergeTaskUpdate), and `bulk_rev` is what makes a withheld field checkable.
export type TaskUpdate = Partial<Task> & { id: string; bulk_rev?: Record<string, number> };

// Payload of the throttled 'task:usage' event: the live token/cost counters on
// their own, merged into the task row we already hold. The orchestrator stops
// short of sending the whole row for these because it fires once per assistant
// message and the row carries the request's inline screenshots — see the
// orchestrator's emitUsage.
export type TaskUsage = { taskId: string } & Pick<
  Task,
  | 'tokens_used'
  | 'cache_read_tokens'
  | 'input_tokens'
  | 'output_tokens'
  | 'cache_creation_tokens'
  | 'context_tokens'
  | 'cost_usd'
  | 'current_turn_tokens_used'
  | 'current_turn_cache_read_tokens'
  | 'current_turn_input_tokens'
  | 'current_turn_output_tokens'
  | 'current_turn_cache_creation_tokens'
  | 'current_turn_cost_usd'
>;

// Payload of the throttled 'task:image_build' event: the tail of the `podman
// build` a task's turn is waiting on, as the build prints it (the orchestrator's
// appendImageBuildLog). The whole tail each time, so the box renders whatever
// arrived last; an empty `log` means the build is over.
export type TaskImageBuild = { taskId: string; log: string };

// Payload of the 'task:display' event: the agent display's newest frame while a
// turn runs with Configuration → Agent settings → "Show the agent display" on,
// as a `data:image/jpeg` URL (the orchestrator's agent-display.ts). Sent only
// when the screen changes; null means the screen is blank or the turn is over.
export type TaskDisplay = { taskId: string; frame: string | null };

// Payload of the 'task:display_video' event: one media fragment of the agent
// display's video while someone watches it (watchDisplayVideo), a fragmented
// MP4 with H.264 video and Opus sound, as base64. `stream` is the recording it
// belongs to (each start of one gets a new number), `seq` its number within
// that recording, and `keyframe` whether a player can start at it
// (display-video.tsx).
export type TaskDisplayVideo = { taskId: string; stream: number; seq: number; data: string; keyframe: boolean };

// What a player of the agent display's video needs to start
// (taskDisplayVideo): the recording's stream number (0 when nothing is being
// recorded), its init segment, and the fragments since its last keyframe, as
// base64.
export type DisplayVideoStream = {
  stream: number;
  header: string | null;
  fragments: { seq: number; data: string }[];
};

// Payload of the 'agent:thinking' event: the running turn's model is reasoning
// before its next step, and has thought `tokens` so far on it as the CLI
// estimates it (null from a CLI that reports the phase but not its size).
// `turn` is the turn it belongs to, the stamp an activity item has. Nothing
// persists it, and nothing reports it over: the step it produces is what ends
// it (the orchestrator's runTurn, ActivityPane's useThinking).
export type AgentThinking = { taskId: string; turn: string; tokens: number | null };

export type CodebaseFile = {
  path: string;
  size: number;
  truncated: boolean;
  binary: boolean;
  content: string;
};

// One file's statistics as `scc` reports them (orchestrator/src/scc.ts). Files
// scc doesn't count are absent from the map rather than present with zeroes.
// `complexity` is scc's own keyword-based estimate (no parser); `uloc` is unique
// lines, so `code - uloc` is repetition within the file.
export type FileStats = {
  language: string;
  lines: number;
  code: number;
  comment: number;
  blank: number;
  complexity: number;
  uloc: number;
  bytes: number;
  generated: boolean;
  minified: boolean;
};

export type CodebaseLoc = {
  files: Record<string, FileStats>;
  // Set instead of counts when scc couldn't run at all — it runs in the project's
  // container image, so: podman, that image, or scc itself failed. The sidebar
  // shows this rather than silently dropping every number.
  error?: string;
};

export type CodebaseSearchResult = {
  path: string;
  line: number;
  text: string;
  // Char-index [start, end] spans of the matched substrings within `text`.
  ranges: [number, number][];
};

// A file whose path matches the query, surfaced above the content hits.
export type CodebaseFileMatch = {
  path: string;
  // Char-index [start, end] spans of the query within `path`, for highlighting.
  ranges: [number, number][];
};

export type CodebaseSearchResponse = {
  results: CodebaseSearchResult[];
  // Files whose name/path matches the query — ranked above `results`. Absent on
  // an error/aborted response; treat as empty.
  fileMatches?: CodebaseFileMatch[];
  truncated: boolean;
  // Set instead of results when ripgrep couldn't run (bad regex, rg missing).
  error?: string;
  // Set when this search was superseded by a newer one and its rg was killed;
  // the renderer ignores it (its request id is already stale anyway).
  aborted?: boolean;
};

// Compose-form fields a DRAFT task accepts (autosaved via updateDraft, folded
// in on startDraft). All optional — the form patches only what changed.
export type DraftPatch = {
  title?: string;
  requestText?: string;
  baseBranch?: string;
  tip?: string; // optional fork point; '' clears it (fork off base_branch)
  contextDirs?: string[];
  model?: string;
  effort?: string;
  advisor?: string; // '' = no advisor
  accountId?: string;
  saved?: boolean;
};

// How the orchestrator server died, pushed to every window as `server:exited`
// (app/src/main/orchestrator-client.ts's ServerExit) — see ServerCrashBanner.
export type ServerExit = {
  code: number | null;
  signal: string | null;
  outOfMemory: boolean;
  stderr: string[];
  report: string | null;
  heapSnapshot: string | null;
};

// How this window's previous renderer process died (app/src/main/index.ts's
// RendererCrash), handed to the page main reloaded in its place — see
// RendererCrashBanner.
export type RendererCrash = {
  reason: string;
  exitCode: number;
  description: string;
};

// One voice narration can be set to, as the host reports it — see
// app/src/main/narrate.ts, which owns the curated list these come from.
export type NarrationVoice = {
  id: string; // a piper-voices id, e.g. 'en_GB-alba-medium'
  label: string; // human-readable, e.g. 'Alba (en_GB)'
  bytes: number; // its download, so the picker can say what an entry costs
  installed: boolean; // already on disk, so picking it costs nothing
};

// Whether the host can speak *in one voice* — `voiceId`, the one that was asked
// about — and what it costs to get there. app/src/main/narrate.ts owns every one
// of these states. 'unsupported' is a dead end (no prebuilt Piper for this
// platform), 'error' is retryable.
export type NarrationStatus = {
  state: 'ready' | 'missing' | 'installing' | 'error' | 'unsupported';
  voiceId: string;
  voice: string; // that voice's label
  voices: NarrationVoice[]; // all of them, for the picker
  downloadMb: number; // what reaching 'ready' still costs, for the label that asks for it
  received: number; // bytes so far while 'installing'
  total: number;
  error?: string;
};

export type AppSettings = {
  baseDir: string;
  model: string;
  effort: string;
  maxConcurrent: string;
  // Cores one agent container may use, as podman's `--cpus` figure (fractions
  // allowed). Empty resolves to every core the host has.
  agentCpus: string;
  // GiB one agent container may use, as podman's `--memory` (fractions
  // allowed). Empty resolves to all of the host's memory.
  agentMemoryGib: string;
  // GPUs handed to a request's container and to a Live Revision container, as
  // podman `--device` values separated by commas or whitespace
  // ('nvidia.com/gpu=all', '/dev/dri'). Empty asks for no GPU.
  gpuDevices: string;
  // Run a virtual display in each request's container and show it in the
  // activity box while a turn runs. Off by default.
  agentDisplay: boolean;
  // Run a GNOME desktop with Chromium and Firefox on that display. Only used
  // while agentDisplay is on. Off by default.
  agentDesktop: boolean;
  previewIdleTimeoutSec: string;
  containerIdleTimeoutSec: string;
  lspIdleTimeoutSec: string;
  liveRevisionImageTimeoutSec: string;
  desktopSoundLatencyMs: string;
  additionalPrompt: string;
  diffLayout: string; // 'unified' | 'split'
  loadingIndicator: string;
  // A preset's key from themes.ts, or 'custom' for the palette in themePalette.
  theme: string;
  themePalette: TwoTone | null;
  mode: string; // 'dark' | 'light'
  animateProjectIcon: boolean;
  mainFont: string;
  monoFont: string;
  terminalCommand: string;
  editorCommand: string;
  monoLigatures: boolean;
  // Per-action UI sounds — see sounds.ts's SOUND_ACTIONS, which names these
  // keys; the ids are SoundId values ('bubble', 'ping', …).
  soundNewRequest: string;
  soundNewRequestEnabled: boolean;
  soundReadyForReview: string;
  soundReadyForReviewEnabled: boolean;
  soundNewComment: string;
  soundNewCommentEnabled: boolean;
  soundWidgetScreenshot: string;
  soundWidgetScreenshotEnabled: boolean;
  // Speak the moments an agent hands a turn back, after that moment's sound —
  // see narration.ts. Off by default: it needs a one-time voice download. The
  // voice is a piper-voices id from narrate.ts's curated list, the speed a
  // rate multiplier and the volume a 0–1 slider position the renderer tapers
  // into a gain on the speech alone (narrationGain) — all kept beside the switch
  // rather than folded into it, so switching
  // narration off remembers what it was set to.
  narrationEnabled: boolean;
  narrationVoice: string;
  narrationSpeed: number;
  narrationVolume: number;
  devMode: boolean;
  // Serve the Greenhouse API — the unix socket at Config.apiSocket that another
  // program on this machine can drive this install's requests through
  // (design/greenhouse-api.md). Off by default; the orchestrator server starts
  // and stops the socket as this is toggled.
  apiEnabled: boolean;
  heapSnapshotOnOom: boolean;
  // Install a newer Claude Code CLI into the sandbox image as soon as the
  // orchestrator's version check finds one (Configuration → Claude Code). On
  // by default; off leaves the update to that section's button.
  claudeAutoUpdate: boolean;
  lastProjectId: string;
};

export type Config = {
  models: string[];
  efforts: string[];
  // Per-vendor model/effort choices, so the request form shows the options for
  // the chosen account's CLI. The top-level models/efforts stay Claude's, for
  // readers that predate this.
  agents: { claude: { models: ModelChoice[] }; codex: { models: ModelChoice[] } };
  defaultMaxConcurrent: number;
  hostCpuCount: number;
  hostMemoryGib: number;
  defaultPreviewIdleTimeoutSec: number;
  defaultContainerIdleTimeoutSec: number;
  defaultLspIdleTimeoutSec: number;
  defaultLiveRevisionImageTimeoutSec: number;
  defaultDesktopSoundLatencyMs: number;
  // Where the Greenhouse API listens when settings.apiEnabled is on; empty when
  // this install serves none at all.
  apiSocket: string;
  settings: AppSettings;
  accounts: Account[];
};

// A picture the human chose off their own disk in a native file dialog
// (pickProjectImage): its filename, the MIME type its extension names, and its
// bytes, since a renderer cannot open a path itself.
export type PickedImage = { name: string; type: string; bytes: Uint8Array<ArrayBuffer> };

declare global {
  interface Window {
    // Chromium's Local Font Access API, which the Configuration font pickers
    // enumerate installed families with (see fonts.ts). Declared here because
    // TypeScript's DOM lib doesn't carry it yet; it's present on desktop
    // Chromium and absent elsewhere, hence optional.
    queryLocalFonts?: () => Promise<
      { family: string; fullName: string; postscriptName: string; style: string }[]
    >;
    api: {
      // The window's own title bar (design/window-chrome.md).
      setTitleBarColors(colors: { color: string; symbolColor: string }): void;
      onFullScreen(cb: (on: boolean) => void): () => void;
      listTasks(): Promise<Task[]>;
      getTask(id: string): Promise<Task | undefined>;
      // The title bar's search box (orchestrator/src/request-search.ts).
      searchRequests(query: string, projectId: string | null): Promise<RequestSearchHit[]>;
      getConfig(): Promise<Config>;
      saveSettings(patch: Partial<AppSettings>): Promise<Config>;
      saveTaskScroll(
        taskId: string,
        tab: 'conversation' | 'commits' | 'checks' | 'files',
        scrollTop: number,
      ): Promise<void>;
      saveProjectScroll(projectId: string, scrollTop: number): Promise<void>;
      saveLastSelectedTask(projectId: string, taskId: string): Promise<void>;
      saveCodebaseExpanded(projectId: string, expandedDirs: string[]): Promise<void>;
      saveCodebaseActiveFile(projectId: string, filePath: string): Promise<void>;
      saveCodebaseScroll(projectId: string, scrollTop: number): Promise<void>;
      saveCodebaseRevision(projectId: string, revision: string | null): Promise<void>;
      saveCodebaseMetric(projectId: string, metric: string): Promise<void>;
      /** A request in a window of its own. `form` is the window a draft is
          composed in: sized to the form, centred over the main window, and
          remembered apart from the popouts of requests under way. */
      openTaskWindow(taskId: string, opts?: { form?: boolean }): void;
      openPrWindow(projectId: string, number: number): void;
      openProjectWindow(projectId: string, name: string): void;
      openConfigWindow(): void;
      /** A Live Revision of `source` in its own window (LiveRevisionWindow.tsx),
          titled with `label`. The window runs the launch, so the surface that
          asked for it neither waits nor holds any of it. */
      openLiveRevision(source: LiveRevisionSource, label: string): void;
      zoomBy(delta: number): void;
      suspendZoom(on: boolean): void;
      /** Steps (in zoom levels, null for 100%) for a page this window frames,
          from the main process, which hears the gesture the frame swallows. */
      onFrameZoom(cb: (delta: number | null) => void): () => void;
      /** This window's own zoom factor, 1 at 100% (frame-zoom.ts). */
      zoomFactor(): number;
      pickDirectory(): Promise<string | null>;
      /**
       * Choose a picture for this project's icon in a native file dialog that
       * opens in the project's repository directory. Null when the human
       * dismissed it; otherwise the file's name, the MIME type its extension
       * names, and its bytes.
       */
      pickProjectImage(projectId: string): Promise<PickedImage | null>;
      listDirs(partial: string): Promise<string[]>;
      /**
       * Can this typed path be a context directory? Resolves `~` and relative
       * spellings; `dir` is the absolute path a valid answer stores.
       */
      checkDir(dir: string): Promise<{ dir?: string; error?: string }>;
      saveAttachment(name: string, bytes: Uint8Array): Promise<string>;
      captureAttachment(rect: { x: number; y: number; width: number; height: number }): Promise<string>;
      deleteAttachment(url: string): Promise<boolean>;
      readAttachmentText(url: string): Promise<string>;
      showInFolder(file: string): Promise<boolean>;
      // The project's repo (its git root) in the OS file manager. Rejects with
      // the reason when nothing opened.
      openProjectFolder(projectId: string): Promise<boolean>;
      openTerminal(taskId: string): Promise<boolean>;
      // A shell in the project's repo directory. Rejects with the reason when
      // no terminal opened.
      openProjectTerminal(projectId: string): Promise<boolean>;
      openInEditor(source: LspSource, filePath: string, line?: number | null): Promise<boolean>;
      defaultTerminalCommand(): Promise<string>;
      narrationStatus(voiceId?: string): Promise<NarrationStatus>;
      installNarration(voiceId?: string): Promise<NarrationStatus>;
      removeNarrationVoice(voiceId: string): Promise<NarrationStatus>;
      narrate(text: string, opts?: { voice?: string; speed?: number }): Promise<Uint8Array | null>;
      serverExitInfo(): Promise<ServerExit | null>;
      rendererCrashInfo(): Promise<RendererCrash | null>;
      checkHostRepo(hostGitDir: string): Promise<{ valid: boolean; dir?: string; error?: string }>;
      listBranches(hostGitDir: string): Promise<string[]>;
      /**
       * Could a task fork from this branch/commit name in that repository?
       * `error` carries the reason only when the field's own wording would
       * mislead (the name resolves, but no branch or tag contains it).
       */
      checkRef(hostGitDir: string, ref: string): Promise<{ valid: boolean; error?: string }>;
      listCodebaseFiles(projectId: string, revision?: string | null): Promise<string[]>;
      codebaseLoc(projectId: string, revision?: string | null): Promise<CodebaseLoc>;
      readCodebaseFile(projectId: string, filePath: string, revision?: string | null): Promise<CodebaseFile>;
      readCodebaseImage(
        projectId: string,
        filePath: string,
        revision?: string | null,
      ): Promise<{ path: string; dataUrl: string }>;
      readCodebaseFileLines(
        projectId: string,
        revision: string | null,
        filePath: string,
        fromLine?: number,
        count?: number,
      ): Promise<{ path: string; fromLine?: number; lines?: string[]; content?: string; totalLines: number }>;
      searchCodebase(projectId: string, query: string, revision?: string | null): Promise<CodebaseSearchResponse>;
      searchSource(source: ReviewSource, query: string): Promise<CodebaseSearchResponse>;
      listCodebaseRevisions(
        projectId: string,
      ): Promise<{ branches: string[]; currentBranch: string | null }>;
      lspQuery(
        source: ReviewSource,
        params: {
          file: string;
          line: number;
          character: number;
          kind: 'definition' | 'references' | 'hover';
          queryId?: string;
        },
      ): Promise<LspResult>;
      lspQueryCodebase(
        projectId: string,
        revision: string | null,
        params: {
          file: string;
          line: number;
          character: number;
          kind: 'definition' | 'references' | 'hover';
          queryId?: string;
        },
      ): Promise<LspResult>;
      readSourceFile(
        source: ReviewSource,
        filePath: string,
        fromLine?: number,
        count?: number,
      ): Promise<{ path: string; fromLine?: number; lines?: string[]; content?: string; totalLines: number }>;
      readSourceImage(source: ReviewSource, filePath: string): Promise<{ path: string; dataUrl: string }>;
      listProjects(): Promise<Project[]>;
      getProject(id: string): Promise<Project | undefined>;
      createProject(a: { name: string; hostGitDir: string }): Promise<Project>;
      updateProject(
        id: string,
        patch: {
          name?: string;
          contextDirs?: string[];
          memoriesEnabled?: boolean;
          requestQueryEnabled?: boolean;
          githubPrsEnabled?: boolean;
          icon?: string | null; // an emoji glyph, an attachment:// URL, or null for the initials
        },
      ): Promise<Project>;
      listProjectPrs(projectId: string, opts?: { limit?: number; refresh?: boolean }): Promise<PrList>;
      saveLastSelectedPr(projectId: string, number: number | null): Promise<void>;
      savePrListScroll(projectId: string, scrollTop: number): Promise<void>;
      saveLastSelectedPage(projectId: string, page: string): Promise<void>;
      moveProject(id: string, direction: number): Promise<void>;
      reorderProject(id: string, index: number): Promise<void>;
      deleteProject(id: string): Promise<boolean>;
      listProjectMemories(projectId: string): Promise<ProjectMemory[]>;
      readProjectMemory(projectId: string, file: string): Promise<{ file: string; content: string }>;
      writeProjectMemory(
        projectId: string,
        file: string,
        content: string,
      ): Promise<{ file: string; content: string }>;
      deleteProjectMemory(projectId: string, file: string): Promise<boolean>;
      listProjectConfig(projectId: string): Promise<ProjectConfigFile[]>;
      getProjectConfigDir(projectId: string): Promise<string>;
      openConfigFolder(projectId: string, name: string): Promise<boolean>;
      readProjectConfig(
        projectId: string,
        name: string,
      ): Promise<{ name: string; content: string | null; committed: string | null }>;
      writeProjectConfig(
        projectId: string,
        name: string,
        content: string,
      ): Promise<{ name: string; warnings: string[] }>;
      deleteProjectConfig(projectId: string, name: string): Promise<boolean>;
      createTask(a: {
        title: string;
        requestText: string;
        baseBranch: string;
        tip?: string;
        projectId: string;
        contextDirs?: string[];
        model?: string;
        effort?: string;
        accountId?: string;
      }): Promise<string>;
      createDraft(projectId: string): Promise<string>;
      updateDraft(taskId: string, patch: DraftPatch): Promise<Task>;
      startDraft(taskId: string, patch: DraftPatch): Promise<string>;
      appendToDraft(args: {
        taskId?: string;
        projectId: string;
        text: string;
      }): Promise<{ id: string; title: string; created: boolean }>;
      renameTask(taskId: string, title: string): Promise<void>;
      changeBaseBranch(taskId: string, baseBranch: string): Promise<Task>;
      addContextDir(taskId: string, dir: string): Promise<Task>;
      markTaskRead(taskId: string): Promise<void>;
      markTaskUnread(taskId: string): Promise<void>;
      answerClarification(taskId: string, answers: string): Promise<void>;
      sendMessage(taskId: string, body: string, interrupt: boolean): Promise<void>;
      getReview(source: ReviewSource): Promise<Review>;
      getDiff(source: ReviewSource, ref: string): Promise<DiffResult>;
      getDiffContext(
        source: ReviewSource,
        ref: string,
        filePath: string,
        fromLine: number,
        count: number,
      ): Promise<{ lines: string[] }>;
      headLineMap(source: ReviewSource, file: string, commit: string): Promise<LineMap>;
      setFileViewed(source: ReviewSource, file: string, hash: string | null): Promise<void>;
      setHunkViewed(source: ReviewSource, file: string, hash: string, viewed: boolean): Promise<void>;
      getActivity(taskId: string): Promise<{ items: ActivityItem[] }>;
      taskImageBuildLog(taskId: string): Promise<{ log: string }>;
      taskDisplayFrame(taskId: string): Promise<{ frame: string | null }>;
      watchDisplayVideo(taskId: string): Promise<boolean>;
      taskDisplayVideo(taskId: string): Promise<DisplayVideoStream>;
      getConversation(
        taskId: string,
      ): Promise<{
        messages: Message[];
        suggestions?: TaskSuggestion[];
      }>;
      resolveRequestRefs(tokens: string[]): Promise<Record<string, RequestRef>>;
      addComment(a: {
        taskId: string;
        // No `line` = the whole file; no `file` either = the whole commit.
        file?: string;
        line?: number;
        side: string;
        body: string;
        commit?: string;
        startLine?: number;
      }): Promise<string>;
      replyToThread(taskId: string, threadId: string, body: string): Promise<void>;
      setThreadStatus(taskId: string, threadId: string, status: 'open' | 'resolved'): Promise<void>;
      deleteThread(taskId: string, threadId: string): Promise<void>;
      submitReview(taskId: string, note?: string): Promise<void>;
      listSideQuestions(taskId: string): Promise<SideQuestion[]>;
      askSideQuestion(a: {
        taskId: string;
        questionId?: string;
        file: string;
        startLine: number;
        endLine: number;
        snippet: string;
        body: string;
      }): Promise<{ questionId: string; turnId: string }>;
      adoptTask(taskId: string, branch?: string): Promise<{ branch: string; sha: string }>;
      mergeTask(taskId: string): Promise<{ branch: string; baseSha: string; taskSha: string }>;
      /** `target` picks the branch overwritten: the base branch, or the request's tip. */
      forceApplyTask(
        taskId: string,
        target?: 'base' | 'tip',
      ): Promise<{ branch: string; previousSha: string; taskSha: string }>;
      liveRevisionAvailability(source: LiveRevisionSource): Promise<LiveRevisionStatus>;
      launchLiveRevision(source: LiveRevisionSource): Promise<{ url: string | null; hostPort: number; display: boolean }>;
      closeLiveRevision(source: LiveRevisionSource): Promise<{ key: string }>;
      liveViewAvailability(taskId: string): Promise<LiveViewAvailability>;
      openLiveView(taskId: string): Promise<LiveViewStatus>;
      closeLiveView(taskId: string): Promise<LiveViewStatus>;
      createTaskFromSuggestion(suggestionId: string): Promise<string>;
      setTaskSuggestionDismissed(suggestionId: string, dismissed: boolean): Promise<void>;
      openExternal(url: string): Promise<boolean>;
      forgetPreviewOrigin(url: string): Promise<boolean>;
      refreshUpstream(taskId: string): Promise<{ mergeability: string; baseRemote: string | null }>;
      rebaseWithAgent(taskId: string): Promise<void>;
      runChecks(taskId: string): Promise<{ checks: CheckRun[] }>;
      destroyTask(taskId: string): Promise<boolean>;
      deleteTask(taskId: string): Promise<boolean>;
      retryTask(taskId: string): Promise<void>;
      pauseTask(taskId: string): Promise<void>;
      resumeTask(taskId: string): Promise<void>;
      abandonTask(taskId: string): Promise<Task>;
      unabandonTask(taskId: string): Promise<Task>;
      tokenStatus(): Promise<TokenStatus>;
      /** Which of the host tools Greenhouse shells out to are installed and set up. */
      prerequisites(): Promise<Prerequisite[]>;
      beginLogin(label?: string, accountId?: string): Promise<{ started: boolean; reason?: string }>;
      beginCodexLogin(label?: string, accountId?: string): Promise<{ started: boolean; reason?: string }>;
      listAccounts(): Promise<Account[]>;
      removeAccount(id: string): Promise<Account[]>;
      renameAccount(id: string, label: string): Promise<Account[]>;
      setDefaultAccount(id: string): Promise<Account[]>;
      usageStatus(): Promise<AccountUsage[] | null>;
      refreshUsage(): Promise<AccountUsage[]>;
      claudeUpdateStatus(): Promise<ClaudeUpdateStatus>;
      updateClaudeCode(): Promise<ClaudeUpdateStatus>;
      listContainers(): Promise<RunningContainer[]>;
      onEvent(cb: (evt: { name: string; data: any }) => void): () => void;
    };
  }
}
