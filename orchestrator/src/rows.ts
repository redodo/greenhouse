// The shape of every row this orchestrator reads out of its SQLite database.
//
// One type per table in db.ts's SCHEMA, column for column, and the two are kept
// in step by test/row-types.test.ts rather than by memory: it parses both files
// and fails when a column exists in one and not the other.
//
// Nullability is the schema's own: a column declared NOT NULL (or PRIMARY KEY)
// is required here, and every other one admits `null`, because that is what the
// driver returns for it. Where a column's comment enumerates its values
// the type says so, so a misspelt lifecycle or status is a compile error rather
// than a branch that silently never runs.
//
// These are a *claim* about the database rather than a proof: `db.prepare(…).get()`
// answers `Record<string, Value>`, and asserting one of these types over
// it is what the readers below do. The claim is checked where it enters — a row
// this process wrote through the same schema — not on every read.

// ---- enumerated columns -----------------------------------------------------
//
// Each of these is also a CHECK constraint on the columns that use it
// (db.ts, 0006_declare_foreign_keys_and_value_checks), so the database refuses
// a value the code has no branch for. Adding a value here therefore needs a
// migration that rebuilds the table with the larger set.

export type Lifecycle =
  | 'DRAFT' | 'QUEUED' | 'CLARIFYING' | 'WORKING' | 'AWAITING_REVIEW'
  | 'REBASING' | 'ADOPTED' | 'MERGED' | 'ABANDONED' | 'FAILED';
export type RunState = 'idle' | 'running' | 'blocked';
export type Mergeability = 'UNKNOWN' | 'CLEAN' | 'CONFLICTS';
export type TurnReason = 'initial' | 'clarify_answers' | 'review_batch' | 'rebase' | 'human_message' | 'side_question';
export type TurnStatus = 'queued' | 'running' | 'done' | 'failed';
export type ThreadStatus = 'open' | 'resolved' | 'outdated';
export type CheckStatus = 'pending' | 'running' | 'passed' | 'failed' | 'error';
export type Author = 'human' | 'agent';
// 'reply' is no longer written. It is kept for rows from the removed reply tool.
export type MessageKind =
  | 'request' | 'answer' | 'review' | 'rebase' | 'questions' | 'reply' | 'submission' | 'commits' | 'integration';
export type Side = 'LEFT' | 'RIGHT';

// ---- one type per table -----------------------------------------------------

export type ProjectRow = {
  id: string;
  name: string;
  host_gitdir: string; // absolute path to the repo (worktree, its .git, or bare)
  last_used_branch: string | null; // base branch of the last request created for this project
  context_dirs: string | null; // JSON array of default extra context dirs new requests inherit
  request_query_enabled: number; // agents may look up this project's other requests (find_requests)
  created_at: number;
  updated_at: number;
  list_scroll: number | null; // request-list scrollTop, this project
  last_selected_task_id: string | null; // last request open in this project
  codebase_expanded_dirs: string | null; // JSON array of expanded dir paths, Codebase tab tree
  codebase_active_file: string | null; // last file selected in the Codebase tab
  codebase_scroll_top: number | null; // codebase file viewer scrollTop, this project's active file
  codebase_revision: string | null; // Codebase tab's selected revision (branch/commit); null/@worktree = working tree
  codebase_metric: string | null; // Codebase tab's selected tree statistic (app codebase-metrics.ts MetricId); null = code lines
  sort_order: number | null;
  memories_enabled: number; // developer-local Claude Code auto-memory, mounted into task containers when on
  github_prs_enabled: number; // the GitHub PRs page: a real off switch besides the remote-URL check
  last_selected_pr: number | null; // same per-project "return me where I was" state the request list keeps, for the PR list
  pr_list_scroll: number | null;
  last_selected_page: string | null; // which of the project's pages (app PROJECT_PAGES: requests/prs/codebase) is open
  icon: string | null; // nav-rail icon: an emoji glyph, or an attachment:// URL for a picked image; null = initials
};

