import Sqlite from 'better-sqlite3';
import type { Database as SqliteDatabase, Statement as SqliteStatement } from 'better-sqlite3';
import {
  DummyDriver,
  Kysely,
  SqliteAdapter,
  SqliteDialect,
  SqliteIntrospector,
  SqliteQueryCompiler,
} from 'kysely';
import type { Compilable, SqliteDatabase as KyselySqliteDatabase } from 'kysely';
import { Migrator } from 'kysely/migration';
import type { Migration } from 'kysely/migration';
import type { Database } from './schema.ts';
import type {
  MessageRow,
  ProjectRow,
  TaskRow,
} from './rows.ts';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { storeInlineImages, WIDGET_HEIGHT_DEFAULT } from './attachments.ts';
import { errorMessage } from './errors.ts';

// The baseline: the schema as it stood when the migration ledger arrived, which
// is `0000_baseline` in CHAIN below and NOT the shape a database ends up in.
// Later migrations change it, so a column declared here may be gone by the time
// openDb returns; src/rows.ts is what says which columns a query may name, and
// test/row-types.test.ts checks that against a database that has been through
// the whole chain.
//
// It reads as design/orchestrator.md §2's schema plus a few columns used by the
// signal handlers (head_commit, pending_payload) and a signal audit table.
const SCHEMA = `
-- A project groups requests under one git repository (design/orchestrator.md
-- §2a). Deliberately minimal for now: a name + a repo path; the natural place
-- to later hang per-project Containerfiles/toolchain config.
CREATE TABLE IF NOT EXISTS project (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  host_gitdir      TEXT NOT NULL,          -- absolute path to the repo (worktree, its .git, or bare)
  last_used_branch TEXT,                   -- base branch of the last request created for this project
  context_dirs     TEXT,                   -- JSON array of default extra context dirs new requests inherit
  request_query_enabled INTEGER NOT NULL DEFAULT 1, -- agents may look up this project's other requests (find_requests)
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS task (
  id             TEXT PRIMARY KEY,
  title          TEXT NOT NULL,
  request_text   TEXT NOT NULL,
  base_branch    TEXT NOT NULL,
  host_gitdir    TEXT NOT NULL,            -- the project's repo path, copied at create time (worktree, its .git, or bare); RO mount source
  project_id     TEXT NOT NULL,            -- REFERENCES project(id) — the request's repository
  session_id     TEXT NOT NULL,
  session_started INTEGER NOT NULL DEFAULT 0, -- 0 = use --session-id, 1 = --resume
  container      TEXT,
  -- Dropped by 0001_drop_dead_columns. It stays declared here for the same
  -- reason as task.docker_enabled below: this string is the baseline, not the
  -- current schema.
  host_port_base INTEGER,
  workspace_dir  TEXT NOT NULL,
  context_dirs   TEXT,                     -- JSON array of extra host dirs (RO context)
  model          TEXT,                     -- claude --model (null only on a draft; createTask/startDraft fill it in from settings.model)
  resolved_model TEXT,                     -- exact model that alias resolved to ('claude-opus-5'), as Claude Code reported it for this session (recordModelInfo)
  effort         TEXT,                     -- claude --effort (null only on a draft, same as model above)
  account_id     TEXT,                     -- chosen subscription (accounts.ts; null = default account)
  vendor         TEXT,                      -- which agent CLI runs this task (claude|codex); copied from the account at creation, null = claude
  adopted_branch TEXT,                     -- set on Adopt (for read-only history)
  adopted_sha    TEXT,
  adopted_base_sha TEXT,
  activity_log   TEXT,                     -- JSON activity items, snapshotted on Adopt/Merge; moved to task_activity_log by 0004
  -- Dropped by 0001_drop_dead_columns. It stays declared here because this
  -- string is the baseline rather than the current schema: an install created
  -- before the ledger has this column, and the migration that removes it can
  -- only be written against a shape every install shares. rows.ts no longer
  -- has it, so no query can name it.
  docker_enabled INTEGER NOT NULL DEFAULT 0,
  paused         INTEGER NOT NULL DEFAULT 0, -- agent paused (container frozen / scheduler skips)
  system_paused  INTEGER NOT NULL DEFAULT 0, -- container frozen by app shutdown, not the human — resume() on next boot, and only these
  unread         INTEGER NOT NULL DEFAULT 0, -- set on ai->human turn-take, cleared by markTaskRead; both directions also settable by hand (markTaskUnread, the row's right-click menu)
  viewed_files   TEXT,                     -- JSON {path: contentHash} of files marked viewed
  viewed_hunks   TEXT,                     -- JSON {path: [hunkHash]} of individual hunks marked viewed; independent of viewed_files
  draft_saved    INTEGER NOT NULL DEFAULT 0, -- DRAFT lifecycle only: 0 = freshly-composed (Cancel discards), 1 = kept via "Create as draft"
  lifecycle      TEXT NOT NULL,            -- DRAFT|QUEUED|CLARIFYING|WORKING|AWAITING_REVIEW|REBASING|ADOPTED|MERGED|ABANDONED|FAILED
  abandoned_from TEXT,                     -- ABANDONED only: the lifecycle Abandon interrupted, so Unabandon can put it back
  run_state      TEXT NOT NULL,            -- idle|running|blocked
  phase          TEXT,                     -- sub-status while run_state='running': building_image|launching|NULL (agent engaged)
  waiting_for    TEXT,                     -- 'human' or NULL ('slot' was never written); replaced by is_waiting_on_user in 0005
  mergeability   TEXT NOT NULL DEFAULT 'UNKNOWN',
  tokens_used    INTEGER NOT NULL DEFAULT 0, -- cumulative agent tokens (in+out+cache_creation) across turns — presentation total, derived from the raw columns below
  cache_read_tokens INTEGER NOT NULL DEFAULT 0, -- cumulative cache_read_input_tokens across turns (not part of tokens_used)
  input_tokens   INTEGER NOT NULL DEFAULT 0, -- cumulative raw input_tokens across turns (the breakdown behind tokens_used, broken out in the activity readout)
  output_tokens  INTEGER NOT NULL DEFAULT 0, -- cumulative raw output_tokens across turns
  cache_creation_tokens INTEGER NOT NULL DEFAULT 0, -- cumulative raw cache_creation_input_tokens across turns
  context_tokens INTEGER NOT NULL DEFAULT 0, -- NOT cumulative: the live Claude Code session's current context length (last main-chain request's whole prompt)
  cost_usd       REAL NOT NULL DEFAULT 0,     -- cumulative agent cost (USD) across turns
  head_commit    TEXT,
  pending_payload TEXT,                    -- last ask_human / submit_for_review payload (JSON)
  blocked_until  INTEGER,
  error          TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS turn (
  id           TEXT PRIMARY KEY,
  task_id      TEXT NOT NULL,
  reason       TEXT NOT NULL,              -- initial|clarify_answers|review_batch|rebase|human_message|side_question
  prompt       TEXT NOT NULL,
  status       TEXT NOT NULL,              -- queued|running|done|failed
  enqueued_at  INTEGER NOT NULL,
  started_at   INTEGER,
  ended_at     INTEGER,
  tokens_used  INTEGER NOT NULL DEFAULT 0, -- this turn's own agent tokens (not cumulative)
  cache_read_tokens INTEGER NOT NULL DEFAULT 0, -- this turn's own cache_read_input_tokens (not cumulative)
  input_tokens INTEGER NOT NULL DEFAULT 0, -- this turn's own raw input_tokens (not cumulative)
  output_tokens INTEGER NOT NULL DEFAULT 0, -- this turn's own raw output_tokens (not cumulative)
  cache_creation_tokens INTEGER NOT NULL DEFAULT 0, -- this turn's own raw cache_creation_input_tokens (not cumulative)
  cost_usd     REAL NOT NULL DEFAULT 0     -- this turn's own agent cost (USD, not cumulative)
);

CREATE TABLE IF NOT EXISTS signal (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    TEXT NOT NULL,
  seq        INTEGER,                      -- dropped by 0001_drop_dead_columns
  ts         INTEGER,                      -- host-stamped; dropped by 0001_drop_dead_columns
  type       TEXT NOT NULL,
  payload    TEXT,                         -- JSON
  created_at INTEGER NOT NULL
);

-- Review threads (review-view.md §3), simplified: immutable anchor +
-- display position recomputed on head change; one thread per human comment.
-- The anchor gets coarser as its trailing fields go NULL (review-view.md §2):
-- line-level is all four columns, file-level is anchor_line NULL, commit-level
-- is anchor_file NULL too. Pre-existing DBs declared the two as NOT NULL and
-- are rebuilt by migrateThreadNullableAnchor() below.
CREATE TABLE IF NOT EXISTS thread (
  id             TEXT PRIMARY KEY,
  task_id        TEXT NOT NULL,
  anchor_commit  TEXT NOT NULL,
  anchor_file    TEXT,                 -- NULL = commit-level (the whole commit)
  anchor_side    TEXT NOT NULL,        -- LEFT | RIGHT
  anchor_line    INTEGER,              -- NULL = file-level (the whole file)
  display_line   INTEGER,              -- derived; null while pending
  status         TEXT NOT NULL,        -- open | resolved | outdated
  -- reply | dispute | NULL, plus 'resolve' on rows written before the
  -- resolve_comment tool was dropped (ce71f67); the renderer treats anything
  -- non-null but non-'dispute' as "the agent acted".
  agent_action   TEXT,
  submitted      INTEGER NOT NULL DEFAULT 0,  -- 0 = pending (composing), 1 = sent to agent
  created_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS comment (
  id             TEXT PRIMARY KEY,
  thread_id      TEXT NOT NULL,
  author         TEXT NOT NULL,        -- human | agent
  body           TEXT NOT NULL,
  -- @deprecated 2026-07-26 — only ever written by the dropped resolve_comment
  -- tool; kept so pre-existing rows still render. Safe to remove once no live DB
  -- has a non-NULL value.
  linked_commits TEXT,                 -- JSON array
  created_at     INTEGER NOT NULL
);

-- The task's linear conversation: every human→agent hand-off (request, answers,
-- review) and every agent reply is one time-stamped message. Agent messages
-- link the turn whose activity prepared them (turn_id).
CREATE TABLE IF NOT EXISTS message (
  id         TEXT PRIMARY KEY,
  task_id    TEXT NOT NULL,
  author     TEXT NOT NULL,        -- human | agent
  kind       TEXT NOT NULL,        -- request | answer | review | rebase | questions | submission | commits | integration
  body       TEXT NOT NULL,        -- markdown
  payload    TEXT,                 -- JSON extras (questions, thread ids, …)
  turn_id    TEXT,                 -- agent messages: the turn that produced this reply; human messages: the turn this one interrupted (sendMessage)
  created_at INTEGER NOT NULL
);

-- Side questions (design/review-view.md §7): a reviewer selects a span of code
-- in an LSP-peek snippet and asks the agent about it, in a chat that lives in
-- its own stacked sheet instead of the main conversation. Anchored to the
-- selection (file + line range + the exact selected text) so re-selecting the
-- same lines reopens the same chat; deliberately NOT migrated when head moves
-- (unlike a review thread's anchor) — it's a transient side channel, not a
-- review artifact.
CREATE TABLE IF NOT EXISTS side_question (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL,
  file        TEXT NOT NULL,
  start_line  INTEGER NOT NULL,     -- 1-based, inclusive
  end_line    INTEGER NOT NULL,     -- 1-based, inclusive
  snippet     TEXT NOT NULL,        -- the selected text itself (what the agent is asked about)
  head_commit TEXT,                 -- head the selection was read at (provenance)
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- One turn of a side-question chat. turn_id links an agent answer to the turn
-- that produced it — also how runTurn tells a side-question turn actually
-- answered (there's no lifecycle change to classify off).
CREATE TABLE IF NOT EXISTS side_message (
  id          TEXT PRIMARY KEY,
  question_id TEXT NOT NULL,
  author      TEXT NOT NULL,        -- human | agent
  body        TEXT NOT NULL,        -- markdown
  turn_id     TEXT,
  created_at  INTEGER NOT NULL
);

-- CI checks (design/orchestrator.md §12): one row per check defined in the
-- repo's .greenhouse/checks.yaml, holding the LATEST run of that check for the
-- task. A run replaces the task's prior rows wholesale (runTaskChecks deletes
-- then re-inserts), so this is a snapshot of the current checks against
-- head_commit, not a history — analogous to GitHub's per-PR check runs.
CREATE TABLE IF NOT EXISTS check_run (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL,
  name        TEXT NOT NULL,        -- check label (from .greenhouse/checks.yaml)
  command     TEXT NOT NULL,        -- the shell command run in the container's /workspace/repo
  status      TEXT NOT NULL,        -- pending | running | passed | failed | error
  exit_code   INTEGER,              -- process exit code (null until it exits)
  output      TEXT,                 -- captured tail of combined stdout+stderr
  head_commit TEXT,                 -- the head the check ran against
  started_at  INTEGER,
  finished_at INTEGER,
  created_at  INTEGER NOT NULL
);

-- A follow-up request the agent proposed but did NOT create (suggest_task,
-- mcp-contract.md §4.3b) — filing it is always the human's call. comment_id
-- (a thread id, same meaning as everywhere else in the protocol) is set when
-- the suggestion answers a specific review comment, in which case it renders
-- inline in that thread instead of the general conversation; turn_id is used
-- instead to attach it to that turn's message when comment_id is absent.
-- created_task_id is filled in once a human turns it into a real (draft or
-- started) task — Orchestrator#deleteTask clears it back to NULL if that task
-- is later deleted, so the suggestion offers its button again. dismissed is
-- set when a human declines it instead — reversible (unlike created_task_id,
-- there's no created task to un-create, so un-dismissing is just a flag flip).
CREATE TABLE IF NOT EXISTS task_suggestion (
  id              TEXT PRIMARY KEY,
  task_id         TEXT NOT NULL,     -- the task that suggested it
  turn_id         TEXT,              -- turn that suggested it
  comment_id      TEXT,              -- thread id this follows up on, or NULL
  title           TEXT NOT NULL,
  request_text    TEXT NOT NULL,
  base_branch     TEXT NOT NULL,
  created_task_id TEXT,              -- set once a human files it
  dismissed       INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL
);

-- The Greenhouse API's list_requests delta (Orchestrator#listRequestRows): without
-- this, answering "what changed since <ms>" scans every task row — and a task row
-- is the widest one in the install (36 MB across 350 requests, mostly
-- activity_log).
CREATE INDEX IF NOT EXISTS idx_task_updated ON task(updated_at);

CREATE INDEX IF NOT EXISTS idx_message_task ON message(task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_turn_queue ON turn(status, enqueued_at);
CREATE INDEX IF NOT EXISTS idx_signal_task ON signal(task_id, id);
CREATE INDEX IF NOT EXISTS idx_thread_task ON thread(task_id);
CREATE INDEX IF NOT EXISTS idx_comment_thread ON comment(thread_id, created_at);
CREATE INDEX IF NOT EXISTS idx_task_suggestion_task ON task_suggestion(task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_task_suggestion_created_task ON task_suggestion(created_task_id);
CREATE INDEX IF NOT EXISTS idx_check_run_task ON check_run(task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_side_question_task ON side_question(task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_side_message_question ON side_message(question_id, created_at);

-- A GitHub PR the human has looked at in this project. NOT a mirror of the PR: gh is re-queried for its state/title/refs, and
-- nothing here is ever written back. This row exists for the two things gh can't
-- give us -- the reviewer's own local reading state, and a cache so the list paints
-- before the network answers (and still lists PRs already seen when offline).
CREATE TABLE IF NOT EXISTS github_pr (
  id           TEXT PRIMARY KEY,   -- <projectId>:<number>
  project_id   TEXT NOT NULL,
  number       INTEGER NOT NULL,         -- dropped by 0001_drop_dead_columns
  snapshot     TEXT,               -- JSON: the last "gh pr list" entry (title/state/refs/...)
  head_oid     TEXT,               -- the head the local marks below were recorded against
  viewed_files TEXT,               -- JSON {path: contentHash}, same shape as task.viewed_files
  viewed_hunks TEXT,               -- JSON {path: [hunkHash]}
  -- Declared but never written, and dropped by 0001_drop_dead_columns. Here for
  -- the same reason as task.docker_enabled above: this is the baseline.
  scroll_top   INTEGER,
  fetched_at   INTEGER,            -- last successful objects fetch; dropped by 0001_drop_dead_columns
  updated_at   INTEGER NOT NULL
);
-- 0001_drop_dead_columns rebuilds this on project_id alone.
CREATE INDEX IF NOT EXISTS idx_github_pr_project ON github_pr(project_id, number);

-- The project's chalkboard: what its detail pane is when no request is selected
-- (app/src/renderer/src/Chalkboard.tsx). One row per project holding one JSON
-- blob — the stroke list and the viewport offset, in the board coordinates
-- app/src/renderer/src/chalkboard.ts defines.
--
-- Its own table rather than a project column, which is where the rest of the
-- per-project "where you left off" state lives, purely because of size: this one
-- grows with how much has been drawn on it, and listProjects() runs on every
-- project event. A megabyte of chalk has no business riding along in the payload
-- that redraws the nav rail.
CREATE TABLE IF NOT EXISTS chalkboard (
  project_id TEXT PRIMARY KEY,
  data       TEXT NOT NULL,        -- JSON {v, strokes, view}
  updated_at INTEGER NOT NULL
);

-- The host-port pool (design/live-revision-spike.md §4.1): one row per block of
-- host ports reserved for something that publishes a container port. The
-- reservation is what is recorded, rather than the owner, because two kinds of
-- thing allocate from one range and neither can see the other's bookkeeping: a
-- Live Revision is keyed by a project and a revision, a live demo by the archive
-- it was built from. This table is the pool both consult and release into
-- (Orchestrator#reserveHostPorts).
--
-- A *task* container used to hold a block here too, for the live-preview port
-- range every one of them published whether it served a demo or not. It no
-- longer publishes anything: a demo is an attachment that is built and served on
-- its own port, so nothing needs a port inside the agent's container
-- (design/live-preview.md).
CREATE TABLE IF NOT EXISTS host_port (
  port       INTEGER PRIMARY KEY,  -- first host port of the block
  count      INTEGER NOT NULL,     -- how many consecutive ports it holds
  owner_kind TEXT NOT NULL,        -- always 'live_revision' once task blocks were released; dropped by 0003_key_host_ports_by_owner
  owner_key  TEXT NOT NULL,        -- a live-revision source key, or demo:<archive>
  created_at INTEGER NOT NULL
);
-- 0003_key_host_ports_by_owner rebuilds this on owner_key alone.
CREATE UNIQUE INDEX IF NOT EXISTS host_port_owner ON host_port (owner_kind, owner_key);
`;

// Columns added after the initial schema shipped. CREATE TABLE IF NOT EXISTS
// won't add them to a pre-existing table, so add them idempotently.
const MIGRATIONS = [
  ['task', 'session_started', 'INTEGER NOT NULL DEFAULT 0'],
  ['task', 'context_dirs', 'TEXT'],
  ['task', 'model', 'TEXT'],
  ['task', 'effort', 'TEXT'],
  ['task', 'account_id', 'TEXT'],
  ['task', 'vendor', 'TEXT'],
  ['task', 'adopted_branch', 'TEXT'],
  ['task', 'adopted_sha', 'TEXT'],
  ['task', 'adopted_base_sha', 'TEXT'],
  ['task', 'activity_log', 'TEXT'],
  ['task', 'docker_enabled', 'INTEGER NOT NULL DEFAULT 0'],
  ['task', 'paused', 'INTEGER NOT NULL DEFAULT 0'],
  ['task', 'viewed_files', 'TEXT'],
  ['task', 'viewed_hunks', 'TEXT'],
  ['task', 'tokens_used', 'INTEGER NOT NULL DEFAULT 0'],
  ['task', 'cost_usd', 'REAL NOT NULL DEFAULT 0'],
  ['thread', 'anchor_start_line', 'INTEGER'], // range comments: first line (null = single-line)
  // Derived display *path*, alongside display_line: a file-level thread
  // (anchor_line NULL) follows its file across a rename rather than going
  // outdated, since there is no line whose rewriting could invalidate it.
  // Null = the anchor path still holds (reanchorThreads).
  ['thread', 'display_file', 'TEXT'],
  ['turn', 'tokens_used', 'INTEGER NOT NULL DEFAULT 0'],
  ['turn', 'cost_usd', 'REAL NOT NULL DEFAULT 0'],
  ['task', 'phase', 'TEXT'],
  ['task', 'host_port_base', 'INTEGER'],
  // Nullable here (unlike the NOT NULL fresh-schema declaration above) because
  // ALTER TABLE ADD COLUMN can't apply a NOT NULL constraint retroactively to a
  // dynamically-generated id — migrateProjects() below backfills it instead.
  ['task', 'project_id', 'TEXT'],
  ['project', 'last_used_branch', 'TEXT'],
  ['task', 'unread', 'INTEGER NOT NULL DEFAULT 0'],
  // Scroll/last-open state, kept on the entity's own row rather than a
  // separate blob — it arrives in the same read as the entity itself
  // (getTask/listTasks, getProject/listProjects), so there's no separate
  // fetch to race against the entity's own load.
  // Where each tab of the review pane was left, one column per tab: the tabs
  // scroll in boxes of their own (app tab-body.tsx). conversation_scroll_top is
  // the old scroll_top renamed (migrateScrollTopPerTab), the offset of the one
  // scroller the tabs used to share (itself renamed from scroll_gap: was
  // bottom-anchored, now top-anchored, see orchestrator.md).
  ['task', 'conversation_scroll_top', 'INTEGER'],
  ['task', 'commits_scroll_top', 'INTEGER'],
  ['task', 'checks_scroll_top', 'INTEGER'],
  ['task', 'files_scroll_top', 'INTEGER'],
  ['project', 'list_scroll', 'INTEGER'], // request-list scrollTop, this project
  ['project', 'last_selected_task_id', 'TEXT'], // last request open in this project
  ['project', 'codebase_expanded_dirs', 'TEXT'], // JSON array of expanded dir paths, Codebase tab tree
  ['project', 'codebase_active_file', 'TEXT'], // last file selected in the Codebase tab
  ['project', 'codebase_scroll_top', 'INTEGER'], // codebase file viewer scrollTop, this project's active file
  ['project', 'codebase_revision', 'TEXT'], // Codebase tab's selected revision (branch/commit); null/@worktree = working tree
  ['project', 'codebase_metric', 'TEXT'], // Codebase tab's selected tree statistic (app codebase-metrics.ts MetricId); null = code lines
  ['task', 'draft_saved', 'INTEGER NOT NULL DEFAULT 0'], // DRAFT-only: kept via "Create as draft" (1) vs freshly-composed (0)
  ['task', 'cache_read_tokens', 'INTEGER NOT NULL DEFAULT 0'], // cumulative cache_read_input_tokens across turns
  ['turn', 'cache_read_tokens', 'INTEGER NOT NULL DEFAULT 0'], // this turn's own cache_read_input_tokens
  // Full raw usage breakdown, kept alongside the tokens_used/cache_read_tokens
  // presentation aggregates above — future-proofing so a later change to what
  // the headline number counts doesn't need another migration.
  ['task', 'input_tokens', 'INTEGER NOT NULL DEFAULT 0'],
  ['task', 'output_tokens', 'INTEGER NOT NULL DEFAULT 0'],
  ['task', 'cache_creation_tokens', 'INTEGER NOT NULL DEFAULT 0'],
  ['turn', 'input_tokens', 'INTEGER NOT NULL DEFAULT 0'],
  ['turn', 'output_tokens', 'INTEGER NOT NULL DEFAULT 0'],
  ['turn', 'cache_creation_tokens', 'INTEGER NOT NULL DEFAULT 0'],
  // How much context this task's Claude Code session is currently holding — a
  // *level*, not a total like every other column above, so it's overwritten per
  // assistant message rather than added to. Task-only: the session outlives any
  // one turn (see sessionContext in orchestrator.ts).
  ['task', 'context_tokens', 'INTEGER NOT NULL DEFAULT 0'],
  // Manual nav-rail position (Ctrl-Shift-K/J, Ctrl-PageUp/PageDown move the
  // selected project up/down). Nullable here for the same ALTER-TABLE-can't-
  // backfill reason as task.project_id above — migrateProjectOrder() below
  // backfills it from created_at order.
  ['project', 'sort_order', 'INTEGER'],
  ['task', 'system_paused', 'INTEGER NOT NULL DEFAULT 0'],
  // Default extra context dirs applied to every new request in this project
  // (each request can still drop them) — JSON array of absolute host paths.
  ['project', 'context_dirs', 'TEXT'],
  // Optional fork point: an existing branch/commit whose work the agent should
  // build on / rework (github-integration-spike.md §4's "tip"). Null = fork the
  // task branch off `base_branch` (the default). Distinct from `base_branch`,
  // which stays the merge target (diff base, mergeability, rebase target) either
  // way — see entrypoint.sh's fork-point resolution.
  ['task', 'tip', 'TEXT'],
  // Human dismissed this follow-up suggestion without filing it — still
  // reversible (un-dismissing just clears this back to 0), unlike created_task_id
  // which stands for a real task having been filed.
  ['task_suggestion', 'dismissed', 'INTEGER NOT NULL DEFAULT 0'],
  // Developer-local Claude Code auto-memory (design/configuration.md §5/§7
  // Phase 1). When on, ensureContainer mounts this project's memory dir
  // (persistent, outside any single task's workspace) into every new task's
  // container. It shipped off by default, as a new persistence capability
  // nothing wrote to before; design/memory-nudge.md then measured what an empty
  // store costs — dozens of consecutive requests re-deriving the same capture
  // mechanics — so it is on by default now, and turning it off stays one
  // checkbox in Project settings. This DEFAULT only governs databases that
  // acquire the column here, so createProject sets the value explicitly to
  // reach installs whose column already exists with the old default.
  ['project', 'memories_enabled', 'INTEGER NOT NULL DEFAULT 1'],
  // Let this project's agents look up its *other* requests (find_requests,
  // design/mcp-contract.md §4.7). On by default — it only exposes requests filed
  // against this same project to an agent already working on one of them, which
  // is the context a human reviewer has and reads as prior art rather than as
  // new reach. Off writes no snapshot into the container at all.
  ['project', 'request_query_enabled', 'INTEGER NOT NULL DEFAULT 1'],
  // The exact model behind this task's `model` alias — 'opus' is a request for
  // whatever Claude Code currently maps it to, and only Claude Code knows which
  // version that was on the day the task ran. Recorded from its own
  // `system`/`init` stream event (recordModelInfo), the same value the commit
  // co-author trailer names. Null for tasks that ran before this existed, and
  // until the task's first turn spawns a `claude` process.
  ['task', 'resolved_model', 'TEXT'],
  // Which lifecycle Abandon froze the request in, so Unabandon can restore it
  // rather than guess (abandonTask/unabandonTask). Null except while ABANDONED.
  ['task', 'abandoned_from', 'TEXT'],
  // Show this project's GitHub PRs page.
  // ANDed with "origin actually parses as a GitHub repo", so the default being on
  // costs a project that isn't on GitHub nothing — the tab simply isn't rendered.
  // Worth being a real toggle rather than derived purely from the remote: a repo
  // can be on GitHub and still be one you never review PRs for, and an off switch
  // means a misbehaving `gh` doesn't have to be uninstalled to get the tab out of
  // the way.
  ['project', 'github_prs_enabled', 'INTEGER NOT NULL DEFAULT 1'],
  // Same per-project "return me where I was" state the request list already keeps
  // (last_selected_task_id / list_scroll), for the PR list.
  ['project', 'last_selected_pr', 'INTEGER'],
  ['project', 'pr_list_scroll', 'INTEGER'],
  // Which of the project's pages (app PROJECT_PAGES: requests/prs/codebase) its
  // tab strip was last left on — per project for the same reason as the columns
  // above, so switching projects returns you to that project's own page instead
  // of carrying one page across all of them. Null = never visited, which the
  // renderer reads as Requests. Stored opaquely: a key we no longer know falls
  // back there too.
  ['project', 'last_selected_page', 'TEXT'],
  // The project's icon in the nav rail, replacing the disc of initials the rail
  // draws for a project that has none (app project-icon.tsx). One of two things:
  // an emoji the human picked, stored as the glyph itself, or an
  // `attachment://img/<uuid>.<ext>` URL into the attachments store for a picture
  // they chose off their computer. Null means the initials, which is what every
  // project starts as.
  ['project', 'icon', 'TEXT'],
];