export type TaskRow = {
  id: string;
  title: string;
  request_text: string;
  base_branch: string;
  host_gitdir: string; // absolute path to <repo>/.git (RO mount source)
  project_id: string; // REFERENCES project(id) — the request's repository
  session_id: string;
  session_started: number; // 0 = use --session-id, 1 = --resume
  container: string | null;
  workspace_dir: string;
  context_dirs: string | null; // JSON array of extra host dirs (RO context)
  model: string | null; // claude --model (null only on a draft; createTask/startDraft fill it in from settings.model)
  resolved_model: string | null; // exact model that alias resolved to ('claude-opus-5'), as Claude Code reported it for this session (recordModelInfo)
  effort: string | null; // claude --effort (null only on a draft, same as model above)
  advisor: string | null; // Claude Code's advisorModel setting, a model alias the working model can consult; null = no advisor
  account_id: string | null; // chosen subscription (accounts.ts; null = default account)
  vendor: 'claude' | 'codex' | null; // which agent CLI runs this task; copied from the account at creation, null = claude
  adopted_branch: string | null; // set on Adopt (for read-only history)
  adopted_sha: string | null;
  adopted_base_sha: string | null;
  paused: number; // agent paused (container frozen / scheduler skips)
  system_paused: number; // container frozen by app shutdown, not the human — resume() on next boot, and only these
  unread: number; // set on ai->human turn-take, cleared by markTaskRead; both directions also settable by hand (markTaskUnread, the row's right-click menu)
  viewed_files: string | null; // JSON {path: contentHash} of files marked viewed
  viewed_hunks: string | null; // JSON {path: [hunkHash]} of individual hunks marked viewed; independent of viewed_files
  draft_saved: number; // DRAFT lifecycle only: 0 = freshly-composed (Cancel discards), 1 = kept via "Create as draft"
  lifecycle: Lifecycle; // DRAFT|QUEUED|CLARIFYING|WORKING|AWAITING_REVIEW|REBASING|ADOPTED|MERGED|ABANDONED|FAILED
  abandoned_from: Lifecycle | null; // ABANDONED only: the lifecycle Abandon interrupted, so Unabandon can put it back
  run_state: RunState; // idle|running|blocked
  phase: string | null; // sub-status while run_state='running': building_image|launching|NULL (agent engaged)
  is_waiting_on_user: number; // 1 while an ask_human question waits for the human's answer, else 0
  mergeability: Mergeability;
  tokens_used: number; // cumulative agent tokens (in+out+cache_creation) across turns — presentation total, derived from the raw columns below
  cache_read_tokens: number; // cumulative cache_read_input_tokens across turns (not part of tokens_used)
  input_tokens: number; // cumulative raw input_tokens across turns (the breakdown behind tokens_used, broken out in the activity readout)
  output_tokens: number; // cumulative raw output_tokens across turns
  cache_creation_tokens: number; // cumulative raw cache_creation_input_tokens across turns
  context_tokens: number; // NOT cumulative: the live Claude Code session's current context length (last main-chain request's whole prompt)
  cost_usd: number; // cumulative agent cost (USD) across turns
  head_commit: string | null;
  pending_payload: string | null; // last ask_human / submit_for_review payload (JSON)
  blocked_until: number | null;
  error: string | null;
  created_at: number;
  updated_at: number;
  // Where each tab of the review pane was left, one column per tab (MIGRATIONS in db.ts)
  conversation_scroll_top: number | null;
  commits_scroll_top: number | null;
  checks_scroll_top: number | null;
  files_scroll_top: number | null;
  tip: string | null; // optional fork point: existing branch/commit to rework; null = fork off base_branch
};

export type TurnRow = {
  id: string;
  task_id: string;
  reason: TurnReason; // initial|clarify_answers|review_batch|rebase|human_message|side_question
  prompt: string;
  status: TurnStatus; // queued|running|done|failed
  enqueued_at: number;
  started_at: number | null;
  ended_at: number | null;
  tokens_used: number; // this turn's own agent tokens (not cumulative)
  cache_read_tokens: number; // this turn's own cache_read_input_tokens (not cumulative)
  input_tokens: number; // this turn's own raw input_tokens (not cumulative)
  output_tokens: number; // this turn's own raw output_tokens (not cumulative)
  cache_creation_tokens: number; // this turn's own raw cache_creation_input_tokens (not cumulative)
  cost_usd: number; // this turn's own agent cost (USD, not cumulative)
};