// The review pane's tabs used to share one scroller and one remembered offset,
// task.scroll_top. Each tab scrolls in a box of its own now, with a column of
// its own, and the old column becomes the Conversation tab's: that is the tab a
// request opens on, so it is where most of those offsets were left. Runs before
// migrate(), which would otherwise add conversation_scroll_top empty beside it.
function migrateScrollTopPerTab(db: Db) {
  const cols = db.prepare(`PRAGMA table_info(task)`).all();
  const has = (name: string) => cols.some((c: Record<string, any>) => c.name === name);
  if (has('scroll_top') && !has('conversation_scroll_top')) {
    db.exec(`ALTER TABLE task RENAME COLUMN scroll_top TO conversation_scroll_top`);
  }
}

function migrate(db: Db) {
  for (const [table, col, decl] of MIGRATIONS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c: Record<string, any>) => c.name === col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${decl}`);
    }
  }
}

// One-time data migration: the Projects layer didn't exist when this repo's
// earlier tasks were created, so they have no project_id. Fold every orphaned
// task into a single synthesized "Orchard" project (this repo's own working
// project at the time Projects was introduced) rather than leaving them
// unreachable from the new project-scoped nav.
function migrateProjects(db: Db) {
  const orphans = db.prepare<Pick<TaskRow, 'id'>>(`SELECT id FROM task WHERE project_id IS NULL OR project_id = ''`).all();
  if (!orphans.length) return;
  let project = db.prepare<Pick<ProjectRow, 'id'>>(`SELECT id FROM project WHERE name = ?`).get('Orchard');
  if (!project) {
    const id = randomUUID().slice(0, 8);
    const t = Date.now();
    db.prepare(
      `INSERT INTO project (id,name,host_gitdir,created_at,updated_at) VALUES (?,?,?,?,?)`,
    ).run(id, 'Orchard', '/home/jane/Projects/orchard/', t, t);
    project = { id };
  }
  db.prepare(`UPDATE task SET project_id=? WHERE project_id IS NULL OR project_id=''`).run(project.id);
}

// One-time schema migration, and the only *table rebuild* in this file: file-
// and commit-level threads express their coarser anchor by leaving
// anchor_line / anchor_file NULL (review-view.md §2), and SQLite has no ALTER
// COLUMN at all — its whole ALTER TABLE grammar is RENAME TO / RENAME COLUMN /
// ADD COLUMN / DROP COLUMN, so a constraint can only be changed by rewriting
// the table. (The one alternative, editing the stored CREATE TABLE text under
// `PRAGMA writable_schema`, is exactly the unsupported foot-gun the SQLite docs
// warn corrupts databases — not something to point at live review data.) Every
// DB that predates the nullable shape therefore goes through a new table — the
// documented 12-step ALTER, minus the parts that don't apply (no indexes,
// views, triggers or foreign keys on `thread`).
// Column-list explicit on both sides so it copies by name, not by position.
const THREAD_COLUMNS = [
  'id', 'task_id', 'anchor_commit', 'anchor_file', 'anchor_side', 'anchor_line',
  'anchor_start_line', 'display_line', 'display_file', 'status', 'agent_action',
  'submitted', 'created_at',
];

function migrateThreadNullableAnchor(db: Db) {
  const cols = db.prepare(`PRAGMA table_info(thread)`).all();
  const coarse = cols.filter((c: Record<string, any>) => c.name === 'anchor_file' || c.name === 'anchor_line');
  if (!coarse.some((c: Record<string, any>) => c.notnull)) return; // already nullable (fresh schema, or rebuilt before)
  const list = THREAD_COLUMNS.join(',');
  // No BEGIN/COMMIT of its own: runMigrations already wraps each migration in
  // one, and SQLite has no nested transactions.
  db.exec(`
    CREATE TABLE thread_new (
      id             TEXT PRIMARY KEY,
      task_id        TEXT NOT NULL,
      anchor_commit  TEXT NOT NULL,
      anchor_file    TEXT,
      anchor_side    TEXT NOT NULL,
      anchor_line    INTEGER,
      anchor_start_line INTEGER,
      display_line   INTEGER,
      display_file   TEXT,
      status         TEXT NOT NULL,
      agent_action   TEXT,
      submitted      INTEGER NOT NULL DEFAULT 0,
      created_at     INTEGER NOT NULL
    );
    INSERT INTO thread_new (${list}) SELECT ${list} FROM thread;
    DROP TABLE thread;
    ALTER TABLE thread_new RENAME TO thread;
  `);
}

// One-time data migration: backfill sort_order for rows that predate the
// column, in their existing created_at order — so adding manual reordering
// doesn't itself reorder anyone's nav rail.
function migrateProjectOrder(db: Db) {
  const rows = db.prepare<Pick<ProjectRow, 'id'>>(`SELECT id FROM project WHERE sort_order IS NULL ORDER BY created_at ASC`).all();
  const stmt = db.prepare(`UPDATE project SET sort_order=? WHERE id=?`);
  rows.forEach((row: Row, i: number) => stmt.run(i, row.id));
}

// One-time data migration: task containers no longer publish a port range, so
// every block one of them reserved is dead weight holding a chunk of the pool
// that a Live Revision or a live demo could be using. Release them all.
//
// The containers themselves keep their existing `-p` flags until they are next
// recreated, since a publish is fixed at `run` time, which is harmless: nothing
// serves on those ports any more, and the pool no longer hands the same numbers
// to two owners because it stopped tracking the old one at all.
//
// Checks for the column first because the baseline must be safe to run again on
// a database that has already been through the chain, and
// 0003_key_host_ports_by_owner drops owner_kind.
function migrateHostPorts(db: Db) {
  if (!hasColumn(db, 'host_port', 'owner_kind')) return;
  db.prepare(`DELETE FROM host_port WHERE owner_kind='task'`).run();
}

// One-time data migration: a human's pasted screenshot used to stay in the
// message as an inline `data:image/...;base64,...` URI, so the picture itself
// was in the row — and in every `task:updated` that row rides on, in the
// stdio/IPC payload of every read of it, and in the Markdown the renderer
// tokenizes on each open. A paste now lands in the attachments store like an
// agent's screenshot (app/src/main's save-attachment); this puts the rows that
// predate that into the same shape, so an old conversation opens as cheaply as
// a new one instead of the read path having to carry both forever.
//
// Every column below holds human-authored Markdown that a compose box can put a
// screenshot in. `turn.prompt` is there because it is built *from* those columns
// and so holds a second copy of the same base64 per turn — the picture is
// content-addressed (attachments.ts's storeInlineImages), so all of those copies
// collapse onto one file.
//
// The rows are read one at a time rather than in one `SELECT`: on the install
// that motivated this the heaviest single body is 1.85 MB, and pulling every
// matching row into memory at once to rewrite them is exactly the heap spike
// this is meant to stop happening on each open. The freed pages stay in the
// file for SQLite to reuse — no VACUUM, which would mean rewriting the whole
// database at startup to recover disk nothing is short of.
const INLINE_IMAGE_COLUMNS = [
  ['task', 'request_text'],
  ['message', 'body'],
  ['comment', 'body'],
  ['side_message', 'body'],
  ['turn', 'prompt'],
];

function migrateInlineScreenshots(db: Db, attachmentsDir: string | null) {
  if (!attachmentsDir) return;
  for (const [table, column] of INLINE_IMAGE_COLUMNS) {
    const ids = db
      .prepare<{ rid: number }>(`SELECT rowid AS rid FROM ${table} WHERE ${column} LIKE '%data:image/%'`)
      .all();
    if (!ids.length) continue;
    const read = db.prepare<{ text: string | null }>(`SELECT ${column} AS text FROM ${table} WHERE rowid=?`);
    const write = db.prepare(`UPDATE ${table} SET ${column}=? WHERE rowid=?`);
    for (const { rid } of ids) {
      const before = read.get(rid)?.text;
      if (!before) continue;
      const after = storeInlineImages(before, attachmentsDir);
      if (after !== before) write.run(after, rid);
    }
  }
}

// The dropped `widget` table's row, named only so the migration below can read
// one: nothing creates these any more (design/widget-attachment-spike.md).
type WidgetRow = {
  id: string;
  task_id: string;
  turn_id: string | null;
  label: string | null;
  url: string | null;
  height: number | null;
  created_at: number;
};

// A widget demo used to be a `widget` row of its own, advertised by a
// `serve_widget` tool call and rendered in a strip under the message whose turn
// produced it. It is now a reference in that message's own body, written by the
// agent the way every other artifact is (design/widget-attachment-spike.md) —
// which means the row has somewhere to go rather than something to lose: append
// its Markdown image to the message it was already rendering under, and it keeps
// rendering, from the same stored bundle, at the same height.
//
// The label becomes the alt text and the clamped height becomes the query the
// new form carries, so nothing is dropped. A row whose message cannot be found
// (a turn whose message was deleted) is left for the DROP below rather than
// invented a home for; its bundle is then reclaimed the next time anything
// asks, which is the same fate as any other unreferenced file.
//
// Runs before the DROP, and both are idempotent: after the first launch there is
// no table to read.
function migrateWidgetRowsIntoMessages(db: Db) {
  const hasTable = db
    .prepare<{ 1: number }>(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='widget'`)
    .get();
  if (!hasTable) return;
  const rows = db.prepare<WidgetRow>(`SELECT * FROM widget ORDER BY created_at`).all();
  const findMessage = db.prepare<Pick<MessageRow, 'id' | 'body'>>(
    `SELECT id, body FROM message
      WHERE task_id=? AND turn_id=? AND kind IN ('submission','questions')
      ORDER BY created_at LIMIT 1`,
  );
  const write = db.prepare(`UPDATE message SET body=? WHERE id=?`);
  for (const w of rows) {
    if (!w.turn_id || !w.url) continue;
    const msg = findMessage.get(w.task_id, w.turn_id);
    // Already carried over (a re-run against a restored backup), or nowhere to
    // put it.
    if (!msg || String(msg.body || '').includes(w.url)) continue;
    const alt = String(w.label || 'Widget').replace(/[[\]]/g, '');
    const ref = `![${alt}](${w.url}?height=${w.height || WIDGET_HEIGHT_DEFAULT})`;
    write.run(`${String(msg.body || '').replace(/\s+$/, '')}\n\n${ref}\n`, msg.id);
  }
}

// The dropped `preview` table's row, named only so the migration below can read
// one: nothing creates these any more (design/live-preview.md).
type PreviewRow = {
  id: string;
  task_id: string;
  turn_id: string | null;
  label: string;
  command: string;
  poster: string | null;
  created_at: number;
};

// One-time data migration: a live demo used to be a `serve_preview` row holding a
// command to re-run inside the agent's container, and that container is destroyed
// the moment a request is integrated, so those demos were dead the moment they
// became interesting. A demo is an attached archive now
// (design/live-preview.md), and an old row cannot become one: there is no archive
// anywhere, only a command that needed a container nobody has.
//
// What *can* be saved is the poster, which is a real attachment in the store and
// is often the only picture of the work in the whole conversation. So carry it
// into the message the card was rendering under, as an ordinary Markdown image,
// and let the DROP below take the rest. A row with no poster leaves nothing
// behind, which is the honest outcome for a demo that was only ever a command.
function migratePreviewPostersIntoMessages(db: Db) {
  const hasTable = db
    .prepare<{ 1: number }>(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='preview'`)
    .get();
  if (!hasTable) return;
  const rows = db.prepare<PreviewRow>(`SELECT * FROM preview ORDER BY created_at`).all();
  const findMessage = db.prepare<Pick<MessageRow, 'id' | 'body'>>(
    `SELECT id, body FROM message
      WHERE task_id=? AND turn_id=? AND kind IN ('submission','questions')
      ORDER BY created_at LIMIT 1`,
  );
  const write = db.prepare(`UPDATE message SET body=? WHERE id=?`);
  for (const p of rows) {
    if (!p.turn_id || !p.poster) continue;
    const msg = findMessage.get(p.task_id, p.turn_id);
    // Already carried over (a re-run against a restored backup), or nowhere to
    // put it.
    if (!msg || String(msg.body || '').includes(p.poster)) continue;
    const alt = String(p.label || 'Demo').replace(/[[\]]/g, '');
    write.run(`${String(msg.body || '').replace(/\s+$/, '')}\n\n![${alt}](${p.poster})\n`, msg.id);
  }
}

// What a column can be when a query has not said otherwise: SQLite returns
// exactly these five types, so the union is the correct type of an unannotated
// read. A statement is therefore generic in its row type, and each query states
// which type from rows.ts it selects:
// `prepare<TaskRow>('SELECT * FROM task WHERE id=?')`. An unannotated query
// still returns the union, and reading a property off that value is a compile
// error until someone annotates it.
//
// `get` returns `T | undefined` because a SELECT matching no rows returns
// undefined, which is the mistake callers here make most often.
export type Value = null | number | bigint | string | Uint8Array;
export type Row = Record<string, Value>;
export type Statement<T> = SqliteStatement<Value[], T>;
export type Db = Omit<SqliteDatabase, 'prepare'> & {
  prepare<T = Row>(sql: string): Statement<T>;
  /** Every row a Kysely query selects. */
  all<O>(query: Compilable<O>): O[];
  /** The first row, or undefined when nothing matched. */
  get<O>(query: Compilable<O>): O | undefined;
  /** Run a Kysely INSERT / UPDATE / DELETE / DDL statement. */
  run(query: Compilable<unknown>): { changes: number | bigint; lastInsertRowid: number | bigint };
};

// `q` is the query builder for the whole orchestrator: every statement in src/
// is built from it against the `Database` interface in schema.ts, so a query
// naming a column that no longer exists fails to compile instead of failing at
// run time.
//
// It has no connection. Kysely's execution methods return promises,
// better-sqlite3's do not, and the orchestrator's scheduler calls into the
// database synchronously throughout. Making two hundred call sites async to
// reach an executor whose driver is synchronous underneath would change nothing
// else, so this instance uses only the part of Kysely that needs no connection:
// `.compile()` returns `{ sql, parameters }` without a driver, and
// `attachKysely` below passes both to better-sqlite3. Kysely builds every
// statement; the three methods that execute one are defined here.
export const q = new Kysely<Database>({
  dialect: {
    createAdapter: () => new SqliteAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (db) => new SqliteIntrospector(db),
    createQueryCompiler: () => new SqliteQueryCompiler(),
  },
});

// Kysely types compiled parameters as `unknown[]`; a bind accepts the narrower
// set above. Booleans are the one type that needs converting: SQLite has no
// boolean, and better-sqlite3 throws on one, so `where(…, '=', true)` would
// raise at the bind instead of binding the 1 the column stores.
function bindable(params: readonly unknown[]): Value[] {
  return params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p)) as Value[];
}

function attachKysely(db: Db): void {
  db.all = <O>(query: Compilable<O>): O[] => {
    const c = query.compile();
    return db.prepare<O>(c.sql).all(...bindable(c.parameters));
  };
  db.get = <O>(query: Compilable<O>): O | undefined => {
    const c = query.compile();
    return db.prepare<O>(c.sql).get(...bindable(c.parameters));
  };
  db.run = (query: Compilable<unknown>) => {
    const c = query.compile();
    return db.prepare(c.sql).run(...bindable(c.parameters));
  };
}

// ---- the migration chain ----------------------------------------------------

// Every change to the schema, in order, executed by Kysely's `Migrator`. The
// migrator writes each applied entry's name into `schema_migration` (and takes a
// row in `schema_migration_lock` while it runs), then executes each entry whose
// name that table does not already contain. That table is what this file did not
// have before: a migration can now read whether it has already been applied
// instead of deducing it from the current column list, which is why a dropped
// column stays dropped.
//
// `0000_baseline` is the one entry that does not work that way. It contains the
// schema as it was defined when the ledger was added, and it executes the same
// idempotent statements that produced every existing install: the
// `CREATE TABLE IF NOT EXISTS` block, the column-at-a-time `MIGRATIONS` table,
// and the one-time data migrations, each of which tests for its own work first.
// It must be safe to execute against an already-migrated database, because an
// install created before the ledger records nothing about which of those
// statements ran. Every entry after it executes exactly once and without such a
// test, because the ledger answers that question.
//
// Each migration receives the executing Kysely instance (`kdb`) and builds its
// statements on it. The baseline also uses the better-sqlite3 handle directly,
// for the two things the builder cannot express: `SCHEMA` is a single
// multi-statement script, and the one-time data migrations below are existing
// synchronous functions that read rows and write files. Rewriting those is
// separate work from adopting the migrator.
type MigrationContext = { attachmentsDir: string | null };

// Does this database have that column? Only for the case the ledger cannot
// answer: a column that some installs have and others never did, because the
// code declaring it was deleted before anything dropped it. Not a replacement
// for the ledger, which answers "has this migration already run".
function hasColumn(db: Db, table: string, column: string): boolean {
  return db.prepare<{ name: string }>(`PRAGMA table_info(${table})`).all()
    .some((c) => c.name === column);
}

// Rebuilds a table under the same name with per-column CHECK and REFERENCES
// constraints added. SQLite cannot add either to an existing table, so this is
// the rebuild procedure from https://sqlite.org/lang_altertable.html#otheralter:
// create the new definition under a temporary name, copy every row, drop the
// old table, rename the new one, and recreate the indexes. The column list,
// types, NOT NULL, defaults and primary key are read from the table itself
// rather than restated, so the copy has exactly the columns the table has on
// this install. The new definition has only the constraints in `rules`: a CHECK
// or REFERENCES the table already had is not kept, so a later rebuild of the
// same table must restate them.
//
// Before copying, each CHECK is tested against the existing rows, so a value
// outside the allowed set is reported by table, column and value instead of as
// a bare constraint failure. The caller turns foreign keys off and holds the
// transaction, because SQLite cannot change foreign_keys inside one.
type ColumnRules = Record<string, { check?: string; references?: string }>;
function rebuildTable(db: Db, table: string, rules: ColumnRules) {
  const cols = db.prepare<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>(
    `PRAGMA table_xinfo(${table})`,
  ).all();
  const names = cols.map((c) => c.name);
  for (const col of Object.keys(rules)) {
    if (!names.includes(col)) throw new Error(`${table}.${col} does not exist`);
  }
  for (const [col, rule] of Object.entries(rules)) {
    if (!rule.check) continue;
    const bad = db.prepare<{ v: unknown; n: number }>(
      `SELECT "${col}" AS v, count(*) AS n FROM "${table}" WHERE NOT (${rule.check}) GROUP BY "${col}"`,
    ).all();
    if (bad.length) {
      throw new Error(`${table}.${col} holds values outside its allowed set: ${bad.map((b) => `${JSON.stringify(b.v)} (${b.n} rows)`).join(', ')}`);
    }
  }
  const create = db.prepare<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE type='table' AND name=?`).get(table)!.sql;
  const autoincrement = /AUTOINCREMENT/i.test(create);
  const indexes = db.prepare<{ sql: string }>(
    `SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL`,
  ).all(table).map((r) => r.sql);
  const defs = cols.map((c) => [
    `"${c.name}"`,
    c.type,
    c.pk ? `PRIMARY KEY${autoincrement ? ' AUTOINCREMENT' : ''}` : '',
    c.notnull ? 'NOT NULL' : '',
    c.dflt_value != null ? `DEFAULT ${c.dflt_value}` : '',
    rules[c.name]?.check ? `CHECK (${rules[c.name].check})` : '',
    rules[c.name]?.references ? `REFERENCES ${rules[c.name].references}` : '',
  ].filter(Boolean).join(' '));
  const list = names.map((n) => `"${n}"`).join(', ');
  db.exec(`CREATE TABLE "${table}__rebuild" (${defs.join(', ')})`);
  db.exec(`INSERT INTO "${table}__rebuild" (${list}) SELECT ${list} FROM "${table}"`);
  db.exec(`DROP TABLE "${table}"`);
  db.exec(`ALTER TABLE "${table}__rebuild" RENAME TO "${table}"`);
  for (const sql of indexes) db.exec(sql);
}