export type SignalRow = {
  id: number;
  task_id: string;
  type: string;
  payload: string | null; // JSON
  created_at: number;
};

export type ThreadRow = {
  id: string;
  task_id: string;
  anchor_commit: string;
  anchor_file: string | null; // NULL = commit-level (the whole commit)
  anchor_side: Side; // LEFT | RIGHT
  anchor_line: number | null; // NULL = file-level (the whole file)
  display_line: number | null; // derived; null while pending
  status: ThreadStatus; // open | resolved | outdated
  agent_action: string | null; // reply | dispute | NULL
  submitted: number; // 0 = pending (composing), 1 = sent to agent
  created_at: number;
  anchor_start_line: number | null; // range comments: first line (null = single-line)
  display_file: string | null;
};

export type CommentRow = {
  id: string;
  thread_id: string;
  author: Author; // human | agent
  body: string;
  linked_commits: string | null; // JSON array
  created_at: number;
};

export type MessageRow = {
  id: string;
  task_id: string;
  author: Author; // human | agent
  kind: MessageKind;
  body: string; // markdown
  payload: string | null; // JSON extras (questions, thread ids, …)
  turn_id: string | null; // agent messages: the turn that produced this reply; human messages: the turn this one interrupted (sendMessage)
  created_at: number;
};

export type SideQuestionRow = {
  id: string;
  task_id: string;
  file: string;
  start_line: number; // 1-based, inclusive
  end_line: number; // 1-based, inclusive
  snippet: string; // the selected text itself (what the agent is asked about)
  head_commit: string | null; // head the selection was read at (provenance)
  created_at: number;
  updated_at: number;
};

export type SideMessageRow = {
  id: string;
  question_id: string;
  author: Author; // human | agent
  body: string; // markdown
  turn_id: string | null;
  created_at: number;
};

export type CheckRunRow = {
  id: string;
  task_id: string;
  name: string; // check label (from .greenhouse/checks.yaml)
  command: string; // the shell command run in the container's /workspace/repo
  status: CheckStatus; // pending | running | passed | failed | error
  exit_code: number | null; // process exit code (null until it exits)
  output: string | null; // captured tail of combined stdout+stderr
  head_commit: string | null; // the head the check ran against
  started_at: number | null;
  finished_at: number | null;
  created_at: number;
};

export type TaskSuggestionRow = {
  id: string;
  task_id: string; // the task that suggested it
  turn_id: string | null; // turn that suggested it
  comment_id: string | null; // thread id this follows up on, or NULL
  title: string;
  request_text: string;
  base_branch: string;
  created_task_id: string | null; // set once a human files it
  dismissed: number;
  created_at: number;
};

export type GithubPrRow = {
  id: string; // <projectId>:<number>
  project_id: string;
  snapshot: string | null; // JSON: the last "gh pr list" entry (title/state/refs/...)
  head_oid: string | null; // the head the local marks below were recorded against
  viewed_files: string | null; // JSON {path: contentHash}, same shape as task.viewed_files
  viewed_hunks: string | null; // JSON {path: [hunkHash]}
  updated_at: number;
};

export type ChalkboardRow = {
  project_id: string;
  data: string; // JSON {v, strokes, view}
  updated_at: number;
};

export type HostPortRow = {
  port: number; // first host port of the block
  count: number; // how many consecutive ports it holds
  owner_key: string; // a Live Revision source key, or demo:<archive>
  created_at: number;
};

// A finished request's agent log: the activity items getActivity serves once the
// workspace that held the live log has been destroyed. Snapshotted on
// Adopt/Merge by persistActivity, one row per request.
export type TaskActivityLogRow = {
  task_id: string;
  items: string; // JSON array of activity items, without their pictures
};

// The migration ledger. Kysely's `Migrator` creates and writes both of these
// tables and defines their columns, including the ISO-8601 string in
// `timestamp`, where the rest of this schema stores epoch milliseconds. They are
// not application data, but they are tables in this database, so they are typed
// like any other.
export type SchemaMigrationRow = {
  name: string;
  timestamp: string; // ISO 8601, written by the migrator
};

// One row, `migration_lock`, which the migrator locks while it runs.
export type SchemaMigrationLockRow = {
  id: string;
  is_locked: number;
};