// `column IN (...)`, or also NULL when the column is nullable.
function oneOf(column: string, values: readonly string[], nullable = false) {
  const set = `"${column}" IN (${values.map((v) => `'${v}'`).join(', ')})`;
  return nullable ? `"${column}" IS NULL OR ${set}` : set;
}

// The migrations that free enough pages to be worth returning to the
// filesystem. The migrator reports which entries it executed, and openDb runs
// VACUUM when that list intersects this set.
const RECLAIMS = new Set([
  '0001_drop_dead_columns',
  '0004_move_activity_log_to_its_own_table',
  '0006_declare_foreign_keys_and_value_checks',
]);

function chain(db: Db, ctx: MigrationContext): Record<string, Migration> {
  return {
    '0000_baseline': {
      async up(kdb) {
        db.exec(SCHEMA);
        migrateScrollTopPerTab(db); // before migrate(): renames the column it would otherwise add empty
        migrate(db);
        migrateThreadNullableAnchor(db); // after migrate(): the rebuild copies the ALTERed columns too
        migrateProjects(db);
        migrateProjectOrder(db);
        migrateHostPorts(db);
        migrateInlineScreenshots(db, ctx.attachmentsDir);
        // A widget is a Markdown attachment now, not a row: copy any row a
        // pre-existing DB still has into the message it was rendering under,
        // then drop the table that stored it.
        migrateWidgetRowsIntoMessages(db);
        await kdb.schema.dropTable('widget').ifExists().execute();
        // Same move, for the other kind of demo: a live demo is an attached
        // archive rather than a command to re-run in a container that no longer
        // exists, so keep the one durable thing an old row held (its poster) and
        // drop the table.
        migratePreviewPostersIntoMessages(db);
        await kdb.schema.dropTable('preview').ifExists().execute();
        // The app-usage-events proof-of-concept (project.viewed/tab_viewed,
        // request.created) was deleted as unused, and so was the error_event
        // table next to it: drop either one a pre-existing DB still has.
        await kdb.schema.dropTable('metric_event').ifExists().execute();
        await kdb.schema.dropTable('error_event').ifExists().execute();
      },
    },

    // The columns nothing reads any more: task.progress, orphaned when 85dcd2b
    // deleted the tool that wrote it; task.docker_enabled, vestigial since every
    // task started running Docker-in-Docker unconditionally; task.host_port_base,
    // unused since a live demo became an attachment built on its own port;
    // github_pr.scroll_top, declared and never wired up; and four that were
    // written but never read. github_pr.number repeats the number already in the
    // row's id, and github_pr.fetched_at was set after each fetch but never
    // consulted. signal.seq is the in-container server's counter, which restarts
    // with every server process, and signal.ts records the same moment as
    // signal.created_at. All of them are gone from rows.ts as of this migration,
    // so the compiler refuses any query that names them, and this migration only
    // has to update the databases that already exist.
    //
    // Each drop asks first, for a reason that is not the one the ledger
    // replaces. SQLite has no `DROP COLUMN IF EXISTS`, and which of these
    // a given database has depends on how old it is: `task.progress` only
    // exists on installs that predate 85dcd2b deleting it from the schema, and
    // `github_pr.scroll_top` is not re-added by anything once gone. Asking
    // makes the migration idempotent, so a chain replayed against a
    // half-migrated database finishes instead of failing. Whether it runs *at
    // all* is still the ledger's answer, not a guess from the schema's shape.
    '0001_drop_dead_columns': {
      async up(kdb) {
        // SQLite refuses to drop an indexed column, and idx_github_pr_project
        // covers github_pr.number, so the index is dropped first and recreated on
        // project_id, the only part of it any query uses.
        await kdb.schema.dropIndex('idx_github_pr_project').ifExists().execute();
        for (const [table, column] of [
          ['task', 'progress'],
          ['task', 'docker_enabled'],
          ['task', 'host_port_base'],
          ['github_pr', 'scroll_top'],
          ['github_pr', 'number'],
          ['github_pr', 'fetched_at'],
          ['signal', 'seq'],
          ['signal', 'ts'],
        ] as const) {
          if (hasColumn(db, table, column)) {
            await kdb.schema.alterTable(table).dropColumn(column).execute();
          }
        }
        await kdb.schema.createIndex('idx_github_pr_project').ifNotExists()
          .on('github_pr').column('project_id').execute();
      },
    },

    // Eight queries look up a request's turns by task_id: the running turn in
    // getTask's listing subqueries, the latest turn for Retry and for signal
    // checks, the container idle clock at boot. The only index on turn was
    // (status, enqueued_at), so every query that filters by task_id alone read
    // the whole table. (task_id, enqueued_at) also serves the "latest turn"
    // orderings, which sort by enqueued_at.
    '0002_index_turns_by_request': {
      async up(kdb) {
        await kdb.schema.createIndex('idx_turn_task').ifNotExists()
          .on('turn').columns(['task_id', 'enqueued_at']).execute();
      },
    },

    // host_port.owner_kind told task blocks from Live Revision and live demo
    // blocks. Task containers stopped reserving ports, and the baseline released
    // their blocks, so every row now holds 'live_revision' and the owner key alone
    // identifies a reservation. SQLite refuses to drop an indexed column, so the
    // unique index is dropped first and recreated on owner_key.
    '0003_key_host_ports_by_owner': {
      async up(kdb) {
        if (!hasColumn(db, 'host_port', 'owner_kind')) return;
        await kdb.schema.dropIndex('host_port_owner').ifExists().execute();
        await kdb.schema.alterTable('host_port').dropColumn('owner_kind').execute();
        await kdb.schema.createIndex('host_port_owner').unique().ifNotExists()
          .on('host_port').column('owner_key').execute();
      },
    },

    // task.activity_log held the tool-by-tool agent log, snapshotted on
    // Adopt/Merge, and was usually the largest value in a task row while being
    // read in exactly one place, the finished request's activity view. Every
    // query that selected whole task rows had to leave it out by hand. It moves
    // to a table of its own, deleted with its request through the foreign key.
    '0004_move_activity_log_to_its_own_table': {
      async up(kdb) {
        await kdb.schema.createTable('task_activity_log').ifNotExists()
          .addColumn('task_id', 'text', (c) => c.primaryKey().references('task.id').onDelete('cascade'))
          .addColumn('items', 'text', (c) => c.notNull())
          .execute();
        if (!hasColumn(db, 'task', 'activity_log')) return;
        db.exec(`INSERT OR IGNORE INTO task_activity_log (task_id, items)
                 SELECT id, activity_log FROM task WHERE activity_log IS NOT NULL`);
        await kdb.schema.alterTable('task').dropColumn('activity_log').execute();
      },
    },

    // task.waiting_for was documented as 'human' | 'slot' | NULL, but only
    // 'human' (set by ask_human) and NULL were ever written, and every reader
    // compares against 'human'. It becomes the flag it always was.
    '0005_replace_waiting_for_with_a_flag': {
      async up(kdb) {
        if (!hasColumn(db, 'task', 'is_waiting_on_user')) {
          await kdb.schema.alterTable('task')
            .addColumn('is_waiting_on_user', 'integer', (c) => c.notNull().defaultTo(0)).execute();
        }
        if (!hasColumn(db, 'task', 'waiting_for')) return;
        db.exec(`UPDATE task SET is_waiting_on_user = 1 WHERE waiting_for = 'human'`);
        await kdb.schema.alterTable('task').dropColumn('waiting_for').execute();
      },
    },

    // Foreign keys and value checks, which SQLite can only add by rebuilding a
    // table (see rebuildTable).
    //
    // The foreign keys make a request's rows depend on it: deleting a task now
    // deletes its turns, signals, threads, messages, side questions, check runs
    // and suggestions, and through those the comments and side messages, which
    // deleteTask used to do by hand across nine tables. A suggestion that was
    // turned into another request has its created_task_id set to NULL when that
    // request is deleted. A project's pull request rows and chalkboard are
    // deleted with it; the chalkboard used to be left behind. task.project_id is
    // deliberately not a foreign key: deleteProject deletes a project's requests
    // through deleteTask first, which also removes their containers and
    // workspaces, and a cascade from the project row would skip that.
    //
    // The checks restrict each enumerated column to the values the code writes,
    // the same sets as the unions in rows.ts. The sets are written out here, not
    // read from rows.ts, because a migration has to mean the same thing on every
    // install: adding a value later is a new migration that rebuilds the table
    // with the larger set.
    //
    // Rows whose parent is already gone are deleted first, since nothing can
    // read them and the foreign key check would refuse them.
    '0006_declare_foreign_keys_and_value_checks': {
      async up() {
        const LIFECYCLES = ['DRAFT', 'QUEUED', 'CLARIFYING', 'WORKING', 'AWAITING_REVIEW', 'REBASING', 'ADOPTED', 'MERGED', 'ABANDONED', 'FAILED'];
        const AUTHORS = ['human', 'agent'];
        const task = 'task(id) ON DELETE CASCADE';
        db.exec('PRAGMA foreign_keys = OFF');
        try {
          db.exec('BEGIN');
          try {
            for (const t of ['thread', 'side_question', 'turn', 'signal', 'message', 'check_run', 'task_suggestion', 'task_activity_log']) {
              db.exec(`DELETE FROM ${t} WHERE task_id NOT IN (SELECT id FROM task)`);
            }
            db.exec(`DELETE FROM comment WHERE thread_id NOT IN (SELECT id FROM thread)`);
            db.exec(`DELETE FROM side_message WHERE question_id NOT IN (SELECT id FROM side_question)`);
            db.exec(`DELETE FROM github_pr WHERE project_id NOT IN (SELECT id FROM project)`);
            db.exec(`DELETE FROM chalkboard WHERE project_id NOT IN (SELECT id FROM project)`);
            db.exec(`UPDATE task_suggestion SET created_task_id = NULL
                     WHERE created_task_id IS NOT NULL AND created_task_id NOT IN (SELECT id FROM task)`);

            rebuildTable(db, 'task', {
              lifecycle: { check: oneOf('lifecycle', LIFECYCLES) },
              abandoned_from: { check: oneOf('abandoned_from', LIFECYCLES, true) },
              run_state: { check: oneOf('run_state', ['idle', 'running', 'blocked']) },
              mergeability: { check: oneOf('mergeability', ['UNKNOWN', 'CLEAN', 'CONFLICTS']) },
              phase: { check: oneOf('phase', ['building_image', 'launching'], true) },
              vendor: { check: oneOf('vendor', ['claude', 'codex'], true) },
              is_waiting_on_user: { check: '"is_waiting_on_user" IN (0, 1)' },
            });
            rebuildTable(db, 'turn', {
              task_id: { references: task },
              reason: { check: oneOf('reason', ['initial', 'clarify_answers', 'review_batch', 'rebase', 'human_message', 'side_question']) },
              status: { check: oneOf('status', ['queued', 'running', 'done', 'failed']) },
            });
            rebuildTable(db, 'signal', { task_id: { references: task } });
            rebuildTable(db, 'thread', {
              task_id: { references: task },
              anchor_side: { check: oneOf('anchor_side', ['LEFT', 'RIGHT']) },
              status: { check: oneOf('status', ['open', 'resolved', 'outdated']) },
              agent_action: { check: oneOf('agent_action', ['reply', 'dispute', 'resolve'], true) },
            });
            rebuildTable(db, 'comment', {
              thread_id: { references: 'thread(id) ON DELETE CASCADE' },
              author: { check: oneOf('author', AUTHORS) },
            });
            rebuildTable(db, 'message', {
              task_id: { references: task },
              author: { check: oneOf('author', AUTHORS) },
              // 'reply' was written by the removed non-terminal reply tool. Older
              // databases still hold such rows and the app still renders them.
              kind: { check: oneOf('kind', ['request', 'answer', 'review', 'rebase', 'questions', 'reply', 'submission', 'commits', 'integration']) },
            });
            rebuildTable(db, 'side_question', { task_id: { references: task } });
            rebuildTable(db, 'side_message', {
              question_id: { references: 'side_question(id) ON DELETE CASCADE' },
              author: { check: oneOf('author', AUTHORS) },
            });
            rebuildTable(db, 'check_run', {
              task_id: { references: task },
              status: { check: oneOf('status', ['pending', 'running', 'passed', 'failed', 'error']) },
            });
            rebuildTable(db, 'task_suggestion', {
              task_id: { references: task },
              created_task_id: { references: 'task(id) ON DELETE SET NULL' },
            });
            rebuildTable(db, 'github_pr', { project_id: { references: 'project(id) ON DELETE CASCADE' } });
            rebuildTable(db, 'chalkboard', { project_id: { references: 'project(id) ON DELETE CASCADE' } });

            const broken = db.prepare('PRAGMA foreign_key_check').all();
            if (broken.length) throw new Error(`foreign key check failed: ${JSON.stringify(broken.slice(0, 5))}`);
            db.exec('COMMIT');
          } catch (e) {
            db.exec('ROLLBACK');
            throw e;
          }
        } finally {
          db.exec('PRAGMA foreign_keys = ON');
        }
      },
    },

    // The model a request's agent can consult through Claude Code's advisor
    // tool (design/advisor-spike.md), chosen in the new-request form like model
    // and effort. NULL means no advisor, which is every request filed before
    // this column existed.
    '0007_add_task_advisor': {
      async up(kdb) {
        if (hasColumn(db, 'task', 'advisor')) return;
        await kdb.schema.alterTable('task').addColumn('advisor', 'text').execute();
      },
    },
    // The project chalkboard, the drawing surface the detail pane showed with no
    // request selected, was removed from the app, and with it the only reader
    // and writer of this table. The drawings saved in it are deleted with it.
    '0008_drop_chalkboard': {
      async up(kdb) {
        await kdb.schema.dropTable('chalkboard').ifExists().execute();
      },
    },
  };
}

// The migrator does NOT open a transaction around a migration here:
// `SqliteAdapter` reports `supportsTransactionalDdl: false`, and the migrator
// only opens one when the adapter reports true. So a migration that throws part
// way through leaves its completed statements applied and writes no ledger row,
// and the next launch executes it again. That is why each entry above is written
// to be safe to execute twice.
async function runMigrations(db: Db, ctx: MigrationContext): Promise<void> {
  // The one Kysely instance with a connection, for the one caller that needs
  // one: the migrator executes its statements through the instance it is given,
  // so it cannot use `q`. `SqliteDialect` accepts the better-sqlite3 handle
  // directly. There is deliberately no `kdb.destroy()` afterwards, because
  // `SqliteDriver.destroy` closes the database it was given, and openDb returns
  // that same database to its caller.
  //
  // The cast reconciles two type declarations of one object:
  // `@types/better-sqlite3` declares `all(...params)` and Kysely's
  // `SqliteDatabase` declares `all(params[])`. better-sqlite3 accepts both at
  // run time, so neither declaration is wrong and neither is assignable to the
  // other.
  const kdb = new Kysely<Database>({
    dialect: new SqliteDialect({ database: db as unknown as KyselySqliteDatabase }),
  });
  const migrator = new Migrator({
    db: kdb,
    provider: { getMigrations: async () => chain(db, ctx) },
    // Our own names rather than `kysely_migration`: the ledger describes this
    // schema, and nothing else in it is named after the library that writes it.
    migrationTableName: 'schema_migration',
    migrationLockTableName: 'schema_migration_lock',
  });
  const { error, results } = await migrator.migrateToLatest();
  if (error) {
    const failed = results?.find((r) => r.status === 'Error')?.migrationName ?? 'unknown';
    throw new Error(`migration ${failed} failed: ${errorMessage(error)}`, { cause: error });
  }
  // Outside the migrator, because SQLite refuses to VACUUM inside a transaction,
  // and needed at all because DROP COLUMN marks pages free for reuse instead of
  // shrinking the file. Runs on the launch that applies such
  // a migration and on no later one.
  if (results?.some((r) => r.status === 'Success' && RECLAIMS.has(r.migrationName))) {
    db.exec('VACUUM');
  }
}

// Async because the migrator is: every method of Kysely's driver returns a
// promise, so callers must await this. Opening the file is still synchronous,
// because better-sqlite3 is.
export async function openDb(
  dbPath: string,
  { attachmentsDir = null }: { attachmentsDir?: string | null } = {},
): Promise<Db> {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  // The one place the row types are asserted over the handle. better-sqlite3's
  // `prepare` returns a statement whose rows are `unknown`; `Db` is the same
  // handle with each query stating which type from rows.ts it selects. The
  // assertion is made here instead of at each of the two hundred call sites.
  const db = new Sqlite(dbPath) as unknown as Db;
  attachKysely(db);
  db.exec('PRAGMA journal_mode = WAL;');
  // Set explicitly rather than inherited. better-sqlite3 compiles SQLite with
  // `SQLITE_DEFAULT_WAL_SYNCHRONOUS=1`, so this statement changes nothing today;
  // it is here so that the durability of a commit is decided in this file rather
  // than by a compile flag in a dependency. NORMAL is the usual setting to pair
  // with WAL: a committed transaction still survives the process exiting, and
  // only power loss can discard the most recent commits. FULL, which node:sqlite
  // used, calls fsync on every commit, so every single-row write waits for the
  // disk.
  db.exec('PRAGMA synchronous = NORMAL;');
  await runMigrations(db, { attachmentsDir });
  return db;
}
