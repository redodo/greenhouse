import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config as defaultConfig } from './config.ts';
import { openDb, q } from './db.ts';
import { sql } from 'kysely';
import type { Updateable } from 'kysely';
import type { Database } from './schema.ts';
import type { LspQueryParams } from './lsp.ts';
import type {
  Author,
  CheckStatus,
  Lifecycle,
  Mergeability,
  MessageKind,
  ProjectRow,
  Side,
  SideQuestionRow,
  TaskRow,
  TurnReason,
  TurnRow,
} from './rows.ts';
import {
  run, isRunning, stop, rm, rmWorkspace, pause, unpause, isPaused, spawnPodman,
  ensureImage, ensureProjectImage, validateProjectContainerfile, getInstalledClaudeVersion,
} from './podman.ts';
import { inAgentNamespace } from './agent-namespace.ts';
import { SignalWatcher } from './signals.ts';
import { captureAgentDisplay, captureDisplayVideo, hasDesktop, predatesVideoCapture } from './agent-display.ts';
import { ensureContextStaging, removeContextStaging } from './context-mounts.ts';
import type { Signal, SignalPayloads, SignalType } from './signals.ts';
import { ClaudeSession } from './claude-session.ts';
import { CodexSession } from './codex-session.ts';
import type { CodexCredential } from './codex-session.ts';
import { vendorOf } from './agent-session.ts';
import type { AgentEvent, AgentSession, Vendor } from './agent-session.ts';
import { fetchLatestCliVersion } from './agent-cli.ts';
import {
  CODEX_HOME,
  CODEX_MEMORY_DIR,
  codexHomeOnHost,
  codexModelName,
  defaultCodexModel,
  FALLBACK_CODEX_MODELS,
  renderCodexConfig,
} from './codex-config.ts';
import { codexAccessToken, fetchCodexUsage, tokensFromAuthJson } from './codex-auth.ts';
import type { CodexTokens } from './codex-auth.ts';
import { LspManager } from './lsp.ts';
import { buildInjectedMessage, buildPrompt, buildSideQuestionPrompt, NUDGE_PROMPT, SIDE_QUESTION_NUDGE } from './prompts.ts';
import type { PromptExtra } from './prompts.ts';
import { extractUrl } from './token.ts';
import {
  readAccounts,
  writeAccounts,
  newAccountId,
  publicAccount,
  isRunnable,
  defaultAccountId,
  accountVendor,
  reissueAccount,
} from './accounts.ts';
import type { Account, CodexLoginAccount, ClaudeLoginAccount } from './accounts.ts';
import { accessTokenFor, usageAccounts, usageForAccount } from './claude-usage.ts';
import type { Usage } from './claude-usage.ts';
import { fetchLatestClaudeVersion } from './claude-version.ts';
import { readSettings, writeSettings } from './settings.ts';
import { readChecksConfig, hasChecksConfig } from './checks.ts';
import { modelDisplayName, FAST_MODE_MODEL, claudeModelArgs } from './model-name.ts';
import {
  git,
  structuredDiff,
  mergeability,
  hostGitAuthor,
  adopt,
  mergeToBase,
  forceApplyToBranch,
  preserveTaskRevision,
  MergeConflictError,
  migrateLine,
  migrateFile,
  lineMap,
  identityLineMap,
  commitList,
  commitChangelog,
  commitDiff,
  fileLinesAtCommit,
  materializeRevision,
  resolveHostRepoDir,
  resolveRef,
  resolveBaseSha,
  cloneForkVerdict,
  partialCloneMarker,
  currentBranch,
  resolveBaseTip,
  listBranches as gitListBranches,
  readProjectContainerfile,
  readProjectDepManifests,
  readProjectLspServers,
  readProjectConfigFile,
  listTrackedFiles,
  searchWorkingTree,
  resolveCommitish,
  listFilesAtRevision,
  readFileAtRevision,
  readBlobAtRevision,
  readFileLinesAtRevision,
  filterFilenames,
  searchAtRevision,
  baseRemote,
  fetchRemotesFor,
  resolveProjectConfigFile,
} from './git.ts';
import { countTree } from './scc.ts';
import { labelArgs, listAllContainers, listRunningContainers } from './containers.ts';
import type { RunningContainer } from './containers.ts';
import { distillLog } from './activity.ts';
import {
  demoPath,
  extractAttachments,
  mountEmbeddedAttachments,
  readActivityImage,
  removeStoredAttachments,
  storeActivityImage,
  storeActivityImageFile,
  storedAttachmentNames,
} from './attachments.ts';
import { buildRequestIndex, excerpt } from './request-index.ts';
import { prepareMessages, rankRequests, type PreparedText, type SearchResult } from './request-search.ts';
import {
  fetchPrObjects,
  githubRepoFor,
  ghAuthStatus,
  listPullRequests,
  prHeadRef,
} from './github.ts';
import type { GitHubRepo, PullRequest } from './github.ts';
import type { CommitSummary, DiffFile } from './git.ts';
import {
  LOCAL_CONFIG_ENTRIES,
  localConfigDir,
  localConfigPath,
  projectConfigDir,
  validateLocalConfigFile,
} from './project-config.ts';
import { BuildLogFeed } from './build-log.ts';
import {
  LIVE_REVISION_CONTAINERFILE,
  LiveRevisionManager,
  desktopSockets,
  resolveLiveRevisionContainerfile,
} from './live-revision.ts';
import type { LaunchedRevision, LiveRevisionSource, LiveRevisionStatus } from './live-revision.ts';
import { LIVE_VIEW_FILE, LiveViewManager, parseLiveViewConfig, reapLiveViewLeftovers } from './live-view.ts';
import type { LiveViewConfig, LiveViewStatus } from './live-view.ts';
import { errorCode, errorMessage } from './errors.ts';

const sleep = (ms: number) => new Promise<any>((r) => setTimeout(r, ms));
const now = () => Date.now();

// CI-checks tuning (design/orchestrator.md §12): hard per-check wall-clock cap
// (bounds a hung/interactive command), how much of each check's combined
// stdout+stderr we keep (the tail, where failures usually are), and how often
// a running check's partial output is persisted/broadcast for live tailing
// (§"CI check output side sheet" below).
// The lifecycles a task still has a live container and clone behind it in: an
// integrated (ADOPTED/MERGED) request has neither, so anything that wants to run
// something in the container — a checks run, the reviewer's own terminal — is
// confined to these.
const LIVE_CONTAINER_LIFECYCLES = ['WORKING', 'AWAITING_REVIEW', 'REBASING'];

const CHECK_TIMEOUT_MS = 10 * 60 * 1000;
const CHECK_OUTPUT_MAX = 16 * 1024;
const CHECK_STREAM_INTERVAL_MS = 200;

// How often the live token/cost counters of a running turn are broadcast. Same
// reasoning as a check's live output above: it's a monotonic number rendered as
// text, and `addUsage` moves it once per assistant message — a few hundred times
// a turn. See emitUsage.
const USAGE_EVENT_INTERVAL_MS = 250;

// How much context a Claude Code session is holding, read off one `assistant`
// stream event: every token that message's request carried in its prompt,
// whether it was cached or not (uncached + newly-cached + cache-read). That sum
// *is* the prompt's length — the same number Claude Code's own /context reports
// — so the newest main-chain message's value is the session's context size right
// now. It goes down as well as up (a compaction shrinks the prompt), which is
// why it's kept as a level rather than accumulated like the token counters.
//
// null = this event says nothing about the session's context, so leave the last
// known value alone: a subagent (Task tool) message carries its own, much
// smaller context (`parent_tool_use_id` set — see ClaudeSession's header) and
// would otherwise stomp the session's, and an event with no usage at all (the
// terminal `result`, which only brings cost) measures nothing.
// The Claude stream helpers moved to claude-stream.ts (so ClaudeSession can
// classify its own turns without importing the orchestrator), re-exported here
// because the tests and older imports still reach for them at this path.
export { sessionContext, rateLimitFromResult, parseResetClock } from './claude-stream.ts';
export type { UsageEvent } from './claude-stream.ts';

// A Codex account's stored credential as the auth helpers take it.
function codexTokensOf(a: CodexLoginAccount): CodexTokens {
  return {
    accessToken: a.accessToken,
    refreshToken: a.refreshToken,
    accountId: a.accountId,
    planType: a.planType ?? null,
    expiresAt: a.expiresAt || 0,
  };
}

// The task-row columns that make a `task:updated` fat, and that a genuine update
// (a commit, a lifecycle move, a mergeability recompute) almost never touches:
// the human's request — long-form prose with code snippets in it, and on any row
// written before a paste became a store URL, their screenshots as inline `data:`
// URIs too, so megabytes — and the last ask_human/submit_for_review payload.
// `emitTask` withholds each one until it actually changes; everything else about
// the row still goes out every time. See taskUpdatePayload. (The agent's activity
// log, the other large value, is not a task column at all: it is stored in
// task_activity_log and served by getActivity.)
const BULK_TASK_FIELDS = ['request_text', 'pending_payload'];

// The one lifecycle each of those columns is *for*, past which the app has no
// surface that reads it (see appTaskRow): a DRAFT's request text is what the draft
// editor edits, and a CLARIFYING task's pending payload is the legacy fallback for
// questions asked before the conversation table existed. Both hold agent- or
// human-authored text with attachments in it, so on a real install they are the
// two biggest columns in the table — and every launch was sending all of both.
const APP_ROW_LIFECYCLE = { request_text: 'DRAFT', pending_payload: 'CLARIFYING' };

// Every column of the task table, for the queries that select them all by name
// (listAppTaskRows). `satisfies` makes this exhaustive in both directions: a
// column added to TaskRow and not listed here, or listed here and not in
// TaskRow, is a compile error.
const TASK_COLUMN_SET = {
  id: true,
  title: true,
  request_text: true,
  base_branch: true,
  host_gitdir: true,
  project_id: true,
  session_id: true,
  session_started: true,
  container: true,
  workspace_dir: true,
  context_dirs: true,
  model: true,
  resolved_model: true,
  effort: true,
  advisor: true,
  account_id: true,
  vendor: true,
  adopted_branch: true,
  adopted_sha: true,
  adopted_base_sha: true,
  paused: true,
  system_paused: true,
  unread: true,
  viewed_files: true,
  viewed_hunks: true,
  draft_saved: true,
  lifecycle: true,
  abandoned_from: true,
  run_state: true,
  phase: true,
  is_waiting_on_user: true,
  mergeability: true,
  tokens_used: true,
  cache_read_tokens: true,
  input_tokens: true,
  output_tokens: true,
  cache_creation_tokens: true,
  context_tokens: true,
  cost_usd: true,
  head_commit: true,
  pending_payload: true,
  blocked_until: true,
  error: true,
  created_at: true,
  updated_at: true,
  conversation_scroll_top: true,
  commits_scroll_top: true,
  checks_scroll_top: true,
  files_scroll_top: true,
  tip: true,
} satisfies Record<keyof TaskRow, true>;
const TASK_COLUMNS = Object.keys(TASK_COLUMN_SET) as (keyof TaskRow)[];

// The request as it was filed, as one SQL expression over `task` — the single
// definition `filedRequestText` and `listRequestRows` both read it through, so a
// one-row read and a whole-page read can't drift apart on what "the request" is.
// The request as the human filed it, as one SQL expression: `request_text`
// while the task is a DRAFT, and the conversation's opening message after that.
// A `sql` fragment rather than a builder chain because it is a correlated
// subquery inside a CASE inside a COALESCE, which reads far better as the SQL it
// is; `.as('text')` gives it a typed name wherever it is selected.
const filedRequestText = sql<string>`
  COALESCE(
    CASE WHEN task.lifecycle = 'DRAFT' THEN task.request_text
         ELSE (SELECT body FROM message
                WHERE message.task_id = task.id AND message.kind = 'request'
                ORDER BY message.created_at, message.rowid LIMIT 1) END,
    task.request_text, '')`;

// Request references (resolveRequestRefs): how many candidate tokens one rendered
// message may ask about — a bound on the work a pasted wall of shas can cost —
// and how much of the referenced request's own text its hovercard carries.
const REQUEST_REF_MAX = 32;
const REQUEST_REF_EXCERPT_CHARS = 280;

// Limit the CLI login output retained while waiting for browser authorization.
const SETUP_OUTPUT_MAX = 256 * 1024;

const tailString = (s: string, max: number) => (s.length > max ? s.slice(s.length - max) : s);

// Why a CLI the host was asked to spawn did not start, for the human. Node's
// own wording, `spawn codex ENOENT`, says "not installed" only to a reader who
// knows the errno names.
const launchFailure = (cli: string, e: unknown) =>
  `could not launch '${cli}': ${errorCode(e) === 'ENOENT' ? 'not installed, or not on PATH' : errorMessage(e)}`;

// Append to a buffer that only ever gets read as its last `max` chars, dropping
// anything older. Trimmed lazily at 2×max so a long stream pays one slice per
// `max` chars streamed instead of one per chunk. Used wherever the orchestrator
// reads a stream whose length it does not control — a check's output, the
// `claude auth login` TUI. Retaining the entire stream can exceed the heap
// limit (see podman.ts's run()).
const appendTail = (buf: string, chunk: string, max: number) => {
  const next = buf + chunk;
  return next.length > 2 * max ? next.slice(next.length - max) : next;
};

// Run one check's command inside the task container, capturing exit code +
// output and killing it past `timeoutMs` (podman's run() has no timeout, so we
// grab the child via onSpawn and SIGKILL it). stderr is folded into stdout
// inside the container (`2>&1`) so `onLine` sees output in true chronological
// order — the same interleaving a human watching a real terminal would see —
// rather than two streams we'd otherwise have to stitch back together after
// the fact. Never rejects.
function execCheck(container: string, command: string, timeoutMs: number, onLine: (line: string) => void) {
  return new Promise<any>((resolve) => {
    let timedOut = false;
    let timer: NodeJS.Timeout | null = null;
    run(['exec', container, ...inAgentNamespace(['bash', '-lc', `cd /workspace/repo && (${command}) 2>&1`])], {
      // Only the tail is ever persisted or shown, and the command is arbitrary
      // (`bun run build`, a test suite, a docker build) with a ten-minute leash:
      // capture no more than we keep, or a chatty check takes the orchestrator's
      // heap with it.
      maxOut: CHECK_OUTPUT_MAX,
      onSpawn: (p) => {
        timer = setTimeout(() => {
          timedOut = true;
          try {
            p.kill('SIGKILL');
          } catch {
            /* already gone */
          }
        }, timeoutMs);
      },
      onLine,
    }).then((res) => {
      if (timer) clearTimeout(timer);
      resolve({ ...res, timedOut });
    });
  });
}

// How much of a task's activity log (activity.jsonl, one distilled item per
// line, appended for the whole life of the task — and of a turn's raw
// stream-json log, which is every event Claude Code emitted) is read back for
// the activity feed. These files grow with how much the agent does, so reading
// one whole (then handing it to the renderer, or snapshotting it into the DB on
// adopt/merge) grows with it; the feed is a "what is it doing" tail anyway.
const ACTIVITY_TAIL_BYTES = 4 * 1024 * 1024;

// The last `maxBytes` of a file, as utf8, dropping a leading partial line when
// the file was longer than that (so the caller only ever sees whole lines).
// Throws like readFileSync when the file isn't there.
function readFileTail(filePath: string, maxBytes: number) {
  const size = fs.statSync(filePath).size;
  if (size <= maxBytes) return fs.readFileSync(filePath, 'utf8');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    fs.readSync(fd, buf, 0, maxBytes, size - maxBytes);
    const text = buf.toString('utf8');
    const nl = text.indexOf('\n');
    return nl < 0 ? '' : text.slice(nl + 1);
  } finally {
    fs.closeSync(fd);
  }
}

// A composed request text carries its attachments as a *trailing* block of
// Markdown lines — a pasted screenshot as an image, a dropped file as a link to
// the attachments store — which the compose form splits back off when it reopens
// a draft (app/src/renderer/src/attachments.tsx's withAttachments /
// splitAttachments). This is the one shape of that convention this side needs to
// know: a block appended to a draft goes *before* it, or those lines stop being
// trailing and the form shows them as raw Markdown instead of as thumbnails.
const ATTACHMENT_LINE = /^(?:!\[screenshot\]\(.+\)|\[[^\]]+\]\((?:data:[^)]+|attachment:\/\/[^)]+)\))$/;

// `existing` request text with `block` added after its body, keeping any
// attachment block last. Exported for its own test.
export function appendToRequestText(existing: string | null | undefined, block: string) {
  const lines = String(existing ?? '').replace(/\n+$/, '').split('\n');
  let end = lines.length;
  while (end > 0 && ATTACHMENT_LINE.test(lines[end - 1])) end--;
  const body = lines.slice(0, end).join('\n').trim();
  const attachments = lines.slice(end);
  const out = body ? [body, '', block] : [block];
  if (attachments.length) out.push('', ...attachments);
  return `${out.join('\n')}\n`;
}

// Two persisted context_dirs columns (JSON arrays, or null before anything was
// written) holding the same dirs in the same order — how pruneEmptyDrafts tells
// a draft still carrying its project's inherited defaults from one the human
// edited the dirs of.
function sameDirs(a: string | null, b: string | null) {
  const parse = (raw: string | null) => {
    try {
      const arr = JSON.parse(raw || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  };
  const [x, y] = [parse(a), parse(b)];
  return x.length === y.length && x.every((d: string, i) => d === y[i]);
}

// Which field of each signal type may carry image attachments (mcp-contract.md
// §7) — copied out of the container into the attachments store in applySignal,
// before the payload is stored. All are Markdown-image text fields except the
// last two, which are bare srcs handled separately.
const ATTACHMENT_FIELDS: Partial<Record<SignalType, string>> = {
  ask_human: 'context',
  submit_for_review: 'reply',
  reply_to_comment: 'text',
  dispute_comment: 'reasoning',
  answer_side_question: 'answer',
  add_comment: 'body',
};

// Every column that can name a file in the attachments store, and how to reach
// one request's own rows in it — what `reclaimAttachments` reads twice over:
// once against the request being deleted, to learn which files it referenced,
// and once against everything left, to find which of those nothing references
// any more. A column missing here means a leaked file, and a column listed that
// holds something else entirely just never matches the `attachment://` shape.
//
// A `null` scope is a column no request owns — a project's icon, which the human
// picks in Project settings. It has no place in "which files did *this request*
// reference" (taskAttachmentNames skips it), and every place in "does anything
// still name this file", which is what keeps a request's deletion from unlinking
// the picture a project is currently wearing.
const ATTACHMENT_REF_COLUMNS: [string, string, string | null][] = [
  ['task', 'request_text', 'id=?'],
  ['task', 'pending_payload', 'id=?'],
  ['message', 'body', 'task_id=?'],
  ['message', 'payload', 'task_id=?'],
  ['comment', 'body', 'thread_id IN (SELECT id FROM thread WHERE task_id=?)'],
  ['side_message', 'body', 'question_id IN (SELECT id FROM side_question WHERE task_id=?)'],
  ['turn', 'prompt', 'task_id=?'],
  ['signal', 'payload', 'task_id=?'],
  ['task_suggestion', 'request_text', 'task_id=?'],
  ['project', 'icon', null],
];

// The tools that end a turn (mcp-contract.md §2), and which of them each kind
// of turn may end with. A `side_question` turn explains a piece of code — it
// must not be able to submit the branch for review or park the task on a
// clarification — and no other kind of turn has an open question to answer.
// The in-container MCP server refuses a mismatched call up front so the agent
// can fix it inside the turn (mcp-contract.md §3); applySignal enforces the
// same table on arrival, which is the part that actually holds. Non-terminal
// tools are unconstrained, and so is a turn reason not listed here.
const TERMINAL_TOOLS = new Set(['ask_human', 'submit_for_review', 'answer_side_question']);
const WORK_TURN_TERMINALS = new Set(['ask_human', 'submit_for_review']);
const TURN_TERMINAL_TOOLS = {
  initial: WORK_TURN_TERMINALS,
  clarify_answers: WORK_TURN_TERMINALS,
  review_batch: WORK_TURN_TERMINALS,
  rebase: WORK_TURN_TERMINALS,
  human_message: WORK_TURN_TERMINALS,
  side_question: new Set(['answer_side_question']),
};

// How long a terminal signal (ask_human/submit_for_review) lets the `claude`
// process exit on its own before applySignal interrupts it, and — separately —
// the grace shutdown/stale-process cleanup gives a process to die before
// SIGKILL. See the kill site for why the terminal interrupt is SIGINT.
const TERMINAL_SIGNAL_GRACE_MS = 5000;

// What sendMessage throws when the agent handed the request back (submitted for
// review, or asked its questions) before the message could be sent. Exported
// because the app matches on it to keep the human's text in the compose box
// instead of reporting a failure: see ConversationComposer.tsx.
export const HANDED_BACK_MESSAGE = 'the agent handed the request back before this was sent';

// The soonest after boot a container idle-stop may fire (resumeContainerIdleStops).
// Most of a restart's containers are already past their timeout, so without a
// floor the sweep would race reconcile()/tick() thawing the ones with a turn to
// replay — this just lets start() settle first; nothing depends on the exact value.
const BOOT_IDLE_STOP_GRACE_MS = 15_000;

// Codebase tab's file viewer refuses to load anything bigger than this —
// keeps a stray binary/log file from freezing the renderer on hljs/DOM work.
const MAX_CODEBASE_FILE_SIZE = 2 * 1024 * 1024;

// An image a Markdown doc in the repo embeds (readCodebaseImage) travels to the
// renderer base64-inlined in one stdio reply, so it gets its own, tighter cap
// than a text file — a doc's diagram is kilobytes, and anything much larger is
// not something to widen the event pipe for. Which extensions count as an image
// mirrors attachments.ts's EXT_MIME (the agent-attachment path) and main's
// ATTACHMENT_MIME: same set, so a `.svg` diagram renders wherever it appears.
const MAX_CODEBASE_IMAGE_SIZE = 4 * 1024 * 1024;
const CODEBASE_IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

// Cap on ripgrep hits returned to the Codebase tab's search — enough to be
// useful, small enough to keep the stdio reply and the rendered list bounded.
const MAX_SEARCH_RESULTS = 500;
// Cap on filename matches shown above the content hits — the tracked-file list
// is finite, but a one-character query can still match most of it.
const MAX_FILENAME_RESULTS = 50;

// Sentinel the Codebase tab uses for "the live working tree" (its default) as
// opposed to a committed revision — treated the same as a null/absent revision.
const WORKTREE_REV = '@worktree';

// How long a project's committed `.greenhouse/lsp.json` registry is reused
// before being re-read from git — see projectLspConfig for why it's cached at all.
const PROJECT_LSP_TTL_MS = 10_000;

// How much of an image build's log is kept, so a caller that joins a build
// already in flight opens on output rather than on the next line to arrive
// (projectImageFor's thunk, and the tail a task's own build carries to the
// conversation — appendImageBuildLog). A tail: the interesting part of a build
// log is its end, and the UI showing it is a scrollback box, not an archive.
const PROJECT_IMAGE_LOG_LINES = 400;
// How often that tail goes out as a `task:image_build` event while a task's
// container image builds. A build prints far more lines than anyone can read (an
// `npm install` alone is thousands), so they're coalesced into one snapshot per
// interval — the same reason emitUsage throttles the token counters.
const IMAGE_BUILD_EVENT_INTERVAL_MS = 300;

// The most agent display video fragments kept for a player that starts
// mid-stream (Orchestrator#displayVideo): ten seconds of them, five times the
// keyframe interval agent-display.ts sets.
const MAX_DISPLAY_FRAGMENTS = 100;
// How long the agent display's video keeps recording after the app last said
// someone is watching it (Orchestrator#watchDisplayVideo). The app says so
// every two seconds while the display is enlarged.
const DISPLAY_VIDEO_LEASE_MS = 6000;

// The agent display's video for a running turn, as Orchestrator#displayVideo
// returns it: the number of the recording it belongs to (each start of one
// gets a new number), its init segment and the media fragments since its last
// keyframe, as base64.
export type DisplayVideoStream = {
  stream: number;
  header: string | null;
  fragments: { seq: number; data: string }[];
};

// A recording of the agent display in progress: what displayVideo returns,
// the last fragment number given out, when someone last said they were
// watching, the timer that checks that, and the function that stops it.
type DisplayVideo = DisplayVideoStream & { seq: number; watchedAt: number; timer: NodeJS.Timeout; stop: () => void };

// One running turn's capture of the agent display: the container, the last
// frame, the video recording while someone watches, and the function that
// stops the frames.
type DisplayCapture = { container: string; frame: string | null; video: DisplayVideo | null; stop: () => void };

// How many pull requests one `gh pr list` page holds. A list is a picker, not an
// archive — "Load more" asks for a bigger page rather than silently truncating.
const PR_PAGE_SIZE = 50;

// One of a review's two viewed-mark maps, off whichever row that source keeps its
// local reading state on. Parsing (and tolerating a corrupt column) is the same
// either way, so only the *storage* is per kind — that's `readMarks` below.
function viewedMarks(src: { readMarks: (c: MarkColumn) => unknown }, column: MarkColumn) {
  try {
    const parsed = JSON.parse(String(src.readMarks(column) ?? '') || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// The kinds of thing a review can be *of*, and how each one answers the five
// questions a read asks. One entry per kind, and the only place any of them is
// spelled out — see Orchestrator#resolveReviewSource for why this is a table of
// bound behaviour rather than a tagged struct every caller re-switches on.
//
// Each entry validates its own source and throws if it can't be resolved (no such
// task, a PR nobody has listed), so a bad source fails at resolve time rather than
// halfway through a read.
// Which review a read is about. Every read command in the protocol takes one of
// these rather than a task id, which is what puts "a pull request review is
// read-only" in the shape of the API: the mutating commands stay taskId-keyed
// and cannot be handed a PR at all. The renderer mirrors this union as
// `ReviewSource` in app/src/renderer/src/sheets.tsx.
// The two columns a review's viewed marks live in, on whichever row holds them.
export type MarkColumn = 'viewed_files' | 'viewed_hunks';

// ---- what the app asks this orchestrator to do -----------------------------
//
// Each of these is one command's arguments. bin/server.ts's table forwards to
// the method rather than restating them
// (`Parameters<Orchestrator['createTask']>[0]`), so these *are* the protocol's
// argument schema, and a change here reaches the app's own typecheck.

export type NewTask = {
  title: string;
  requestText: string;
  baseBranch: string;
  projectId: string;
  // Fork the branch from existing work rather than from the base tip.
  tip?: string | null;
  contextDirs?: string[];
  model?: string | null;
  effort?: string | null;
  accountId?: string | null;
};

// Everything a draft can carry before it is sent. Every field is optional: a
// draft is edited a field at a time, and its autosave sends only what changed.
export type DraftPatch = {
  title?: string;
  requestText?: string;
  baseBranch?: string;
  tip?: string | null;
  contextDirs?: string[];
  model?: string | null;
  effort?: string | null;
  advisor?: string | null;
  accountId?: string | null;
  saved?: boolean;
};

export type ProjectPatch = {
  name?: string;
  contextDirs?: string[];
  memoriesEnabled?: boolean;
  requestQueryEnabled?: boolean;
  githubPrsEnabled?: boolean;
  icon?: string | null;
};

// What a project's icon column may hold (app project-icon.tsx picks one of the
// two): a stored picture, named by the `attachment://img/<uuid>.<ext>` URL
// `save-attachment` answered with, or an emoji, stored as the glyph itself. An
// emoji is a handful of code points once flags, skin tones and zero-width
// joiners are counted, so the cap is generous while still keeping a whole
// sentence out of a 30px disc; anything blank clears the icon back to the disc
// of initials.
const ICON_ATTACHMENT_RE = /^attachment:\/\/img\/[a-f0-9-]+\.[a-z0-9]+$/i;
const ICON_MAX_LENGTH = 24;

export function normalizeProjectIcon(icon: string | null | undefined): string | null {
  const value = String(icon ?? '').trim();
  if (!value) return null;
  if (value.startsWith('attachment://')) {
    if (!ICON_ATTACHMENT_RE.test(value)) throw new Error('not a stored image');
    return value;
  }
  if (/\s/.test(value) || value.length > ICON_MAX_LENGTH) throw new Error('project icon must be one emoji');
  return value;
}

// A review comment as the composer sends it. `line` and `file` fall away as the
// anchor gets coarser: a whole file has no line, a whole commit has neither
// (design/review-view.md §2).
export type NewComment = {
  taskId: string;
  file?: string | null;
  line?: number | null;
  startLine?: number | null;
  side?: Side;
  body: string;
  commit?: string | null;
  author?: Author;
  submitted?: number;
};

// A reviewer's question about a span of code (design/review-view.md §7).
// `questionId` continues an existing chat instead of anchoring a new one.
export type NewSideQuestion = {
  taskId: string;
  questionId?: string | null;
  file: string;
  startLine: number;
  endLine: number;
  snippet?: string;
  body: string;
};

// Every project the app is handed carries its GitHub remote alongside its row.
export type ProjectView = ProjectRow & { github: GitHubRepo | null };

// The running turn's own counters, which getTask selects alongside the task row
// so the live "agent is working" readout shows this turn's usage rather than the
// task's accumulated total. One list defines both the query and its return type,
// so a column cannot be added to one without the other.
const RUNNING_TURN_COLUMNS = [
  'tokens_used', 'cache_read_tokens', 'input_tokens', 'output_tokens',
  'cache_creation_tokens', 'cost_usd',
] as const;

// A task row as getTask returns it. The counters are null when no turn is
// running, which is most of the time.
export type TaskView = TaskRow & {
  [K in (typeof RUNNING_TURN_COLUMNS)[number] as `current_turn_${K}`]: number | null;
};

// The two ends of a review's diff, and the repository holding both. Either end
// can be absent — an adopted task whose base was never recorded, a PR whose
// objects have not been fetched — and reviewCode reports that rather than
// failing, which is why they are nullable here.
export type ReviewRefs = {
  repo: string;
  base: string | null;
  head: string | null;
  adopted?: boolean;
};

export type ReviewSource =
  | { kind: 'task'; taskId: string }
  | { kind: 'pr'; projectId: string; number: number | string };

// The Codebase tab's own arm: a project's working tree, or one revision of it.
export type CodebaseSource = { kind: 'codebase'; projectId: string; revision?: string | null };

// Everything that can render code, which is what a language server or an "Open
// in editor" is asked about.
export type CodeSource = ReviewSource | CodebaseSource;

// A live demo an agent attached (design/live-preview.md), named by the stored URL
// the message carries. It is the one thing the launcher can be *of* that is not a
// revision of the repo, so it is here rather than in CodeSource: there is no tree
// behind it to peek at or open in an editor.
export type DemoSource = { kind: 'demo'; url: string; label?: string };

// What the launcher can be pointed at: a revision of the repo, or an attached
// demo. Mirrored in the preload as `LiveRevisionSource`.
export type LaunchSource = CodeSource | DemoSource;

const REVIEW_SOURCE_KINDS = {
  task(orch: Orchestrator, s: ReviewSource & { kind: 'task' }) {
    const task = orch.getTask(s.taskId);
    if (!task) throw new Error('no such task');
    return {
      kind: 'task',
      key: `task:${task.id}`,
      projectId: task.project_id,
      task,
      // The live clone normally, the recorded refs once adopted (see taskReviewRefs).
      refs: () => orch.taskReviewRefs(task),
      treeDir: () => orch.taskRepoDir(task),
      lsp: () => orch.taskLspSource(task),
      review: () => orch.taskReview(task),
      // Viewed marks live on the task row, and moving them is what a review reload
      // is waiting on — hence the event.
      readMarks: (column: MarkColumn) => task[column],
      writeMarks: (column: MarkColumn, json: string) => {
        orch.updateTask(task.id, { [column]: json });
        orch.emit('thread:updated', { taskId: task.id }); // ReviewView reloads on this
      },
    };
  },
  pr(orch: Orchestrator, s: ReviewSource & { kind: 'pr' }) {
    const project = orch.getProject(s.projectId);
    if (!project) throw new Error('no such project');
    const number = Number(s.number);
    if (!Number.isFinite(number)) throw new Error('a pull request number is required');
    const pr = orch.knownPr(project.id, number);
    if (!pr) throw new Error(`pull request #${number} has not been listed yet`);
    return {
      kind: 'pr',
      key: `pr:${project.id}:${number}`,
      projectId: project.id,
      pr,
      number,
      refs: () => orch.prReviewRefs(project, pr),
      treeDir: () => orch.materializePrRevision(project, pr),
      lsp: () => orch.prLspSource(project, pr),
      review: () => orch.prReview(project, pr),
      readMarks: (column: MarkColumn) => orch.prRow(project.id, number)?.[column],
      // Keyed to the head the marks were taken against, so a force-push resets them
      // rather than showing ticks for a revision that no longer exists. No event:
      // nothing else is watching a PR, and its list refresh is the human's own.
      writeMarks: (column: MarkColumn, json: string) => {
        orch.db.run(
          q.updateTable('github_pr')
            .set({ [column]: json, head_oid: pr.headRefOid ?? null, updated_at: now() })
            .where('id', '=', `${project.id}:${number}`),
        );
      },
    };
  },
};

// Where each kind of code surface's tree sits on disk, for the one thing that
// wants the path itself rather than the bytes: "Open in editor" (see
// Orchestrator#sourceFilePath). The two review sources answer with the treeDir
// they already resolve; the Codebase tab is the human's own repo, and a revision
// picked there is materialized the same way that tab's language server
// materializes it — so every surface that renders code has a real path to hand
// over.
const SOURCE_TREE_DIRS = {
  task: (orch: Orchestrator, s: ReviewSource) => orch.resolveReviewSource(s).treeDir(),
  pr: (orch: Orchestrator, s: ReviewSource) => orch.resolveReviewSource(s).treeDir(),
  codebase: (orch: Orchestrator, s: CodebaseSource) => {
    const project = orch.getProject(s.projectId);
    if (!project) throw new Error('no such project');
    const rev = orch.resolveCodebaseRev(project, s.revision ?? null);
    return rev ? orch.materializeCodebaseRevision(project, rev) : resolveHostRepoDir(project.host_gitdir);
  },
};

// The kinds of thing a Live Revision can be *of* (design/live-revision-spike.md
// §5.1), and how each one names the revision it would build. The same
// one-entry-per-kind table as REVIEW_SOURCE_KINDS above, and for the same reason —
// but a wider union: a Live Revision is offered on the Codebase tab too, which is
// a tree rather than a review.
//
// Each revision entry answers with a `sha` and the repository holding it, which is
// all the launcher needs: the build context is that revision's whole tree
// (live-revision.ts's stageLiveRevisionContext) and the Containerfile is read at
// that same revision. An entry returns `{ reason }` instead when there is nothing
// to launch yet — the button stays visible and disabled, saying that (§5.1).
//
// The `demo` kind is the one that is not of a revision at all: a live demo is an
// archive the agent attached to a message (design/live-preview.md), so it answers
// with `archive` — a file in the attachments store — and no repository. That is
// the whole of what makes it launchable after the request has been integrated,
// since nothing it names can be destroyed by integrating.
// What one entry answers with: the launch's key and label, plus *either* a
// revision (repoDir + sha) or an archive, or a `reason` if there is nothing to
// launch. Named so all four entries share one shape rather than inferring a union
// nothing downstream can narrow.
type ResolvedLaunchSource = Omit<LiveRevisionSource, 'hostPort' | 'overlayDir'>;

// The owner key of a live view's host port reservation (reserveHostPorts).
function liveViewPortKey(taskId: string) {
  return `live-view:${taskId}`;
}

const LIVE_REVISION_SOURCE_KINDS = {
  task(orch: Orchestrator, s: ReviewSource & { kind: 'task' }): ResolvedLaunchSource {
    const task = orch.getTask(s.taskId);
    if (!task) throw new Error('no such task');
    const sha = task.adopted_sha || task.head_commit;
    if (!sha) return { key: `task:${task.id}`, projectId: task.project_id, reason: 'this request has no commit yet' };
    // The clone while there is one, the host repo once the request is integrated
    // and its workspace has been reclaimed — the same fallback taskRepoDir makes,
    // and what lets an adopted request still be launched.
    const clone = orch.cloneRepoDir(task);
    const repoDir =
      !['ADOPTED', 'MERGED'].includes(task.lifecycle) && fs.existsSync(clone)
        ? clone
        : orch.hostRepoDir(task);
    return { key: `task:${task.id}`, label: task.title || task.id, projectId: task.project_id, repoDir, sha };
  },
  codebase(orch: Orchestrator, s: CodebaseSource): ResolvedLaunchSource {
    const project = orch.getProject(s.projectId);
    if (!project) throw new Error('no such project');
    const key = `codebase:${project.id}`;
    // Decision 3 (§2.3): the tab's default is the working tree, which is a tree
    // rather than a revision — so a Live Revision of it would be of something
    // nobody can name, reproduce or share. Pick a revision first.
    if (!s.revision) return { key, projectId: project.id, reason: 'pick a revision to launch one of' };
    const repoDir = resolveHostRepoDir(project.host_gitdir);
    const sha = resolveCommitish(repoDir, s.revision);
    if (!sha) return { key, projectId: project.id, reason: `no such revision: ${s.revision}` };
    return { key: `${key}:${sha}`, label: s.revision, projectId: project.id, repoDir, sha };
  },
  pr(orch: Orchestrator, s: ReviewSource & { kind: 'pr' }): ResolvedLaunchSource {
    const project = orch.getProject(s.projectId);
    if (!project) throw new Error('no such project');
    const number = Number(s.number);
    const pr = orch.knownPr(project.id, number);
    if (!pr) throw new Error(`pull request #${number} has not been listed yet`);
    const key = `pr:${project.id}:${number}`;
    const repoDir = resolveHostRepoDir(project.host_gitdir);
    // Fetches the PR's objects into the human's own repo if they aren't there yet
    // (refs/greenhouse/pr/<n>), exactly as opening its diff does.
    orch.ensurePrObjects(project, repoDir, pr);
    const sha = resolveCommitish(repoDir, pr.headRefOid || prHeadRef(number));
    if (!sha) return { key, projectId: project.id, reason: `#${number}'s head is not in the repo` };
    // The PR's HEAD, deliberately — unlike its `.greenhouse/` config, which the
    // review reads from the base tip so that *browsing* a PR runs nothing of the
    // author's. Launching is the explicit act, and it rests on trusting whoever
    // opened the pull request rather than on containment (§7, decision 6).
    return { key: `${key}:${sha}`, label: `#${number}`, projectId: project.id, repoDir, sha };
  },
  // A live demo the agent attached, named by the stored URL the message carries
  // (`attachment://demo/<uuid>.tgz?poster=…&path=…`). The archive is immutable
  // and so is the URL, which is why the key can be the uuid: relaunching the same
  // demo is a cache hit, and two demos are never one image.
  demo(orch: Orchestrator, s: DemoSource): ResolvedLaunchSource {
    const ref = parseStoredDemoUrl(s.url);
    if (!ref) return { key: `demo:${String(s.url ?? '').slice(0, 80)}`, reason: 'not a demo attachment' };
    const archive = path.join(orch.config.attachmentsDir, ref.name);
    const key = `demo:${ref.name}`;
    if (!fs.existsSync(archive)) return { key, reason: 'this demo is no longer in the attachments store' };
    return { key, label: s.label || 'Live demo', archive, path: ref.path };
  },
};

// `attachment://demo/<uuid>.tgz[?path=/x]` → the store name and the path the
// frame should open at. The name is checked rather than trusted, exactly as
// main's attachmentFile checks one before serving it: hex-and-dashes plus one
// extension, so it can name a file in the store and nothing else.
const STORED_DEMO_RE = /^attachment:\/\/demo\/([a-f0-9-]{8,}\.[a-z0-9]+)$/i;

export function parseStoredDemoUrl(url: unknown): { name: string; path: string | null } | null {
  let u: URL;
  try {
    u = new URL(String(url ?? '').trim());
  } catch {
    return null;
  }
  const m = STORED_DEMO_RE.exec(`${u.protocol}//${u.host}${u.pathname}`);
  if (!m) return null;
  return { name: m[1].toLowerCase(), path: demoPath(u.searchParams.get('path')) };
}

// Lifecycle a turn moves the task into when it starts. A `side_question` turn
// is deliberately absent: it's a side channel that answers a reviewer's
// question without touching the branch, so the task stays exactly where it was
// (normally AWAITING_REVIEW) for its duration — see runTurn.
const START_LIFECYCLE: Partial<Record<TurnReason, Lifecycle>> = {
  initial: 'WORKING',
  clarify_answers: 'WORKING',
  review_batch: 'WORKING',
  rebase: 'REBASING',
  human_message: 'WORKING',
};

// What the Live Revision button knows about one revision: whether it can be
// launched at all, why not when it can't, and — once it has been — whatever the
// running one is doing (LiveRevisionStatus, spread in).
export type LiveRevisionAvailability = Partial<LiveRevisionStatus> & {
  key: string;
  available: boolean;
  reason: string | null;
  local?: boolean;
  revision?: string;
};

// One check run as the review's Checks tab reads it: the row's columns, aliased
// to the camelCase names the app speaks.
export type CheckRunView = {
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

// Orchestrator: owns the task lifecycle, schedules turns under a fixed
// concurrency cap, drives each task's container, and maps signals.jsonl onto
// state transitions. See design/orchestrator.md.
// The task-row column each tab of the app's review pane stores its scroll
// offset on. The tabs scroll in boxes of their own (app tab-body.tsx), so each
// has an offset of its own; the lookup is also what keeps `tab` out of the SQL
// as anything but one of these four names.
const REVIEW_SCROLL_COLUMNS = {
  conversation: 'conversation_scroll_top',
  commits: 'commits_scroll_top',
  checks: 'checks_scroll_top',
  files: 'files_scroll_top',
} as const;
export type ReviewScrollTab = keyof typeof REVIEW_SCROLL_COLUMNS;

export class Orchestrator extends EventEmitter {
  // Every field the constructor and the methods below assign, declared so the
  // checker knows them. `declare` rather than a plain field because a plain one
  // is not type-only: node's stripper leaves `x;` behind, which defines an own
  // property before the constructor runs and changes what Object.keys sees.
  // What each of these is *for* is documented where it is assigned.
  declare config: typeof defaultConfig;
  declare db: Awaited<ReturnType<typeof openDb>>;
  declare accounts: Account[];
  declare watcher: SignalWatcher;
  declare liveSessions: Map<string, AgentSession>;
  declare deleting: Set<string>;
  declare searchAborters: Map<string, AbortController>;
  declare containerIdleTimers: Map<string, NodeJS.Timeout>;
  declare usageEmits: Map<string, any>;
  declare imageBuildLogs: BuildLogFeed;
  declare displayCaptures: Map<string, DisplayCapture>;
  declare displayStreams: number;
  declare liveRevisions: LiveRevisionManager;
  declare liveViews: LiveViewManager;
  declare bulkRevs: Map<string, any>;
  declare lsp: LspManager;
  declare _lspImageThunks: Map<string, any>;
  declare _lspProjectServers: Map<string, any>;
  declare _githubRemotes: Map<string, any>;
  declare _prLists: Map<string, any>;
  declare _mcpServerSnapshotDir: string;
  declare usage: any;
  declare claudeUpdate: any;
  declare claudeInstall: Promise<any> | null;
  declare wakeTimer: NodeJS.Timeout;
  declare usageTimer: NodeJS.Timeout;
  declare claudeUpdateTimer: NodeJS.Timeout;
  declare _checksBusy: Set<string>;
  // taskId -> how many holders keep its container thawed: each terminal the
  // human has open, and an open live view (holdThaw).
  declare _thawHolds: Map<string, { count: number }>;
  declare loginProc: any;
  declare codexLoginProc: any;
  declare baseCommitIndexes: Map<string, any>;
  declare searchTexts: Map<string, { count: number; messages: PreparedText }>;
  declare cloneReadyTimeoutMs: number;

  // How to construct one. `openDb` is async (Kysely's migrator executes through
  // a driver whose methods return promises) and a constructor cannot await, so
  // this function opens the database and passes it to the constructor already
  // migrated. Every other step of construction is synchronous.
  static async open(cfg: Partial<typeof defaultConfig> = {}) {
    const config = { ...defaultConfig, ...cfg };
    const db = await openDb(config.dbPath, {
      attachmentsDir: config.attachmentsDir,
    });
    return new Orchestrator(config, db);
  }

  // Takes an already-open database rather than a config to open one from, so
  // `open` above is the only function callers have to await. Not declared
  // private, because `InstanceType<typeof Orchestrator>` in the tests does not
  // resolve for a class with a private constructor.
  constructor(config: typeof defaultConfig, db: Awaited<ReturnType<typeof openDb>>) {
    super();
    this.config = config;
    this.db = db;
    // How long ensureContainer waits for entrypoint.sh's first spawn to finish
    // cloning before it fails the turn. The clone streams a whole repository
    // off local disk, so minutes covers even very large repos on slow disks;
    // an instance field (not a constant) so tests can shrink it.
    this.cloneReadyTimeoutMs = 15 * 60_000;
    this.accounts = [];
    this.loadAccounts(); // tolerant: empty until the user configures a subscription
    this.watcher = new SignalWatcher({
      pollMs: this.config.signalPollMs,
      onSignal: (taskId: string, sig: Signal) => this.applySignal(taskId, sig),
    });
    // taskId -> the task's long-lived ClaudeSession (a `podman exec ... claude
    // -p --input-format stream-json` process kept alive across turns and frozen
    // via `podman pause` in between, so successive turns reuse the prompt cache
    // instead of paying `--resume`'s full-cache-rebuild — see ClaudeSession).
    // A terminal signal (mcp-contract.md §2) ends the turn through this handle
    // without killing the process.
    this.liveSessions = new Map();
    // taskIds currently being deleted. deleteTask tears the container and the
    // long-lived claude process down *before* it removes the rows, so a task
    // deleted mid-turn sees its process die while its row is still there — and
    // the turn would classify that death as a failed turn (FAILED + narrator +
    // a flash in the list) a moment before the row disappears. This is the same
    // "the death is ours, not the agent's" case the ABANDONED branch handles in
    // runTurn, minus the lifecycle column to read it off. See failTurn.
    this.deleting = new Set();
    // search key (a projectId, or `task:<id>`) -> AbortController for that
    // tree's in-flight search, so a newer real-time search kills the rg still
    // running for the last one — see searchTree.
    this.searchAborters = new Map();
    // taskId -> its messages prepared for the title bar's search, and how many
    // messages that was built from. See searchRequests.
    this.searchTexts = new Map();
    // taskId -> pending idle-stop timer for a container frozen between turns.
    // See scheduleContainerIdleStop: the freeze keeps a whole container
    // resident, so it needs a bound.
    this.containerIdleTimers = new Map();
    // taskId -> {last, timer} for the throttled live token/cost counter. See
    // emitUsage: the counters move a few hundred times a turn and nobody can
    // read that, so they go out at USAGE_EVENT_INTERVAL_MS.
    this.usageEmits = new Map();
    // The tail of the `podman build` each task is currently waiting on, coalesced
    // into one `task:image_build` snapshot per interval (build-log.ts, shared with
    // the review peek's build box and the Live Revision's). An entry exists only
    // while a build runs — see appendImageBuildLog / resetImageBuildLog.
    this.imageBuildLogs = new BuildLogFeed({
      maxLines: PROJECT_IMAGE_LOG_LINES,
      intervalMs: IMAGE_BUILD_EVENT_INTERVAL_MS,
      emit: (taskId: string, log) => this.emit('task:image_build', { taskId, log }),
    });
    // taskId -> the agent display capture of the turn running now, and the last
    // frame it produced (null while the screen is blank). An entry exists only
    // while a turn runs with the setting on (startDisplayCapture).
    this.displayCaptures = new Map();
    this.displayStreams = 0;
    // Live Revisions (design/live-revision-spike.md): a revision built into one
    // image and served on one port for a human to click through. Owns its own
    // containers and images, and the countdowns that reclaim both after a close.
    this.liveRevisions = new LiveRevisionManager({
      config: this.config,
      emit: (status: LiveRevisionStatus) => this.emit('live_revision:status', status),
      waitForPort: (port: number, timeout: number) => this.waitForPort(port, timeout),
      release: (key: string) => this.releaseHostPorts(key),
      gpuDevices: () => this.gpuDevices(),
      soundImage: () => this.ensureReviewImage(),
      soundLatencyMs: () => this.desktopSoundLatencyMs(),
    });
    // Live views (live-view.ts): a request's own dev command, run in its task
    // container and shown as a window on the desktop or a page in the browser.
    // A view holds its container thawed (holdThaw) and, for a web server, one
    // host port; both are released when it stops, however it stops.
    this.liveViews = new LiveViewManager({
      emit: (status: LiveViewStatus) => this.emit('live_view:status', status),
      waitForPort: (port: number, timeout: number) => this.waitForPort(port, timeout),
      onStopped: (taskId: string) => {
        this.releaseHostPorts(liveViewPortKey(taskId));
        this.releaseThaw(taskId).catch(() => {});
      },
    });
    // No Live Revision survives this process (their containers are removed on
    // shutdown, and anything left behind is an orphan nothing can reach), so
    // their host-port reservations are session-scoped: drop them at boot rather
    // than letting a restart per launched revision creep up the range.
    this.releaseHostPorts();
    // taskId -> {rev, sent} per BULK_TASK_FIELDS column: `rev` counts writes to
    // it (bumped by updateTask), `sent` is the rev the last `task:updated` we
    // emitted carried. A column whose two numbers agree is one every consumer
    // already has the current value of, so it's withheld — see emitTask.
    this.bulkRevs = new Map();
    // Review-time language-server engine (design/lsp-review-spike.md): lazily
    // spins up a per-task server for "click an identifier → definition/usages".
    this.lsp = new LspManager(this, this.config);
    // "<repoDir> <ref>" -> the image thunk that resolves which image a
    // container for that project should run (projectImageFor — the peek's, and
    // the Codebase tab's scc run), and the short-lived cache of that project's
    // committed language→server registry (projectLspConfig).
    this._lspImageThunks = new Map();
    this._lspProjectServers = new Map();
    // host_gitdir -> the project's parsed GitHub remote (or null). See
    // withGitHubRemote: `git config remote.origin.url` per project per
    // listProjects would be spawns for something that never changes in practice.
    this._githubRemotes = new Map();
    // projectId -> { at, prs, error } — the last `gh pr list` answer, so switching
    // to the page paints from memory while a refresh runs behind it.
    this._prLists = new Map();
    // Lazily set by mcpServerDir() the first time a container is started.
    this._mcpServerSnapshotDir = '';
    // Cached subscription usage limits (5h/weekly), one entry per usage account
    // — see refreshUsage()/claude-usage.ts. Populated on start() and refreshed
    // on a timer, so a fresh renderer window gets the last-known values
    // immediately from getUsage() instead of waiting on a network round trip.
    // `null` until the first fetch answers; UsageBars.tsx renders that as the
    // same "not yet fetched" state it starts in.
    this.usage = null;
    // Cached Claude Code CLI version-freshness check (installed-in-image vs.
    // npm's `latest`) — same cache-then-poll shape as `usage` above, see
    // refreshClaudeUpdate()/claude-version.ts.
    this.claudeUpdate = {
      installed: null,
      latest: null,
      updateAvailable: false,
      updating: false,
      error: null,
      fetchedAt: null,
    };
    // The rebuild installClaudeCode() has running, if any, so a second request
    // for one joins it instead of starting another.
    this.claudeInstall = null;
  }

  // The MCP server sources bind-mounted read-only into every task container.
  // This is snapshotted into a process-lifetime tmp dir on first use instead of
  // bind-mounting `imageDir/mcp-server` directly, so it can't drift out from
  // under the orchestrator.ts code that's actually parsing the signals it
  // produces: this repo is self-hosting (CLAUDE.md), so `imageDir/mcp-server`
  // sits in the very working tree a task's own "Merge to base"/Adopt just
  // advanced — its content changes on disk the moment such a task lands, but
  // this already-running process's orchestrator.ts does NOT reload (Node
  // caches ES modules at import time; only a restart picks up new code). Live-
  // mounting the on-disk copy would let a task created after such a merge (and
  // before the next restart) run against a NEWER mcp-contract than the code
  // interpreting its signals expects — e.g. one task hit this immediately
  // after 79c103a/f8d3f35 landed on main (which dropped
  // submit_for_review's head_commit/commits args) without an app restart: the
  // container got the new schema, the agent stopped sending those args as
  // instructed, and the still-old orchestrator.ts in memory read
  // `payload.head_commit`/`payload.commits` as undefined and silently recorded
  // no commit changelog and a null head_commit. Snapshotting here ties the
  // contract an agent sees to the same code version handling it for as long as
  // this process lives; a restart (which is what actually picks up new
  // orchestrator.ts anyway) takes a fresh snapshot too.
  mcpServerDir() {
    if (this._mcpServerSnapshotDir && fs.existsSync(this._mcpServerSnapshotDir)) {
      return this._mcpServerSnapshotDir;
    }
    const src = path.join(this.config.imageDir, 'mcp-server');
    if (!fs.existsSync(path.join(src, 'server.js'))) {
      throw new Error(
        `MCP server source not found at ${src} — it is bind-mounted into every ` +
        `task container (no longer baked into the image); point GREENHOUSE_IMAGE_DIR ` +
        `at the sandbox sources`,
      );
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-mcp-server-'));
    fs.cpSync(src, dir, { recursive: true });
    this._mcpServerSnapshotDir = dir;
    return dir;
  }

  async start() {
    // Must land before reconcile()/tick(): a still-paused container reports
    // isRunning=true (paused is a suspended-running state, not stopped), so
    // ensureContainer's thaw check would skip it and any exec against it
    // (including the replayed turn reconcile() is about to requeue) would
    // hang against a frozen cgroup.
    await this.unpauseSystemPaused();
    this.reconcile(); // recover orphaned turns from a previous run (orchestrator.md §9)
    this.resumeContainerIdleStops(); // ...and bound the containers it left behind
    // ...finish the teardowns a previous run did not, and collect the Live
    // Revision images it left. Both are disk work nothing at boot waits on.
    this.finishInterruptedTeardowns()
      // ...then the containers, cache volumes and directories that no request
      // claims at all, which the teardown retry cannot see because it reads the
      // task table and these are what a deleted row, a crash or the rebrand left
      // with no row to be found from. After rather than alongside: both remove
      // containers, and podman serializes those on its storage lock, so two
      // streams of them would only hold each other up.
      .catch((e) => {
        process.stderr.write(`[teardown] boot sweep failed: ${e?.stack || e}\n`);
      })
      .then(() => this.reapUnclaimedState())
      .catch((e) => {
        process.stderr.write(`[reap] boot sweep failed: ${e?.stack || e}\n`);
      });
    this.liveRevisions.reapLeftovers(this.liveRevisionImageTimeoutMs()).catch((e) => {
      process.stderr.write(`[live-revision] boot sweep failed: ${e?.stack || e}\n`);
    });
    // A live view's relay that outlived the process that started it keeps a
    // connection to the desktop nothing uses any more.
    reapLiveViewLeftovers().catch(() => {});
    await this.pruneEmptyDrafts(); // and the invisible drafts it left behind
    this.watcher.start();
    // wake periodically so blocked tasks get requeued when their backoff elapses
    // (no other event would trigger a tick while everything is blocked/idle).
    this.wakeTimer = setInterval(() => this.tick(), 30_000);
    this.tick();
    this.refreshUsage();
    this.usageTimer = setInterval(() => this.refreshUsage(), 5 * 60_000);
    this.refreshClaudeUpdate();
    this.claudeUpdateTimer = setInterval(() => this.refreshClaudeUpdate(), 5 * 60_000);
  }

  // Undo stop()'s shutdown-time pause for every container it froze itself —
  // never a container the human explicitly paused (task.paused), which must
  // stay exactly as they left it.
  async unpauseSystemPaused() {
    const rows = this.db.all(q.selectFrom('task').select(['id', 'container']).where('system_paused', '=', 1));
    for (const { id, container } of rows) {
      if (container) await unpause(container).catch(() => {});
      this.updateTask(id, { system_paused: 0 });
    }
  }

  // On boot, no turn from a previous process can still be running (the claude
  // exec was a child of the dead server). Any task left 'running' is stale:
  // reset it to idle and requeue its in-flight turn so it replays (resumed via
  // --resume, since the session persists on the workspace volume).
  reconcile() {
    const stale = this.db.all(q.selectFrom('task').select('id').where('run_state', '=', 'running'));
    for (const { id } of stale) {
      this.updateTask(id, { run_state: 'idle' });
      // mark that the session likely exists so replay resumes rather than recreates
      this.updateTask(id, { session_started: 1 });
      const t = this.db.get(
        q.selectFrom('turn').select('id')
          .where('task_id', '=', id).where('status', '=', 'running')
          .orderBy('enqueued_at', 'desc').limit(1),
      );
      if (t) this.updateTurn(t.id, { status: 'queued', started_at: null });
    }
    if (stale.length) this.emit('reconciled', { count: stale.length });
  }

  // A freshly-created, untouched draft (draft_saved=0, nothing typed, context
  // dirs still the project's defaults — the same test as the renderer's
  // `isEmptyDraft`) is state [1] of the new-request machine: the sidebar hides
  // it and the app deletes it the moment the human navigates away. That only
  // covers the in-session case — quitting or crashing with one open leaves the
  // row behind, invisible in the sidebar yet real to everything else that
  // enumerates drafts (the review's "add this snippet to a request" picker
  // showed exactly these). No window can be holding one at boot, so the ones
  // still here are all leftovers: sweep them.
  async pruneEmptyDrafts() {
    const rows = this.db.all(
      q.selectFrom('task').select(['id', 'project_id', 'context_dirs'])
        .where('lifecycle', '=', 'DRAFT').where('draft_saved', '=', 0)
        .where(sql<string>`trim(title)`, '=', '')
        .where(sql<string>`trim(request_text)`, '=', ''),
    );
    let pruned = 0;
    for (const row of rows) {
      const project = this.getProject(row.project_id);
      if (!sameDirs(row.context_dirs, project?.context_dirs ?? null)) continue; // the human did touch it
      await this.deleteTask(row.id);
      pruned++;
    }
    return pruned;
  }

  // Pause (podman pause: a cgroup freeze, distinct from the stop/start
  // "freeze/thaw" between turns) every running container in place instead of
  // tearing down its in-flight `claude` turn — SIGTERM/SIGKILLing the exec
  // mid-turn is what produced the occasional `claude exit 1` FAILED task on
  // app shutdown. Marks system_paused so start()/unpauseSystemPaused() knows
  // to unpause these (and only these — never a container the human already
  // paused via pauseTask) on next boot; reconcile() then replays the
  // in-flight turn via `--resume` exactly as it already does for a hard
  // crash. A container we can't pause (or that isn't running) falls back to
  // the previous kill-with-grace behavior, so an orphaned session never
  // outlives this process and drives its container unattended (seen in
  // practice). The long-lived claude processes (liveSessions) die with this
  // one either way; that's the accepted cost of a restart — the next turn
  // resumes from disk (--resume) instead of reusing the warm in-memory
  // session, paying one cache rebuild.
  async stop() {
    this.watcher.stop();
    if (this.wakeTimer) clearInterval(this.wakeTimer);
    if (this.usageTimer) clearInterval(this.usageTimer);
    if (this.claudeUpdateTimer) clearInterval(this.claudeUpdateTimer);
    for (const timer of this.containerIdleTimers.values()) clearTimeout(timer);
    this.containerIdleTimers.clear();
    for (const st of this.usageEmits.values()) if (st.timer) clearTimeout(st.timer);
    this.usageEmits.clear();
    // LSP containers are detached `sleep infinity` with no process of ours
    // inside them, so every one of them — a task's peek container as much as the
    // Codebase tab's — outlives the orchestrator unless it's dropped here (task
    // *agent* containers are paused below instead, and thaw again next boot).
    // Their index caches are kept: the volume is disk, and re-indexing from
    // scratch is exactly what makes the first peek after a restart slow.
    await this.lsp.closeAll({ keepCache: true }).catch(() => {});
    // Same argument for a Live Revision's container: it holds nothing of ours and
    // nothing would reach it again, so it goes rather than outliving the app. Its
    // image stays for now, which is what makes relaunching it after a restart
    // cheap; the next boot collects it once its retention has run out
    // (LiveRevisionManager#reapLeftovers), the same bound a close gives it.
    await this.liveRevisions.stopAll().catch(() => {});
    await this.liveViews.closeAll().catch(() => {});

    const containers = this.db.all(
      q.selectFrom('task').select(['id', 'container'])
        .where('container', 'is not', null).where('paused', '=', 0),
    );
    const pausedIds = new Set<string>();
    await Promise.all(
      containers.map(async ({ id, container }) => {
        if (!container || !(await isRunning(container))) return;
        if (await pause(container).catch(() => false)) {
          this.updateTask(id, { system_paused: 1 });
          pausedIds.add(id);
        }
      }),
    );

    await Promise.all(
      [...this.liveSessions.entries()]
        .filter(([taskId]) => !pausedIds.has(taskId))
        .map(
          ([, session]) =>
            new Promise<void>((resolve) => {
              if (!session.alive) return resolve();
              const t = setTimeout(() => session.kill('SIGKILL'), TERMINAL_SIGNAL_GRACE_MS);
              session.proc.once('exit', () => {
                clearTimeout(t);
                resolve();
              });
              session.kill('SIGTERM');
            }),
        ),
    );

    if (this._mcpServerSnapshotDir) {
      fs.rmSync(this._mcpServerSnapshotDir, { recursive: true, force: true });
      this._mcpServerSnapshotDir = '';
    }
  }

  // ---- public API (mirrors the IPC commands in orchestrator.md §10) --------

  // Projects group requests under one git repository (design/orchestrator.md
  // §2a) — deliberately just a name + repo path. Per-project sandbox
  // toolchain layering lives in the repo itself, not here — see
  // ensureContainer's `.greenhouse/Containerfile` handling. Requests are
  // created within a project and inherit its repo, so the new-request form
  // never asks for one.
  createProject({ name, hostGitDir }: { name: string; hostGitDir: string }) {
    const n = String(name || '').trim();
    if (!n) throw new Error('project name required');
    // Check the raw input, not path.resolve(hostGitDir || '') — path.resolve('')
    // returns this process's cwd (never falsy), so that check would never fire.
    if (!String(hostGitDir || '').trim()) throw new Error('repository path required');
    const dir = path.resolve(hostGitDir);
    const repoDir = resolveHostRepoDir(dir); // throws if it's not a git repo — surfaced to the New Project form
    // Both compose forms default their base branch to `last_used_branch`, and
    // fall back to a hardcoded `origin/master` when the project has none yet —
    // a branch plenty of repos don't have, which createTask now refuses. Seed
    // it with the branch this repo actually has checked out so the first
    // request against a new project defaults to something real.
    const branch = currentBranch(repoDir);
    const id = randomUUID().slice(0, 8);
    const t = now();
    // New projects join the end of the nav rail — one past the current max
    // sort_order (COALESCE handles the very first project, where MAX is NULL).
    const { next } = this.db.get(
      q.selectFrom('project').select((eb) => eb.fn.coalesce(eb(eb.fn.max('sort_order'), '+', 1), eb.lit(0)).as('next')),
    )!;
    // memories_enabled is written here rather than left to the column's DEFAULT:
    // an install whose database predates the default flip still has the column
    // declared `DEFAULT 0` (SQLite has no ALTER COLUMN, and db.ts's migrate()
    // skips a column that already exists), so only an explicit value gives every
    // install the same answer for a new project.
    this.db.run(
      q.insertInto('project').values({
        id, name: n, host_gitdir: dir, sort_order: next, last_used_branch: branch,
        memories_enabled: 1, created_at: t, updated_at: t,
      }),
    );
    const project = this.requireProject(id);
    this.emit('project:created', project);
    return project;
  }

  listProjects() {
    return this.db
      .all(q.selectFrom('project').selectAll().orderBy('sort_order', 'asc'))
      .map((p) => this.withGitHubRemote(p));
  }

  getProject(id: string) {
    const row = this.db.get(q.selectFrom('project').selectAll().where('id', '=', id));
    return row ? this.withGitHubRemote(row) : undefined;
  }

  // The project, or an error naming it — `requireTask`'s counterpart, and there
  // for the same reason: most callers have already established that it exists.
  requireProject(id: string): ProjectView {
    const project = this.getProject(id);
    if (!project) throw new Error(`no such project: ${id}`);
    return project;
  }

  // Whether this project's repo is on GitHub at all, as `{host, owner, repo, slug}`
  // or null — read from `remote.origin.url` (github.ts's githubRepoFor). Carried on
  // the row rather than fetched separately so the tab strip can decide from data
  // listProjects already hands over, with no round trip of its own; memoized per
  // repo dir because it's two subprocess spawns and listProjects runs on every
  // project event.
  // A project row plus which GitHub repository its `remote.origin.url` names,
  // which is what decides whether it has a GitHub PRs page at all.
  withGitHubRemote(project: ProjectRow): ProjectView {
    if (!project) return project;
    let github = this._githubRemotes.get(project.host_gitdir);
    if (github === undefined) {
      try {
        github = githubRepoFor(resolveHostRepoDir(project.host_gitdir));
      } catch {
        github = null; // repo moved/unmounted — no tab, same as no remote
      }
      this._githubRemotes.set(project.host_gitdir, github);
    }
    return { ...project, github };
  }

  // Move the selected project up (-1) or down (+1) in the nav rail
  // (Ctrl-Shift-K/J, Ctrl-PageUp/PageDown) — one step, and a no-op at either end.
  moveProject(id: string, direction: number) {
    const i = this.listProjects().findIndex((p) => p.id === id);
    if (i < 0) return;
    this.reorderProject(id, i + direction);
  }

  // Drop a project at an absolute position in the nav rail's ranking — how a
  // drag-and-drop reorder lands (app/src/renderer/src/project-drag.ts), and what
  // moveProject's single step is expressed in terms of. Out-of-range indices are
  // a no-op rather than a clamp: a drag can only ever aim at a real slot, and a
  // keyboard step off either end means "already as far as it goes".
  //
  // Unlike a two-row swap this renumbers the whole rail to 0..n-1, since a drop
  // can cross any number of neighbors at once (and it normalizes whatever gaps
  // earlier deletes left behind). Only rows whose sort_order actually changes are
  // written and announced, so the rail animates the projects that moved.
  reorderProject(id: string, toIndex: number) {
    const projects = this.listProjects();
    const from = projects.findIndex((p) => p.id === id);
    const to = Math.trunc(toIndex);
    if (from < 0 || to === from || to < 0 || to >= projects.length) return;
    const ranked = projects.slice();
    ranked.splice(to, 0, ...ranked.splice(from, 1));
    const t = now();
    const moved = [];
    for (const [i, p] of ranked.entries()) {
      if (p.sort_order === i) continue;
      this.db.run(q.updateTable('project').set({ sort_order: i, updated_at: t }).where('id', '=', p.id));
      moved.push(p.id);
    }
    // Announced only once the whole ranking is written, so nothing listening can
    // re-list projects and find two of them sharing a sort_order.
    for (const pid of moved) this.emit('project:updated', this.getProject(pid));
  }

  // Update a project's editable settings — its display name, its nav-rail icon,
  // the default extra context dirs new requests inherit (design/orchestrator.md
  // §2a), whether Claude Code's persistent auto-memory is enabled for this
  // project (design/configuration.md §5/§7 Phase 1), and whether its agents may
  // look up its other requests (mcp-contract.md §4.7). Only the keys present in
  // the patch are touched. The repository path is intentionally not editable:
  // moving a project's repo isn't supported yet. Emits project:updated so the
  // sidebar title and open settings refresh live.
  updateProject(
    id: string,
    { name, contextDirs, memoriesEnabled, requestQueryEnabled, githubPrsEnabled, icon }: ProjectPatch = {},
  ) {
    const project = this.getProject(id);
    if (!project) throw new Error('no such project');
    const fields: any = {};
    if (name !== undefined) {
      const n = String(name || '').trim();
      if (!n) throw new Error('project name required');
      fields.name = n;
    }
    if (contextDirs !== undefined) {
      // Trim before resolving — see createTask.
      const ctx = Array.isArray(contextDirs)
        ? contextDirs.map((d: string) => String(d ?? '').trim()).filter(Boolean).map((d) => path.resolve(d))
        : [];
      fields.context_dirs = JSON.stringify(ctx);
    }
    if (memoriesEnabled !== undefined) {
      fields.memories_enabled = memoriesEnabled ? 1 : 0;
    }
    if (requestQueryEnabled !== undefined) {
      fields.request_query_enabled = requestQueryEnabled ? 1 : 0;
    }
    if (githubPrsEnabled !== undefined) {
      fields.github_prs_enabled = githubPrsEnabled ? 1 : 0;
    }
    if (icon !== undefined) {
      fields.icon = normalizeProjectIcon(icon);
    }
    if (Object.keys(fields).length) {
      this.db.run(
        q.updateTable('project').set({ ...fields, updated_at: now() }).where('id', '=', id),
      );
    }
    const updated = this.getProject(id);
    // After the write, like every other reclaim: the picture an icon used to be
    // is now unreferenced, so the store gives it up unless something else names
    // it (a human can put the same screenshot in a request and on a project).
    if (icon !== undefined && project.icon && project.icon !== updated!.icon) {
      this.reclaimAttachments(storedAttachmentNames(project.icon));
    }
    this.emit('project:updated', updated);
    return updated;
  }

  // Fully delete a project: deletes every task under it (deleteTask already
  // tears down each one's container + workspace and all its DB rows), then
  // drops the project row itself. Never touches the host repo directory or
  // any file inside it — only Greenhouse's own state. Project-derived sandbox
  // images (ensureProjectImage) are content-addressed and may be shared by
  // another project with an identical base image + `.greenhouse/Containerfile`,
  // so they're left alone here for podman's normal image GC rather than
  // risk deleting something still in use.
  async deleteProject(id: string) {
    const project = this.getProject(id);
    if (!project) throw new Error('no such project');
    const taskIds = this.db.all(q.selectFrom('task').select('id').where('project_id', '=', id)).map((r) => r.id);
    for (const taskId of taskIds) await this.deleteTask(taskId);
    // Tear down any Codebase-tab LSP server/container for this project and drop
    // its materialized revision checkout.
    await this.lsp.closeProjectCodebase(id).catch(() => {});
    fs.rmSync(path.join(this.config.lspTreesRoot, `cb-${id}`), { recursive: true, force: true });
    await this.lsp.closeProjectPrs(id).catch(() => {});
    fs.rmSync(path.join(this.config.lspTreesRoot, `pr-${id}`), { recursive: true, force: true });
    this._githubRemotes.delete(project.host_gitdir);
    this._prLists.delete(id);
    // Drop this project's own persistent state (currently just its Claude Code
    // auto-memory store, projectMemoryDir) — Greenhouse's, not the host repo's.
    fs.rmSync(path.join(this.config.projectsDir, id), { recursive: true, force: true });
    this.db.run(q.deleteFrom('project').where('id', '=', id));
    this.reclaimAttachments(storedAttachmentNames(project.icon)); // after the row is gone, so it no longer counts as a reference
    this.emit('project:deleted', { projectId: id });
    return true;
  }

  // Where this project's repo actually is on disk: the root of the working tree
  // the human develops in, or the repo itself when it is bare. `host_gitdir` may
  // be any of the three paths a project can be created with (a worktree, its
  // `.git`, a bare repo), so resolving it is git's answer rather than a guess at
  // trimming a `.git` off the end. The app hands the result to the OS file
  // manager for the nav rail's "Open folder".
  projectRepoDir(projectId: string) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    return resolveHostRepoDir(project.host_gitdir);
  }

  // Host-side directory where this project's Claude Code auto-memory persists
  // across tasks (design/configuration.md §5/§7 Phase 1) — mounted into a
  // task's container (see ensureContainer) only while memories are enabled,
  // at the exact path Claude Code itself would default to for this repo
  // (HOME and the repo's cwd inside the container are fixed, so that default
  // path is deterministic — see MEMORY_MOUNT_DEST below).
  projectMemoryDir(projectId: string) {
    return path.join(this.config.projectsDir, projectId, 'memory');
  }

  // ---- developer-local `.greenhouse/` overlay (design/configuration.md §1's
  // "Project - developer" scope) ---------------------------------------------

  // Where this project's uncommitted `.greenhouse/` files live — a sibling of
  // memory/ under the same per-project state dir, so it's dropped by
  // deleteProject with everything else. Every reader of a `.greenhouse/` file
  // consults it first (whole-file, per file, never a merge), which is what lets a
  // repo nobody has onboarded still get a language server, a derived image or
  // checks. See project-config.ts for the rules, and note that unlike memory/
  // this directory is NEVER mounted into a container.
  projectConfigOverlayDir(projectId: string | null | undefined) {
    return projectId ? projectConfigDir(this.config.projectsDir, projectId) : null;
  }

  // Every surface the overlay can hold, whether this project overrides it
  // locally, and whether the repo commits one at the project's HEAD — enough for
  // the settings UI to say which layer is currently winning for each of them.
  //
  // `live-revision` is a directory rather than a file, so what "overridden" means
  // for it is "the overlay holds a bundle": its own files are listed instead of a
  // size, since that is what the human edits in their file manager.
  listProjectConfig(projectId: string) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    let repoDir = null;
    try {
      repoDir = resolveHostRepoDir(project.host_gitdir);
    } catch { /* repo moved/unmounted — report local-only state rather than fail */ }
    return LOCAL_CONFIG_ENTRIES.map(({ name, kind }: { name: string; kind: string }) => {
      const readAt = kind === 'dir' ? `${name}/Containerfile` : name;
      const abs = localConfigPath(this.config.projectsDir, projectId, readAt);
      let local = null;
      try {
        if (kind === 'dir') {
          const files = fs
            .readdirSync(path.dirname(abs), { withFileTypes: true })
            .filter((e) => e.isFile())
            .map((e) => e.name)
            .sort();
          if (files.length) local = { files };
        } else {
          const stat = fs.statSync(abs);
          local = { size: stat.size, modified: stat.mtimeMs };
        }
      } catch { /* no local override for this one */ }
      const committed =
        repoDir != null && readProjectConfigFile(repoDir, 'HEAD', readAt) != null;
      return { name, kind, local, committed };
    });
  }

  // The local override's text (empty string when there is none yet, so the editor
  // opens on a blank file rather than an error), plus the committed version it
  // would replace — the settings UI offers that as the starting point.
  readProjectConfig(projectId: string, name: string) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    const abs = localConfigPath(this.config.projectsDir, projectId, name);
    let content = null;
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch { /* no local override yet */ }
    let committed = null;
    try {
      committed = readProjectConfigFile(resolveHostRepoDir(project.host_gitdir), 'HEAD', name);
    } catch { /* repo unresolvable — no committed version to offer */ }
    return { name, content, committed };
  }

  // Save a local override, validated with the same parser its real reader uses so
  // a mistake surfaces here and not as a peek that silently never appears.
  // Returns any non-fatal warnings (entries the reader will drop).
  writeProjectConfig(projectId: string, name: string, content: string) {
    if (!this.getProject(projectId)) throw new Error('no such project');
    const abs = localConfigPath(this.config.projectsDir, projectId, name);
    const warnings = validateLocalConfigFile(name, content);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, String(content ?? ''));
    this.invalidateProjectConfigCaches(projectId);
    this.emit('project:updated', this.getProject(projectId));
    return { name, warnings };
  }

  // The directory the human edits this surface's override in, created if it isn't
  // there yet so "Open folder" always lands somewhere they can drop a file. The
  // app opens it in the OS file manager (decision 2): the overlay holds a whole
  // `live-revision/` bundle now, and a file manager is the file manager we don't
  // then have to build.
  projectConfigEditDir(projectId: string, name: string) {
    if (!this.getProject(projectId)) throw new Error('no such project');
    const entry = LOCAL_CONFIG_ENTRIES.find((e) => e.name === name);
    const dir =
      entry?.kind === 'dir'
        ? localConfigDir(this.config.projectsDir, projectId, name)
        : this.projectConfigOverlayDir(projectId);
    if (!dir) throw new Error('no such project');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  // Drop a local override, falling back to whatever the repo commits (or to
  // nothing at all).
  deleteProjectConfig(projectId: string, name: string) {
    if (!this.getProject(projectId)) throw new Error('no such project');
    fs.rmSync(localConfigPath(this.config.projectsDir, projectId, name), { force: true });
    this.invalidateProjectConfigCaches(projectId);
    this.emit('project:updated', this.getProject(projectId));
    return true;
  }

  // projectLspConfig memoizes the parsed `lsp.json` for PROJECT_LSP_TTL_MS, which
  // would otherwise leave an overlay edit invisible for ten seconds. The image
  // thunk needs nothing — it re-reads on every settled call by design.
  invalidateProjectConfigCaches(projectId: string) {
    for (const key of this._lspProjectServers.keys()) {
      if (key.startsWith(`${projectId} `)) this._lspProjectServers.delete(key);
    }
  }

  // Minimal frontmatter reader for a memory note's leading `---`-delimited
  // block — just enough to surface a title/description in the management UI.
  // Not a general YAML parser: only flat `key: value` lines are read (the
  // shape our own memory-writing convention uses), nested blocks are ignored.
  parseMemoryFrontmatter(content: string) {
    const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    if (!m) return { name: null, description: null, body: content };
    const data: any = {};
    for (const line of m[1].split('\n')) {
      const kv = line.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
      if (kv) data[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
    }
    return { name: data.name || null, description: data.description || null, body: m[2] };
  }

  // Resolve a memory filename to an absolute path confined to this project's
  // memory dir — filenames are reachable from the renderer as plain strings,
  // so guard against escaping via `..` or an absolute path the same way
  // readTaskFile guards the task clone.
  resolveMemoryPath(projectId: string, file: string) {
    const dir = this.projectMemoryDir(projectId);
    const abs = path.resolve(dir, String(file || ''));
    if (abs !== dir && !abs.startsWith(dir + path.sep)) throw new Error('path escapes memory dir');
    return abs;
  }

  // List the memories Claude has written for this project — every `.md` note
  // under projectMemoryDir except MEMORY.md itself, which is Claude's own
  // index rather than a memory (design/configuration.md §5). Newest first.
  listProjectMemories(projectId: string) {
    const dir = this.projectMemoryDir(projectId);
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    const files = names.filter((n) => n.toLowerCase().endsWith('.md') && n !== 'MEMORY.md');
    return files
      .map((file: string) => {
        const abs = path.join(dir, file);
        const stat = fs.statSync(abs);
        const content = fs.readFileSync(abs, 'utf8');
        const { name, description } = this.parseMemoryFrontmatter(content);
        return {
          file,
          name: name || file.replace(/\.md$/i, ''),
          description,
          size: stat.size,
          modified: stat.mtimeMs,
        };
      })
      .sort((a, b) => b.modified - a.modified);
  }

  // Full content of one memory note, for the edit view.
  readProjectMemory(projectId: string, file: string) {
    const abs = this.resolveMemoryPath(projectId, file);
    return { file, content: fs.readFileSync(abs, 'utf8') };
  }

  // Overwrite a memory note's content (the human editing what Claude wrote).
  writeProjectMemory(projectId: string, file: string, content: string) {
    const abs = this.resolveMemoryPath(projectId, file);
    fs.writeFileSync(abs, String(content ?? ''));
    return this.readProjectMemory(projectId, file);
  }

  // Delete one memory note, and drop its line from MEMORY.md (Claude's own
  // index) if present, so a later task's agent doesn't find a dangling
  // reference to a note the human just removed.
  deleteProjectMemory(projectId: string, file: string) {
    const abs = this.resolveMemoryPath(projectId, file);
    fs.rmSync(abs, { force: true });
    const indexPath = path.join(this.projectMemoryDir(projectId), 'MEMORY.md');
    try {
      const lines = fs.readFileSync(indexPath, 'utf8').split('\n');
      const kept = lines.filter((line: string) => !line.includes(`](${file})`));
      if (kept.length !== lines.length) fs.writeFileSync(indexPath, kept.join('\n'));
    } catch { /* no index file — nothing to clean up */ }
    return true;
  }

  // A request's base branch, and its optional tip, must name something the
  // task's clone will be able to fork from. Nothing checked them before this:
  // the first thing to look them up was entrypoint.sh's `checkout -b task/<id>
  // <fork point>`, which runs after the image build and the container start, so
  // a typo (or a branch deleted since the form remembered it) was reported
  // minutes later as a container that died during setup. Existing in the host
  // repo is not enough on its own — a commit only a reflog, a stash or
  // FETCH_HEAD keeps alive resolves there but is absent from the clone, and
  // that spelling of the same deferred death is what cloneForkVerdict's
  // 'unreachable' answer catches. Throws with the name that failed; both
  // compose forms render the message.
  requireRefsExist(hostRepoDir: string, baseBranch: string, tip: string | null) {
    const base = String(baseBranch ?? '').trim();
    if (!base) throw new Error('base branch required');
    this.requireForkable(hostRepoDir, base, 'base branch');
    if (tip) this.requireForkable(hostRepoDir, tip, 'tip');
  }

  requireForkable(hostRepoDir: string, name: string, what: 'base branch' | 'tip') {
    const verdict = cloneForkVerdict(hostRepoDir, name);
    if (verdict === 'missing') throw new Error(`no such ${what} in the repository: ${name}`);
    if (verdict === 'unreachable')
      throw new Error(
        `${what} ${name} is not on any branch, tag or remote-tracking ref, so a task's clone of the repository would not contain it`,
      );
  }

  // Refuse a request against a repository a task container cannot `git clone`
  // (see partialCloneMarker in git.ts). Without this the failure lands minutes
  // later inside the container as an opaque pack-objects/"repository
  // corruption" death, and every retry replays it — the repository itself has
  // to change, so the answer belongs in the form, with the remedy.
  requireCloneableRepo(hostRepoDir: string) {
    const marker = partialCloneMarker(hostRepoDir);
    if (marker)
      throw new Error(
        `the project repository is a partial clone (${marker}): a task clones the repository offline inside its container, which fails on objects a filter left out. Complete it first (git fetch --refetch, then remove that config), or point the project at a full clone`,
      );
  }

  // Each context directory becomes a `podman run -v <dir>:/context/<name>:ro`
  // mount when the task's container is created. podman refuses the whole
  // container for a source that doesn't exist (statfs ENOENT) and cannot parse
  // a source with a colon in it (`-v` splits on colons), and by then the
  // request exists and every retried turn replays the same mount. Refuse the
  // path instead, naming it, while the human is still in the form (or, for
  // addContextDir, before the path is stored).
  requireContextDirs(dirs: string[]) {
    for (const dir of dirs) {
      if (dir.includes(':'))
        throw new Error(`context directory path contains ':', which podman cannot mount: ${dir}`);
      let stat;
      try {
        stat = fs.statSync(dir);
      } catch {
        throw new Error(`no such context directory: ${dir}`);
      }
      if (!stat.isDirectory()) throw new Error(`context path is not a directory: ${dir}`);
    }
  }

  // The vendor a request runs, and the model and effort it runs at, given the
  // account it named and whatever model/effort it picked. The vendor is the
  // account's (the default account's when none is named). Each of model/effort
  // is the request's own pick, else the account's default for its vendor, else
  // the vendor's own default, Claude's from settings.ts, Codex's from its
  // catalogue. Shared by createTask and startDraft so a draft and a direct
  // request resolve them the same way.
  resolveAgentChoice(
    accountId: string | null | undefined,
    model?: string | null,
    effort?: string | null,
  ): { vendor: Vendor; model: string; effort: string } {
    const account = accountId ? this.accounts.find((a) => a.id === accountId) : this.defaultAccount();
    const vendor: Vendor = account ? accountVendor(account) : 'claude';
    const settings = readSettings(this.config.settingsFile);
    const m = model || account?.defaultModel || (vendor === 'codex' ? defaultCodexModel(FALLBACK_CODEX_MODELS) : settings.model);
    // A default account can change while a form is open. Reject a mismatched
    // selection before queuing work instead of sending it to the wrong CLI or
    // silently replacing the model. Claude still accepts explicit model IDs.
    const isCodexModel = FALLBACK_CODEX_MODELS.some((x) => x.id === m);
    if ((vendor === 'codex' && !isCodexModel) || (vendor === 'claude' && isCodexModel)) {
      throw new Error(`model ${m} is not available for the ${vendor === 'codex' ? 'Codex' : 'Claude'} account. Choose a model for that account and submit again.`);
    }
    const codexEffort = FALLBACK_CODEX_MODELS.find((x) => x.id === m)?.defaultEffort || 'medium';
    const e = effort || account?.defaultEffort || (vendor === 'codex' ? codexEffort : settings.effort);
    return { vendor, model: m, effort: e };
  }

  createTask({ title, requestText, baseBranch, tip, projectId, contextDirs, model, effort, accountId }: NewTask) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    // Same check startDraft runs when a draft is sent: a request with nothing
    // in it enqueues a turn whose prompt asks for nothing. The app form guards
    // this itself; this covers every other caller of the command.
    const requestBody = String(requestText ?? '');
    if (!requestBody.trim()) throw new Error('request text required');
    // Re-validate the project's repo still resolves — it was only checked once,
    // at project-creation time, and may have since moved/been deleted/unmounted
    // (mirrors the old new-request form's re-check right before every task).
    let hostRepoDir: string;
    try {
      hostRepoDir = resolveHostRepoDir(project.host_gitdir);
    } catch (e) {
      throw new Error(`project repository no longer resolves: ${errorMessage(e)}`);
    }
    const uuid = randomUUID(); // Claude Code --session-id must be a valid UUID
    const id = uuid.slice(0, 8); // short id for display/paths
    const ws = path.join(this.config.tasksRoot, id);
    const t = now();
    // Trim before resolving: path.resolve('') (and ' /x' and friends) resolves
    // relative to this process's cwd, which would quietly mount an unrelated
    // host directory into the container.
    const ctx = Array.isArray(contextDirs)
      ? contextDirs.map((d: string) => String(d ?? '').trim()).filter(Boolean).map((d) => path.resolve(d))
      : [];
    // Which subscription this task authenticates as. If the caller named an
    // account that no longer exists, drop it to null so it falls back to the
    // default account at container-launch time (tokenForTask/codexAccountForTask).
    const acctId = accountId && this.accounts.some((a) => a.id === accountId) ? accountId : null;
    // The vendor, model and effort it runs at, recorded on the row so it stays
    // what it was even after the account or a global default moves. The vendor
    // is copied from the account because a removed account must not orphan the
    // task's on-disk conversation onto the wrong CLI.
    const { vendor, model: effectiveModel, effort: effectiveEffort } = this.resolveAgentChoice(acctId, model, effort);
    // The base and the optional fork point (github-integration-spike.md §4) are
    // stored trimmed: what entrypoint.sh receives is the stored value, and
    // `git rev-parse "main "` resolves nothing — validating the trimmed name
    // but storing the typed one made a trailing space fatal, one container
    // later. Empty/absent tip → null, so entrypoint.sh forks the task branch
    // off base_branch as before.
    const base = String(baseBranch ?? '').trim();
    const tipRef = tip && String(tip).trim() ? String(tip).trim() : null;
    this.requireCloneableRepo(hostRepoDir);
    this.requireRefsExist(hostRepoDir, base, tipRef);
    this.requireContextDirs(ctx);
    this.db.run(
      q.insertInto('task').values({
        id, title, request_text: requestBody, base_branch: base, tip: tipRef,
        host_gitdir: project.host_gitdir, project_id: projectId, session_id: uuid,
        workspace_dir: ws, context_dirs: JSON.stringify(ctx), model: effectiveModel,
        effort: effectiveEffort, account_id: acctId, vendor,
        lifecycle: 'QUEUED', run_state: 'idle', created_at: t, updated_at: t,
      }),
    );
    // Remembered so the new-request form can default to it next time (per project).
    this.db.run(
      q.updateTable('project').set({ last_used_branch: base, updated_at: t }).where('id', '=', projectId),
    );
    const task = this.requireTask(id);
    // the request is nothing special: it's the first message of the conversation
    this.addMessage(id, { author: 'human', kind: 'request', body: requestText, ts: t });
    this.enqueueTurn(id, 'initial', this.turnPrompt('initial', task));
    this.emitTask(task);
    this.emit('project:updated', this.getProject(projectId));
    this.tick();
    return id;
  }

  // Create an empty DRAFT task: it shows in the sidebar's Draft section and is
  // edited in place via updateDraft, but no turn is enqueued and no request
  // message is written until startDraft promotes it. session_id/workspace_dir
  // are allocated now (they're NOT NULL and stable) even though nothing runs
  // until the draft is started. draft_saved=0 marks it as freshly-composed —
  // the compose form still offers Cancel (which just deleteTask's it) until the
  // human explicitly keeps it via "Create as draft" (updateDraft {saved:true}).
  createDraft({ projectId }: { projectId: string }) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    try {
      resolveHostRepoDir(project.host_gitdir);
    } catch (e) {
      throw new Error(`project repository no longer resolves: ${errorMessage(e)}`);
    }
    const uuid = randomUUID();
    const id = uuid.slice(0, 8);
    const ws = path.join(this.config.tasksRoot, id);
    const t = now();
    // Same fallback chain the compose form has: what this project last used,
    // else the branch its repo has checked out (createProject records that for
    // a project created since, but not for one older than it), else the old
    // hardcoded guess.
    const baseBranch =
      project.last_used_branch || currentBranch(resolveHostRepoDir(project.host_gitdir)) || 'origin/master';
    // Seed the draft with the project's default extra context dirs — new
    // requests inherit them (the compose form can still drop any per-request).
    let inheritedCtx = [];
    try {
      const arr = JSON.parse(project.context_dirs || '[]');
      if (Array.isArray(arr)) inheritedCtx = arr;
    } catch {
      inheritedCtx = [];
    }
    this.db.run(
      q.insertInto('task').values({
        id, title: '', request_text: '', base_branch: baseBranch,
        host_gitdir: project.host_gitdir, project_id: projectId, session_id: uuid,
        workspace_dir: ws, context_dirs: JSON.stringify(inheritedCtx),
        lifecycle: 'DRAFT', run_state: 'idle', draft_saved: 0, created_at: t, updated_at: t,
      }),
    );
    const task = this.requireTask(id);
    this.emitTask(task);
    return id;
  }

  // Save compose-form edits to a draft in place (autosaved by the form — no
  // save button). Only the compose fields are writable, and only while the task
  // is still a DRAFT; a started task's request is immutable. `patch.saved` flips
  // draft_saved (the "Create as draft" action). Doesn't touch `updated_at` —
  // autosaving edits shouldn't bump the sidebar's timestamp/ordering; that only
  // advances once the draft is actually submitted (startDraft).
  updateDraft(taskId: string, patch: DraftPatch = {}): TaskRow {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    if (task.lifecycle !== 'DRAFT') throw new Error('task is not a draft');
    const fields: any = {};
    if ('title' in patch) fields.title = String(patch.title ?? '');
    if ('requestText' in patch) fields.request_text = String(patch.requestText ?? '');
    // Stored trimmed, like createTask stores its base: the stored spelling is
    // what the container's checkout resolves, and a trailing space resolves
    // nothing there.
    if (patch.baseBranch && String(patch.baseBranch).trim())
      fields.base_branch = String(patch.baseBranch).trim();
    // Optional fork point; empty string clears it (fork off base_branch instead).
    if ('tip' in patch) fields.tip = patch.tip && String(patch.tip).trim() ? String(patch.tip).trim() : null;
    if ('contextDirs' in patch) {
      // Trim before resolving — see createTask.
      const ctx = Array.isArray(patch.contextDirs)
        ? patch.contextDirs.map((d: string) => String(d ?? '').trim()).filter(Boolean).map((d) => path.resolve(d))
        : [];
      fields.context_dirs = JSON.stringify(ctx);
    }
    if ('model' in patch) fields.model = patch.model || null;
    if ('effort' in patch) fields.effort = patch.effort || null;
    if ('advisor' in patch) fields.advisor = patch.advisor || null;
    if ('accountId' in patch) {
      fields.account_id =
        patch.accountId && this.accounts.some((a) => a.id === patch.accountId) ? patch.accountId : null;
    }
    if ('saved' in patch) fields.draft_saved = patch.saved ? 1 : 0;
    // What this edit stopped naming — the human took a chip off the compose
    // box's strip, so the file behind it is now referenced by nothing.
    const dropped = new Set<string>();
    if ('requestText' in patch) {
      const kept = storedAttachmentNames(fields.request_text);
      for (const name of storedAttachmentNames(task.request_text)) {
        if (!kept.has(name)) dropped.add(name);
      }
    }
    this.updateTask(taskId, fields);
    this.reclaimAttachments(dropped); // after the write, so the check reads the new text
    this.emitTask(taskId);
    return this.requireTask(taskId);
  }

  // Add a block of Markdown (the review's "add this selection to a request"
  // gesture — a fenced code snippet) to a draft's request text. Either to an
  // existing draft (`taskId`) or to a brand-new one in `projectId`, so both menu
  // entries are one call.
  //
  // Done here rather than as a read-modify-write in the renderer because the
  // draft may be open in a compose form in another window: the append has to
  // land on whatever is *persisted* right now, not on a snapshot the caller read
  // a while ago. The form adopts the result when it sees the row change
  // (DraftDetail.tsx).
  appendToDraft({ taskId, projectId, text }: { taskId?: string | null; projectId: string; text: string }) {
    const block = String(text ?? '').trim();
    if (!block) throw new Error('nothing to add');
    let id = taskId;
    if (id) {
      const task = this.getTask(id);
      if (!task) throw new Error('no such task');
      if (task.lifecycle !== 'DRAFT') throw new Error('task is not a draft');
    } else {
      id = this.createDraft({ projectId });
    }
    const requestText = appendToRequestText(this.requireTask(id).request_text, block);
    this.updateDraft(id, { requestText });
    const draft = this.requireTask(id);
    // Deliberately not the whole row — a draft that already carries a pasted
    // screenshot is megabytes of data: URI the caller doesn't need back.
    return { id, title: draft.title, created: !taskId };
  }

  // Promote a draft into a real, running request: persist any final form edits,
  // resolve the effective model/effort the same way createTask does, add the
  // first conversation message, enqueue the initial turn, and hand off to the
  // scheduler. From here the task is a normal QUEUED task and can't be edited
  // as a draft anymore.
  startDraft(taskId: string, patch: DraftPatch = {}) {
    const draft = this.getTask(taskId);
    if (!draft) throw new Error('no such task');
    if (draft.lifecycle !== 'DRAFT') throw new Error('task is not a draft');
    this.updateDraft(taskId, patch); // fold in the form's latest values first
    const task = this.requireTask(taskId);
    const requestText = task.request_text;
    if (!requestText.trim()) throw new Error('request text required');
    // Same checks createTask does, at the moment a draft becomes a real
    // request: the base/tip may have been typed days ago, or defaulted from a
    // branch the repo no longer has; a context dir may have been deleted (or
    // inherited from the project's defaults) since; the repository itself may
    // have become a partial clone.
    const hostRepoDir = resolveHostRepoDir(task.host_gitdir);
    this.requireCloneableRepo(hostRepoDir);
    this.requireRefsExist(hostRepoDir, task.base_branch, task.tip);
    this.requireContextDirs(this.contextMounts(task).map((m: { host: string }) => m.host));
    const { vendor, model: effectiveModel, effort: effectiveEffort } = this.resolveAgentChoice(
      task.account_id,
      task.model,
      task.effort,
    );
    const t = now();
    this.updateTask(taskId, {
      title: task.title || 'Untitled',
      model: effectiveModel,
      effort: effectiveEffort,
      // Codex has no advisor tool, and the form hides the field for a Codex
      // account, so a pick left over from a Claude account is dropped here.
      advisor: vendor === 'claude' ? task.advisor : null,
      vendor,
      lifecycle: 'QUEUED',
      draft_saved: 0,
      updated_at: t,
    });
    this.db.run(
      q.updateTable('project').set({ last_used_branch: task.base_branch, updated_at: t })
        .where('id', '=', task.project_id),
    );
    const started = this.requireTask(taskId);
    this.addMessage(taskId, { author: 'human', kind: 'request', body: requestText, ts: t });
    this.enqueueTurn(taskId, 'initial', this.turnPrompt('initial', started));
    this.emitTask(started);
    this.emit('project:updated', this.getProject(task.project_id));
    this.tick();
    return taskId;
  }

  // Validate a candidate host repo path for the New Project form: does it
  // resolve to a git repo (worktree, its .git dir, or a bare repo)? Never
  // throws — the form just wants a yes/no plus a reason to show.
  checkHostRepo(hostGitDir: string) {
    try {
      const dir = resolveHostRepoDir(path.resolve(hostGitDir || ''));
      return { valid: true, dir };
    } catch (e) {
      return { valid: false, error: errorMessage(e) };
    }
  }

  // Could a task fork from the name the compose form holds? The same question
  // requireRefsExist asks when the request is filed, as a yes/no for the form's
  // own check when a branch field loses focus, so a typo is reported at the
  // field instead of on the way to a container. `error` distinguishes the case
  // the field can't word itself: a commit that exists but that no branch, tag
  // or remote-tracking ref contains (the field's own message would call it "no
  // such branch", which is exactly what the human would then disbelieve).
  // Never throws: a repository path that doesn't resolve (or an empty name) is
  // not what this answers about, and reports valid.
  checkRef(hostGitDir: string, ref: string): { valid: boolean; error?: string } {
    const name = String(ref || '').trim();
    if (!name) return { valid: true };
    try {
      const dir = resolveHostRepoDir(path.resolve(hostGitDir || ''));
      const verdict = cloneForkVerdict(dir, name);
      if (verdict === 'unreachable')
        return { valid: false, error: 'not on any branch or tag, so a task cannot fork from it' };
      return { valid: verdict === 'ok' };
    } catch {
      return { valid: true };
    }
  }

  // Branch names for the new-request form's base-branch autocomplete.
  // Returns [] (rather than throwing) whenever the path isn't a git repo yet —
  // the user may still be mid-typing it.
  listBranches(hostGitDir: string) {
    try {
      const dir = resolveHostRepoDir(path.resolve(hostGitDir || ''));
      return gitListBranches(dir);
    } catch {
      return [];
    }
  }

  // --- Codebase tab: browse the project's host repo working tree -----------
  // The tab defaults to the live working tree, but a `revision` (branch/commit)
  // can be selected instead — `null`/absent means the (dirty) working tree, any
  // other value is a commit-ish read via git. A revision string is validated to
  // a real commit here so a bogus value fails loud rather than silently falling
  // back to the working tree.
  resolveCodebaseRev(project: ProjectRow, revision: string | null) {
    const rev = revision == null ? null : String(revision);
    if (!rev || rev === WORKTREE_REV) return null;
    const dir = resolveHostRepoDir(project.host_gitdir);
    if (!resolveCommitish(dir, rev)) throw new Error(`no such revision: ${rev}`);
    return rev;
  }

  // Flat file list (tracked + untracked-but-not-ignored on the working tree, or
  // the tree's files at a revision); the renderer builds the nested directory
  // tree client-side.
  listCodebaseFiles(projectId: string, revision: string | null) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    const dir = resolveHostRepoDir(project.host_gitdir);
    const rev = this.resolveCodebaseRev(project, revision);
    return rev ? listFilesAtRevision(dir, rev) : listTrackedFiles(dir);
  }

  // Per-file code statistics for every file in the tree, keyed by repo-relative
  // path: `{ 'src/a.ts': { language, lines, code, comment, blank, complexity,
  // uloc, … } }` — whatever `scc` reports (scc.ts). The tree shows one of them
  // per row (which one is the user's pick) and sums directories client-side, so
  // one call per (project, revision) covers the whole tab — fetched alongside
  // the file list and deliberately separate from it, so the tree paints
  // immediately and the numbers fill in when they arrive.
  //
  // A failure to count is a first-class answer, not an exception: it comes back
  // as `{ files: {}, error }` so the sidebar can say why instead of rendering
  // countless rows with no explanation. scc walks the tree itself, so unlike the
  // counter this replaced there's no file list to pass it.
  //
  // It runs in a container (scc.ts), which makes this the same two preparations
  // the peek does on the same tab: the tree the container will mount — the
  // working tree, or the checkout materialized for a revision, *shared* with the
  // peek's container rather than extracted a second time — and the project's
  // derived image (codebaseImage). Both are memoized, so the second of the two
  // features to ask pays nothing.
  async codebaseLoc(projectId: string, revision: string) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    const repoDir = resolveHostRepoDir(project.host_gitdir);
    const rev = this.resolveCodebaseRev(project, revision);
    try {
      // Which tree, first — a selected revision has to exist on disk for scc to
      // walk it either way, so this is common to both modes (counting the working
      // tree while `rev` names the cache entry would file the wrong numbers under
      // that revision forever).
      const dir = rev ? this.materializeCodebaseRevision(project, rev) : repoDir;
      if (this.config.sccHost) return { files: await countTree(dir, { rev, host: true }) };
      return { files: await countTree(dir, { rev, image: await this.codebaseImage(projectId, repoDir) }) };
    } catch (err) {
      return { files: {}, error: errorMessage(err) };
    }
  }

  // The image a Codebase-tab container runs: the project's derived image where it
  // has a `.greenhouse/Containerfile`, else the base one — resolved through the
  // same memoized thunk the peek uses (projectImageFor), so the two features
  // share one build rather than racing two.
  //
  // The base image is ensured first for the reason lsp.ts gives at its own call:
  // scc lives in that Containerfile, so an image built before it landed has no
  // scc and every count would fail with 127. Skipped when imageDir isn't a real
  // Containerfile (a packaged deployment that pre-builds the image).
  async codebaseImage(projectId: string, repoDir: string) {
    await this.ensureReviewImage();
    return this.projectImageFor(projectId, repoDir, 'HEAD')();
  }

  // The review image (reviewImage), built first if its sources changed. Also the
  // image a desktop Live Revision's sound server runs from, since it installs
  // PulseAudio for the agent display.
  async ensureReviewImage() {
    const { image, target } = this.reviewImage();
    if (this.config.imageDir && fs.existsSync(path.join(this.config.imageDir, 'Containerfile'))) {
      await ensureImage(image, this.config.imageDir, {
        target,
        claudeVersion: readSettings(this.config.settingsFile).claudeCodeVersion || '',
        codexVersion: readSettings(this.config.settingsFile).codexVersion || '',
      });
    }
    return image;
  }

  // Raw file content for the Codebase tab's viewer. On the working tree it reads
  // straight off disk (not `git show HEAD:path`) so uncommitted edits show up
  // too; at a revision it reads the blob from that commit.
  readCodebaseFile(projectId: string, filePath: string, revision: string | null) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    const dir = resolveHostRepoDir(project.host_gitdir);
    const rel = String(filePath || '');
    const rev = this.resolveCodebaseRev(project, revision);
    if (rev) return readFileAtRevision(dir, rev, rel, MAX_CODEBASE_FILE_SIZE);
    const abs = path.resolve(dir, rel);
    // Reachable from the renderer with an arbitrary string — confine it to
    // the repo rather than trusting the caller not to send '../../etc/passwd'.
    if (abs !== dir && !abs.startsWith(dir + path.sep)) throw new Error('path escapes repository');
    const stat = fs.statSync(abs);
    if (!stat.isFile()) throw new Error('not a file');
    if (stat.size > MAX_CODEBASE_FILE_SIZE) {
      return { path: rel, size: stat.size, truncated: true, binary: false, content: '' };
    }
    const buf = fs.readFileSync(abs);
    const binary = buf.subarray(0, 8000).includes(0);
    return { path: rel, size: stat.size, truncated: false, binary, content: binary ? '' : buf.toString('utf8') };
  }

  // An image embedded by a Markdown doc read out of the repo — a design doc's
  // `![alt](./flow.svg)` — handed back as a `data:` URI the renderer's img-src
  // CSP already allows. Read the same two ways readCodebaseFile is (working tree
  // off disk, or the blob at a revision) so the picture matches the prose the
  // sheet is showing.
  readCodebaseImage(projectId: string, filePath: string, revision: string | null) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    const dir = resolveHostRepoDir(project.host_gitdir);
    const rel = String(filePath || '');
    const mime = CODEBASE_IMAGE_MIME[path.extname(rel).toLowerCase() as keyof typeof CODEBASE_IMAGE_MIME];
    if (!mime) throw new Error('not an image');
    const rev = this.resolveCodebaseRev(project, revision);
    let buf;
    if (rev) {
      buf = readBlobAtRevision(dir, rev, rel, MAX_CODEBASE_IMAGE_SIZE);
    } else {
      const abs = path.resolve(dir, rel);
      // Same confinement as readCodebaseFile: the path comes from a doc's own
      // link text, which is no more trustworthy than any renderer string.
      if (abs !== dir && !abs.startsWith(dir + path.sep)) throw new Error('path escapes repository');
      const stat = fs.statSync(abs);
      if (!stat.isFile()) throw new Error('not a file');
      if (stat.size > MAX_CODEBASE_IMAGE_SIZE) throw new Error('file too large');
      buf = fs.readFileSync(abs);
    }
    return { path: rel, dataUrl: `data:${mime};base64,${buf.toString('base64')}` };
  }

  // A window of a Codebase file's lines (the readTaskFile analog for the LSP
  // peek's snippets), read from the working tree or the selected revision.
  readCodebaseFileLines(projectId: string, revision: string, filePath: string, fromLine: number, count: number) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    const dir = resolveHostRepoDir(project.host_gitdir);
    const rel = String(filePath || '');
    const rev = this.resolveCodebaseRev(project, revision);
    if (rev) return readFileLinesAtRevision(dir, rev, rel, fromLine, count);
    const abs = path.resolve(dir, rel);
    if (abs !== dir && !abs.startsWith(dir + path.sep)) throw new Error('path escapes repository');
    const stat = fs.statSync(abs);
    if (!stat.isFile()) throw new Error('not a file');
    const all = fs.readFileSync(abs, 'utf8').split('\n');
    if (fromLine == null) return { path: rel, content: all.join('\n'), totalLines: all.length };
    const start = Math.max(1, fromLine);
    const end = Math.min(all.length, start + (count || 1) - 1);
    return { path: rel, fromLine: start, lines: all.slice(start - 1, end), totalLines: all.length };
  }

  // The revisions offered by the Codebase tab's picker: the working tree
  // (always) plus the repo's branches, with the current branch flagged so the
  // picker can label it. Arbitrary commits are entered free-text and validated
  // by resolveCodebaseRev on selection, so they don't need listing here.
  listCodebaseRevisions(projectId: string) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    const dir = resolveHostRepoDir(project.host_gitdir);
    const head = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    return {
      branches: gitListBranches(dir),
      currentBranch: head.code === 0 && head.out && head.out !== 'HEAD' ? head.out : null,
    };
  }

  // Content + filename search across the Codebase tab's tree — ripgrep over the
  // working tree, or `git grep` at the selected revision. Same literal, smart-
  // case matching and result shape either way, so hits line up with the tree.
  async searchCodebase(projectId: string, query: string, revision: string) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    const dir = resolveHostRepoDir(project.host_gitdir);
    return this.searchTree(projectId, dir, query, this.resolveCodebaseRev(project, revision));
  }

  // The same search over a review source's *reviewed* tree — for a task, the clone
  // the diff, the LSP index and readSourceFile all read from, so a hit is the code
  // as the agent left it rather than as the host repo still has it. Drives the
  // review's search sheet (design/side-sheets.md §1): select a string in a diff,
  // search it here.
  async searchSource(source: ReviewSource, query: string) {
    const src = this.resolveReviewSource(source);
    // A clone/checkout on disk, never a git revision — a task's head is nothing
    // the host repo can name (see taskRepoDir), so it's the rg path.
    return this.searchTree(src.key, src.treeDir(), query, null);
  }

  // One tree's content + filename search, shared by both of the above: ripgrep
  // over a working tree, `git grep` at a revision. `key` scopes the abort so a
  // project's and a task's searches don't cancel each other.
  async searchTree(key: string, dir: string, query: string, rev: string | null) {
    // Real-time search fires one call per keystroke; abort this tree's previous
    // in-flight search so a stale one can't hold CPU or outrace this.
    this.searchAborters.get(key)?.abort();
    const ac = new AbortController();
    this.searchAborters.set(key, ac);
    try {
      // Filename matches are surfaced above the content hits (see the renderer).
      const files = rev ? listFilesAtRevision(dir, rev) : listTrackedFiles(dir);
      const fileMatches = filterFilenames(files, query, MAX_FILENAME_RESULTS);
      const res = rev
        ? await searchAtRevision(dir, rev, query, MAX_SEARCH_RESULTS, { signal: ac.signal })
        : await searchWorkingTree(dir, query, MAX_SEARCH_RESULTS, { signal: ac.signal });
      // A superseded search is discarded by the renderer regardless; on any
      // other outcome (hits, none, or the tool missing) still attach the
      // filename matches so filename search keeps working.
      return res.aborted ? res : { ...res, fileMatches };
    } finally {
      if (this.searchAborters.get(key) === ac) this.searchAborters.delete(key);
    }
  }

  renameTask(taskId: string, title: string) {
    const t = String(title || '').trim();
    if (!t) throw new Error('title required');
    this.updateTask(taskId, { title: t });
    this.emitTask(taskId);
  }

  // Retarget an in-progress request onto a different base branch. Drafts change
  // their base through the compose form (updateDraft); a finished task
  // (ADOPTED/MERGED/ABANDONED) reads its diff from the recorded base sha, so its
  // base is frozen. Everything downstream — the review diff (reviewRefs),
  // mergeability, the merge target (mergeToBase), and the rebase prompt — reads
  // task.base_branch fresh on each call, so it picks up the new value
  // automatically; the one thing that doesn't is the container's task branch,
  // which was forked from the *old* base at first spawn. So if the task has
  // already delivered a review (head_commit set), re-root that branch onto the
  // new base with the same recompute-mergeability + ask-the-agent-to-rebase flow
  // used when the base moves out from under a task (see mergeTask), so the diff
  // and mergeability become a true comparison against the new base. A task that
  // hasn't submitted yet simply retargets — its branch (if one exists) is rebased
  // at merge time or on demand.
  changeBaseBranch(taskId: string, baseBranch: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    if (task.lifecycle === 'DRAFT') throw new Error('change a draft’s base in the compose form');
    if (['ADOPTED', 'MERGED', 'ABANDONED'].includes(task.lifecycle))
      throw new Error('cannot change the base of a finished request');
    const next = String(baseBranch || '').trim();
    if (!next) throw new Error('base branch required');
    if (next === task.base_branch) return this.getTask(taskId);
    const prev = task.base_branch;
    const t = now();
    // Retargeting onto a remote-tracking branch must retarget onto what that
    // branch is now, not onto the host repo's last fetched copy of it: the
    // mergeability recompute below and any rebase turn that follows both read
    // the host's ref.
    fetchRemotesFor(this.hostRepoDir(task), [next]);
    this.updateTask(taskId, { base_branch: next, updated_at: t });
    // Remembered per project so the next request defaults to it, same as
    // createTask/startDraft.
    this.db.run(
      q.updateTable('project').set({ last_used_branch: next, updated_at: t })
        .where('id', '=', task.project_id),
    );
    this.recomputeMergeability(taskId);
    // Already-reviewed work: re-root it so the review reflects the new base.
    if (task.head_commit) {
      this.addMessage(taskId, {
        author: 'human',
        kind: 'rebase',
        body: `Changed the base branch from \`${prev}\` to \`${next}\`.`,
        // Structured so the review view can render this as a compact GitHub-style
        // timeline action ("changed the base branch from X to Y") rather than a
        // full comment card; body stays as the fallback for pre-payload messages.
        payload: { event: 'base-change', from: prev, to: next },
      });
      this.enqueueTurn(taskId, 'rebase', this.turnPrompt('rebase', this.requireTask(taskId)));
      this.updateTask(taskId, { unread: 0 }); // turn-take: human -> ai
      this.tick();
    }
    this.emitTask(taskId);
    this.emit('project:updated', this.getProject(task.project_id));
    return this.getTask(taskId);
  }

  // Add a read-only context directory to a request that has already started.
  // The directory is bound into the task's staging directory
  // (ensureContextStaging) before it is stored, so a running container sees it
  // at once, the agent process keeps running, and a path that cannot be
  // mounted is refused rather than stored.
  async addContextDir(taskId: string, dir: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    if (task.lifecycle === 'DRAFT') throw new Error('add a draft’s context directories in the compose form');
    if (['ADOPTED', 'MERGED', 'ABANDONED'].includes(task.lifecycle))
      throw new Error('cannot add a context directory to a finished request');
    // Trim before resolving, as createTask does.
    const next = path.resolve(String(dir ?? '').trim());
    this.requireContextDirs([next]);
    const dirs = this.contextMounts(task).map((m: { host: string }) => m.host);
    if (dirs.includes(next)) return task;
    const contextDirs = JSON.stringify([...dirs, next]);
    await this.ensureContextStaging({ ...task, context_dirs: contextDirs });
    this.updateTask(taskId, { context_dirs: contextDirs, updated_at: now() });
    this.emitTask(taskId);
    return this.requireTask(taskId);
  }

  // Bind the task's context directories into its /context staging directory
  // (context-mounts.ts), returning that directory.
  ensureContextStaging(task: TaskRow) {
    return ensureContextStaging(task.workspace_dir, this.contextMounts(task));
  }

  // Whether the task's container predates the /context staging mount, which a
  // context directory added since needs. Only containers created before
  // ensureContextStaging existed, with one mount per directory, lack it.
  async lacksContextStaging(task: TaskRow) {
    if (!task.container || !this.contextMounts(task).length) return false;
    const { code, out } = await run(['inspect', '-f', '{{range .Mounts}}{{println .Destination}}{{end}}', task.container]);
    return code === 0 && !out.split('\n').some((l) => l.trim() === '/context');
  }

  markTaskRead(taskId: string) {
    const task = this.getTask(taskId);
    if (!task || !task.unread) return;
    this.updateTask(taskId, { unread: 0 });
    this.emitTask(taskId);
  }

  // The manual counterpart: "I've seen this but I'm not done with it", from the
  // request row's right-click menu. Deliberately not gated on lifecycle — the
  // flag only drives the sidebar's bold title and the rail's project dot, so
  // it's meaningful on anything that shows up in that list. `updated_at` is
  // left alone: this is a note-to-self about the *reader*, not activity on the
  // request, and touching it would reshuffle the list under the cursor.
  markTaskUnread(taskId: string) {
    const task = this.getTask(taskId);
    if (!task || task.unread) return;
    this.updateTask(taskId, { unread: 1 });
    this.emitTask(taskId);
  }

  // Defaults/options for the request-creation form: the valid model/effort
  // choices, and the user's app-level defaults (Configuration modal) that
  // prefill new requests.
  // Offer only supported logins in the request picker. Account management also
  // shows legacy setup tokens so the human can remove them.
  getConfig() {
    const claudeEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
    // The model and effort choices per vendor, so the request form shows the
    // options for the chosen account's CLI. Each model names the effort ladder
    // it accepts (Claude's is one ladder for all; Codex's differs per model) and
    // its own default. The Claude list stays the hardcoded aliases plus the
    // fast-mode entry; the Codex list is its catalogue (codex-config.ts). The
    // top-level models/efforts stay Claude's, for readers that predate `agents`.
    const claudeModels = ['opus', 'sonnet', 'haiku', 'fable', FAST_MODE_MODEL].map((id) => ({
      id,
      label: id,
      efforts: claudeEfforts,
      defaultEffort: 'medium',
    }));
    const codexModels = FALLBACK_CODEX_MODELS.map((m) => ({
      id: m.id,
      label: m.displayName,
      efforts: m.efforts,
      defaultEffort: m.defaultEffort,
    }));
    return {
      models: ['opus', 'sonnet', 'haiku', 'fable', FAST_MODE_MODEL],
      efforts: claudeEfforts,
      agents: { claude: { models: claudeModels }, codex: { models: codexModels } },
      defaultMaxConcurrent: this.config.maxConcurrent,
      // How many cores the host has, so the CPU-allowance field can say what
      // leaving it empty means on this machine.
      hostCpuCount: os.cpus().length,
      // The same for the memory-allowance field, in GiB to one decimal.
      hostMemoryGib: Math.round((os.totalmem() / 2 ** 30) * 10) / 10,
      defaultPreviewIdleTimeoutSec: this.config.previewIdleTimeoutSec,
      defaultContainerIdleTimeoutSec: this.config.containerIdleTimeoutSec,
      defaultLspIdleTimeoutSec: this.config.lspIdleTimeoutSec,
      defaultLiveRevisionImageTimeoutSec: this.config.liveRevisionImageTimeoutSec,
      defaultDesktopSoundLatencyMs: this.config.desktopSoundLatencyMs,
      // Where the Greenhouse API listens when it is switched on
      // (settings.apiEnabled), so the setting can say which socket a client
      // would open rather than making the human work out which runtime
      // directory this install resolved to. Empty when this process serves no
      // API at all (GREENHOUSE_API_SOCKET='').
      apiSocket: this.config.apiSocket,
      settings: readSettings(this.config.settingsFile),
      accounts: this.listAccounts().filter((a) => a.type === 'login' || a.type === 'codex'),
    };
  }

  // Effective concurrency cap: the Configuration-modal override if it's a
  // valid positive integer, else the app's configured default.
  maxConcurrent() {
    const n = Number(readSettings(this.config.settingsFile).maxConcurrent);
    return Number.isInteger(n) && n > 0 ? n : this.config.maxConcurrent;
  }

  // Effective CPU allowance for one agent container, as the figure podman's
  // `--cpus` takes: the Configuration-modal override when it's a positive
  // number, else the configured default, else every core the host has.
  //
  // An unset allowance resolves to the host's core count rather than to "no
  // flag at all", so every container gets an explicit quota. That is what makes
  // the setting live in both directions: `podman update --cpus` can tighten and
  // loosen an existing container's quota, but (through podman 4.3, measured) it
  // cannot clear one, so a container created with no quota could only gain the
  // human's limit by being recreated. A quota of exactly the host's cores is the
  // same allowance the hardware already imposes.
  agentCpus() {
    const n = Number(readSettings(this.config.settingsFile).agentCpus);
    if (Number.isFinite(n) && n > 0) return n;
    if (Number.isFinite(this.config.agentCpus) && this.config.agentCpus > 0) {
      return this.config.agentCpus;
    }
    return os.cpus().length;
  }

  // Effective memory allowance for one agent container, in bytes, as podman's
  // `--memory` takes it: the Configuration-modal override (GiB) when it's a
  // positive number, else all of the host's memory. Unset resolves to a figure
  // rather than to no flag for the same reason as agentCpus(): `podman update
  // --memory` can raise and lower a limit but (through podman 4.3, measured)
  // rejects both `-1` and `max`, so it cannot clear one.
  agentMemoryBytes() {
    const gib = Number(readSettings(this.config.settingsFile).agentMemoryGib);
    if (Number.isFinite(gib) && gib > 0) return Math.floor(gib * 2 ** 30);
    return os.totalmem();
  }

  // The flags both `podman run` and `podman update` take for the two allowances.
  agentLimitArgs() {
    return ['--cpus', String(this.agentCpus()), '--memory', String(this.agentMemoryBytes())];
  }

  // The GPUs an agent container and a Live Revision container are given, as the
  // list of values podman's `--device` takes (Configuration → Agent settings,
  // settings.ts's gpuDevices; commas or whitespace separate them). An empty list
  // means the flag is left off entirely, which is the default.
  //
  // Whichever value a host wants is the host's to know: `nvidia.com/gpu=all` is
  // the CDI device an NVIDIA machine with nvidia-container-toolkit exposes, and
  // it also injects the driver libraries a CUDA program needs; `/dev/dri` is the
  // render node an AMD or Intel GPU uses. Passing them through means the same
  // flag for both containers, so a Live Revision serving a model and the agent
  // that wrote it see the same hardware.
  gpuDevices() {
    const raw = String(readSettings(this.config.settingsFile).gpuDevices || '').trim()
      || String(this.config.gpuDevices || '').trim();
    return raw.split(/[\s,]+/).filter(Boolean);
  }

  // The above as `run` argv, ready to splice into a `podman run`.
  gpuDeviceArgs() {
    return this.gpuDevices().flatMap((d: string) => ['--device', d]);
  }

  // Same override pattern as maxConcurrent(), for the idle-timeout before the
  // container behind an unattended live demo or Live Revision is stopped.
  previewIdleTimeoutMs() {
    const n = Number(readSettings(this.config.settingsFile).previewIdleTimeoutSec);
    return (Number.isFinite(n) && n > 0 ? n : this.config.previewIdleTimeoutSec) * 1000;
  }

  // ...and for the idle-stop that bounds how long a task's container stays
  // frozen between turns (scheduleContainerIdleStop).
  containerIdleTimeoutMs() {
    const n = Number(readSettings(this.config.settingsFile).containerIdleTimeoutSec);
    return (Number.isFinite(n) && n > 0 ? n : this.config.containerIdleTimeoutSec) * 1000;
  }

  // ...and for how long a closed Live Revision's *image* is kept before it is
  // collected. The image is the one thing about this feature that costs real disk
  // (2.12 GB for Greenhouse's own, and the usual pattern is a different revision
  // each time), and keeping it is what makes reopening the same revision the
  // measured 0.74s rebuild instead of the whole build (§3.3).
  liveRevisionImageTimeoutMs() {
    const n = Number(readSettings(this.config.settingsFile).liveRevisionImageTimeoutSec);
    return (Number.isFinite(n) && n > 0 ? n : this.config.liveRevisionImageTimeoutSec) * 1000;
  }

  // ...and how long a desktop Live Revision's sound server buffers before the
  // desktop plays it, read per launch.
  desktopSoundLatencyMs() {
    const n = Number(readSettings(this.config.settingsFile).desktopSoundLatencyMs);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : this.config.desktopSoundLatencyMs;
  }

  // ...and for a review peek's own container, which keeps a separate clock
  // (lsp.ts reads this through us so the human's override applies live).
  lspIdleTimeoutMs() {
    const n = Number(readSettings(this.config.settingsFile).lspIdleTimeoutSec);
    return (Number.isFinite(n) && n > 0 ? n : this.config.lspIdleTimeoutSec) * 1000;
  }

  // Every work turn's prompt, with the human's standing instructions
  // (Configuration → Agent settings, `settings.additionalPrompt`) folded in.
  // Read here rather than baked into the task row, so editing the setting
  // reaches the turns enqueued after the edit — a live house rule, not a
  // property of the request. Side-question turns deliberately don't get it
  // (buildSideQuestionPrompt): they're not work, and a "when you change
  // code, ..." rule has nothing to say about answering a question.
  turnPrompt(reason: string, task: TaskRow, extra: PromptExtra = {}) {
    const { additionalPrompt, mode, agentDisplay } = readSettings(this.config.settingsFile);
    const agentDesktop = this.wantsDesktop();
    // Whether to tell the agent `find_requests` is there at all: read live off
    // the project (same reasoning as the standing instructions above) so turning
    // the setting off stops advertising a tool whose snapshot writeRequestIndex
    // is no longer writing.
    const project = this.getProject(task.project_id);
    const canFindRequests = !!project?.request_query_enabled;
    // The memories paragraph follows the same project setting the store's mount
    // follows (ensureContainer), read live like the rest. The mount itself only
    // moves on container (re)creation, so a mid-task enable describes a store
    // the running container gets on its next recreation; a mid-task disable
    // stops advertising the still-mounted store at the next turn. Both windows
    // close on their own, so no per-turn container inspection for this.
    const memoriesEnabled = !!project?.memories_enabled;
    // Same live read for the human's light/dark mode: which mode the review is
    // being read in is a property of the reader right now, not of the request,
    // so a flip steers the turns enqueued after it.
    // The agent display setting is read live as well, so switching it changes
    // the prompts of the turns enqueued after the switch.
    // Whether the project has a live view the human can open on this request,
    // read from the same base tip and overlay the button reads it from.
    const view = this.liveViewConfig(task);
    const liveView = 'config' in view
      ? { command: view.config.command, kind: ('display' in view.config ? 'wayland' : 'web') as 'wayland' | 'web' }
      : null;
    return buildPrompt(reason, task, {
      ...extra, additionalPrompt, canFindRequests, memoriesEnabled, agentDisplay, agentDesktop, uiMode: mode,
      agent: vendorOf(task), liveView,
    });
  }

  // Persist Configuration-modal edits (base dir / model / effort defaults).
  // Broadcasts so every open window (main + any popout config window) stays
  // in sync.
  saveSettings(patch: Record<string, any>) {
    writeSettings(this.config.settingsFile, patch);
    const cfg = this.getConfig();
    this.emit('config:updated', cfg);
    // Switching the automatic Claude Code update on applies a waiting update
    // now rather than at the poll's next tick, up to five minutes away.
    if (patch.claudeAutoUpdate === true) void this.refreshClaudeUpdate();
    return cfg;
  }

  // "Where the user left off" state that belongs to one task/project, kept on
  // that row itself rather than a separate blob — it's already included the
  // next time that row is fetched (getTask/listTasks, getProject/listProjects),
  // so there's no separate read to race against the row's own load. No event
  // emitted: these fire on every debounced scroll tick and nothing else needs
  // to react live to another window's scroll position.
  saveTaskScroll(taskId: string, tab: ReviewScrollTab, scrollTop: number) {
    const column = REVIEW_SCROLL_COLUMNS[tab];
    if (!column) throw new Error(`not a review tab: ${tab}`);
    this.db.run(q.updateTable('task').set(column, scrollTop).where('id', '=', taskId));
  }

  saveProjectScroll(projectId: string, scrollTop: number) {
    this.db.run(q.updateTable('project').set({ list_scroll: scrollTop }).where('id', '=', projectId));
  }

  // Remembers, per project, which request was last open (nav-rail "server"
  // switch restores it) — the DB-column analog of last_used_branch above.
  saveLastSelectedTask(projectId: string, taskId: string) {
    this.db.run(q.updateTable('project').set({ last_selected_task_id: taskId }).where('id', '=', projectId));
  }

  // Codebase tab "where you left off": which directories are expanded in the
  // tree, which file is open, and that file's scroll offset — same
  // row-column, no-separate-read approach as the scroll/last-open state above.
  saveCodebaseExpanded(projectId: string, expandedDirs: string[]) {
    this.db.run(
      q.updateTable('project').set({ codebase_expanded_dirs: JSON.stringify(expandedDirs) })
        .where('id', '=', projectId),
    );
  }

  saveCodebaseActiveFile(projectId: string, filePath: string) {
    this.db.run(q.updateTable('project').set({ codebase_active_file: filePath, codebase_scroll_top: 0 }).where('id', '=', projectId));
  }

  saveCodebaseScroll(projectId: string, scrollTop: number) {
    this.db.run(q.updateTable('project').set({ codebase_scroll_top: scrollTop }).where('id', '=', projectId));
  }

  // The Codebase tab's selected revision (branch/commit, or null/@worktree for
  // the working tree). Persisted like the other per-project "where you left off"
  // state so reopening the tab lands on the same revision.
  saveCodebaseRevision(projectId: string, revision: string) {
    this.db.run(q.updateTable('project').set({ codebase_revision: revision || null }).where('id', '=', projectId));
  }

  // Which statistic the Codebase tree shows on its rows. The id is the
  // renderer's (codebase-metrics.ts) and is stored opaquely — an id we no longer
  // know falls back to the default there rather than failing here.
  saveCodebaseMetric(projectId: string, metric: string) {
    this.db.run(q.updateTable('project').set({ codebase_metric: metric || null }).where('id', '=', projectId));
  }

  answerClarification(taskId: string, answers: string) {
    const task = this.requireTask(taskId);
    this.addMessage(taskId, { author: 'human', kind: 'answer', body: answers });
    this.enqueueTurn(taskId, 'clarify_answers', this.turnPrompt('clarify_answers', task, { answers }));
    // Clear is_waiting_on_user: the human just answered, so the agent (not the
    // human) owes the next action. The flag is set by ask_human and was
    // previously cleared *only* by submit_for_review, so it survived the whole
    // clarify_answers turn. That's normally invisible (stateLabel shows
    // 'working…' while run_state='running'), but when that turn is requeued —
    // e.g. a usage-limit hit parks it 'queued' while run_state cycles
    // blocked -> idle and waits for a slot — the stale flag resurfaces as a
    // spurious "needs you" even though nothing is required from the human.
    this.updateTask(taskId, { is_waiting_on_user: 0, updated_at: now(), unread: 0 }); // turn-take: human -> ai
    this.resumeIfPaused(task);
    this.emitTask(taskId);
    this.tick();
  }

  // Replying to a paused request resumes it: a reply asks the agent to act,
  // and the scheduler never starts a turn on a paused task (nextQueuedTurn),
  // so without this the turn just enqueued would sit until the human also
  // noticed the ⏸ and pressed Resume. The paused flag clears synchronously
  // inside resumeTask, so the caller's own tick() already schedules; the
  // container thaw it kicks off races ensureContainer's (idempotent unpauses).
  resumeIfPaused(task: TaskRow) {
    if (task.paused) this.resumeTask(task.id).catch(() => {});
  }

  // The human speaks to a busy agent. An answer (answerClarification) or a
  // review reply (submitReview) hands over a turn the agent asked for; this is
  // the remaining case: the agent is mid-turn, queued, blocked or paused, and
  // the human has something to tell it anyway. The message lands in the
  // conversation now and reaches the agent by whichever of three deliveries
  // fits the state it is in:
  //
  //   injected  — the default while a turn is really streaming: the message is
  //               written into that turn (ClaudeSession#injectMessage) and
  //               Claude Code hands it to the agent at its next tool result,
  //               without ending anything. No turn of its own, so nothing waits
  //               for the current one to finish.
  //   queued    — nothing is streaming to inject into (a container still
  //               building, a task queued, blocked or paused mid-build, no live
  //               process after a restart), so the message becomes a
  //               `human_message` turn the scheduler starts when it can.
  //   interrupt — the human asked for the running turn to end now, so it is
  //               ended with the same control-protocol interrupt a terminal
  //               signal uses (ClaudeSession#interruptTurn) and the message
  //               goes out as a `human_message` turn against the still-warm
  //               session.
  //
  // On a paused request all three resume it first: sending a message is asking
  // the agent to act on it, and a paused container's claude is frozen and would
  // not read anything written to it until thawed.
  //
  // design/intermediate-messages.md is the write-up, including the measured
  // reason an injected message keeps the turn open for a few seconds after its
  // `result`.
  sendMessage(taskId: string, body: string, { interrupt = false }: { interrupt?: boolean } = {}) {
    const task = this.requireTask(taskId);
    // The agent finished and handed the request back while this message was
    // being written. Refusing is the point: the request now wants a review
    // reply (or an answer to the questions), which is a different composer and
    // a different turn, so the app keeps the text and says what happened rather
    // than sending it somewhere the human did not aim it. HANDED_BACK_MESSAGE
    // is what the renderer matches on (ConversationComposer.tsx).
    if (['AWAITING_REVIEW', 'CLARIFYING'].includes(task.lifecycle)) {
      throw new Error(`${HANDED_BACK_MESSAGE} (${task.lifecycle})`);
    }
    if (!['QUEUED', 'WORKING', 'REBASING'].includes(task.lifecycle)) {
      throw new Error(`this request's agent is not running (${task.lifecycle})`);
    }
    // Only a turn actually streaming in a live process can be injected into or
    // interrupted: a task that is merely marked running (building its
    // container, between nudges), queued or blocked has neither a reader nor
    // anything to cut short, so the message queues and the turn machinery
    // delivers it as soon as it can.
    const session = this.liveSessions.get(taskId);
    const inFlight = !!session?.alive && session.turnInFlight;
    const interrupting = interrupt && inFlight;
    // An interrupting message records the interrupted turn as its turn_id:
    // that turn ends without a questions/submission message of its own, and
    // the timeline shows a finished turn's activity with the message that
    // references it (RequestDetail's grouping); without this the interrupted
    // work's steps would drop out of the conversation at the next turn. An
    // injected message leaves turn_id null even though it also belongs to the
    // running turn: that turn keeps running and ends with a message of its own,
    // which is what claims its activity.
    const messageId = this.addMessage(taskId, {
      author: 'human', kind: 'answer', body,
      turnId: interrupting ? this.runningTurnId(taskId) : null,
    });
    this.updateTask(taskId, { is_waiting_on_user: 0, updated_at: now(), unread: 0 }); // turn-take: human -> ai
    this.resumeIfPaused(task);
    // An injected message never passes through runTurn, which is where a turn
    // prompt's attachments are copied into the clone, so the copy is made here;
    // without it the agent is handed `attachment://` URLs it cannot open. The
    // message id keys the files apart from the running turn's own. The raw
    // body is what a re-queue sends as a turn, and runTurn copies that one.
    const injected =
      !interrupt &&
      inFlight &&
      session!.injectMessage(
        buildInjectedMessage(
          mountEmbeddedAttachments(body, this.cloneRepoDir(task), messageId, this.config.attachmentsDir),
        ),
        body,
      );
    if (!injected) {
      this.enqueueTurn(
        taskId,
        'human_message',
        this.turnPrompt('human_message', task, { body, interrupted: interrupting }),
      );
    }
    if (interrupting) session!.interruptTurn(TERMINAL_SIGNAL_GRACE_MS);
    this.emitTask(taskId);
    this.tick();
  }

  // Pause the agent: freeze the container mid-turn (podman pause suspends the
  // running claude exactly where it is) and mark the task so the scheduler
  // won't start new turns. Resume unfreezes and re-schedules.
  async pauseTask(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    this.updateTask(taskId, { paused: 1 });
    if (task.container && (await isRunning(task.container))) {
      await pause(task.container).catch(() => {});
    }
    this.emitTask(taskId);
  }

  async resumeTask(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    this.updateTask(taskId, { paused: 0 });
    if (task.container && (await isPaused(task.container))) {
      await unpause(task.container).catch(() => {});
    }
    this.emitTask(taskId);
    this.tick(); // pick up any turn queued while paused
  }

  // Abandon: give up on a request without destroying anything. Unlike Adopt/Merge
  // (which integrate the work and then tear the task down) and unlike Delete
  // (which erases it), this is *reversible* — the workspace clone and every DB
  // row stay, and the review stays readable off the still-live clone (reviewRefs
  // keys on adopted_sha, not on the lifecycle). The scheduler skips ABANDONED
  // tasks (nextQueuedTurn), so a turn queued at abandon time simply waits for
  // unabandonTask instead of running.
  //
  // The container is **stopped**, not `podman pause`d: a paused container keeps
  // its whole memory footprint resident (~290 MB) to keep the warm claude
  // process reusable for a next turn, and a request the human has put down has
  // no next turn until they pick it back up. So this is the idle-stop's freeze
  // (stopIdleContainer) taken deliberately and immediately — thaw, stop, drop
  // the session handle — and nothing on disk is touched: the clone, the branch
  // and the on-disk Claude session all live on the /workspace bind mount, so
  // Unabandon costs exactly one `--resume` rebuild, the same one every app
  // restart already absorbs.
  async abandonTask(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    if (task.lifecycle === 'ABANDONED') return this.getTask(taskId);
    if (task.lifecycle === 'DRAFT') throw new Error('discard a draft instead of abandoning it');
    if (['ADOPTED', 'MERGED'].includes(task.lifecycle))
      throw new Error('this request is already integrated');
    this.updateTask(taskId, {
      lifecycle: 'ABANDONED',
      abandoned_from: task.lifecycle,
      is_waiting_on_user: 0, // nothing is owed by either side any more
      updated_at: now(),
    });
    if (task.container) {
      // Nothing left to reclaim on a timer once it's stopped.
      this.clearContainerIdleStop(taskId);
      // The long-lived claude process dies with its container; drop our handle
      // so a turn after Unabandon spawns a fresh one (--resume) rather than
      // writing into dead stdin.
      this.killSession(taskId);
      if (await isRunning(task.container).catch(() => false)) {
        // `podman stop` signals PID 1, which a frozen cgroup can't receive, so
        // thaw first — a paused container reports Running=true, which is the
        // usual case here (a task waiting on the human is paused between turns).
        await unpause(task.container).catch(() => {});
        await stop(task.container).catch(() => {});
      }
    }
    this.emitTask(taskId);
    return this.getTask(taskId);
  }

  // Unabandon: put the request back where Abandon found it. `abandoned_from` is
  // null for a task abandoned before it was recorded (or hand-edited), so fall
  // back to what its state implies.
  //
  // Nothing is thawed here: Abandon *stopped* the container, and starting one
  // back up on the off-chance costs a container boot for a request the human may
  // only be glancing at. The next turn starts it through ensureContainer's
  // start-a-stopped-container path, exactly like a container the idle-stop
  // reclaimed — and the review, which is what Unabandon usually leads to, reads
  // off the clone on the bind mount and needs no container at all.
  async unabandonTask(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    if (task.lifecycle !== 'ABANDONED') return this.getTask(taskId);
    const back = task.abandoned_from || (task.head_commit ? 'AWAITING_REVIEW' : 'QUEUED');
    this.updateTask(taskId, { lifecycle: back, abandoned_from: null, updated_at: now() });
    // A request abandoned by an older build was left *paused* rather than
    // stopped, so its container is still holding memory: give it the ordinary
    // idle countdown back. A stopped one just fails the timer's isRunning check.
    if (task.container) this.scheduleContainerIdleStop(taskId);
    this.emitTask(taskId);
    this.tick(); // pick up any turn that was queued when it was abandoned
    return this.getTask(taskId);
  }

  // Re-run a FAILED task by replaying its last turn (same reason + prompt). The
  // container/session persist, so the resumed turn continues where it left off.
  async retryTask(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    // The last turn that was actually *work* — a side question the human asked
    // in the meantime (which never fails the task, see failTurn) is not what
    // "Retry" means, and replaying it would leave the real failure unretried.
    const last = this.db.get(
      q.selectFrom('turn').selectAll()
        .where('task_id', '=', taskId).where('reason', '!=', 'side_question')
        .orderBy('enqueued_at', 'desc').limit(1),
    );
    if (!last) throw new Error('no turn to retry');
    // A retry is an explicit "run this now", so clear any leftover system-pause
    // and thaw the container first — otherwise the replayed turn is stranded
    // 'queued' (nextQueuedTurn skips system_paused tasks) and the task stays
    // stuck reading FAILED even though the human asked for it to run. This
    // rescues a task that already carries a stale system_paused from an app
    // shutdown that froze its still-running FAILED container (the finally block
    // now freezes FAILED containers to stop that happening in the first place).
    if (task.system_paused) {
      if (task.container && (await isPaused(task.container))) {
        await unpause(task.container).catch(() => {});
      }
      this.updateTask(taskId, { system_paused: 0 });
    }
    this.updateTask(taskId, { is_waiting_on_user: 0, error: null, updated_at: now(), unread: 0 }); // turn-take: human -> ai
    // Don't pile on a duplicate: if a prior retry already left a turn 'queued'
    // (e.g. it was blocked by the stale system_paused just cleared above), reuse
    // it — `last` is that queued turn — instead of enqueueing another copy.
    if (last.status !== 'queued') this.enqueueTurn(taskId, last.reason, last.prompt);
    this.emitTask(taskId);
    this.tick();
  }

  // ---- conversation ---------------------------------------------------------

  // Append one time-stamped message to the task's linear conversation. Agent
  // messages pass turnId so the UI can attach that turn's activity to the reply.
  addMessage(
    taskId: string,
    { author, kind, body, payload, turnId, ts }:
      { author: Author; kind: MessageKind; body?: string; payload?: unknown; turnId?: string | null; ts?: number },
  ) {
    const id = randomUUID().slice(0, 8);
    this.db.run(
      q.insertInto('message').values({
        id, task_id: taskId, author, kind, body: body || '',
        payload: payload ? JSON.stringify(payload) : null,
        turn_id: turnId || null, created_at: ts ?? now(),
      }),
    );
    const message = this.db.get(q.selectFrom('message').selectAll().where('id', '=', id));
    this.emit('message:added', { taskId, message });
    return id;
  }

  // Patch the turn's questions/submission message with this turn's final own
  // tokens_used/cost_usd (see the sawTerminal branch in runTurn for why this
  // can't just be set when the message is created).
  finalizeTurnCost(taskId: string, turnId: string) {
    const t = this.db.get(
      q.selectFrom('turn')
        .select([
          'tokens_used', 'cache_read_tokens', 'input_tokens', 'output_tokens',
          'cache_creation_tokens', 'cost_usd', 'started_at', 'ended_at',
        ])
        .where('id', '=', turnId),
    );
    // 'answer' is the human message that ended this turn (sendMessage with
    // interrupt): the only message an interrupted turn has, so the timeline's
    // activity card reads the duration/cost off it. The ORDER BY keeps a real
    // terminal message ahead of it in the race where the agent submitted just
    // as the human interrupted.
    const msg = this.db.get(
      q.selectFrom('message').select(['id', 'payload'])
        .where('turn_id', '=', turnId)
        .where('kind', 'in', ['questions', 'submission', 'answer'])
        .orderBy(sql`CASE WHEN kind = 'answer' THEN 1 ELSE 0 END`)
        .orderBy('created_at')
        .limit(1),
    );
    if (!t || !msg) return;
    // How long the agent actually worked this turn (started_at → ended_at, both
    // host-stamped) — surfaced in the UI's "Agent has worked" row.
    const duration_ms = t.started_at && t.ended_at ? Math.max(0, t.ended_at - t.started_at) : 0;
    const payload = {
      ...(msg.payload ? JSON.parse(msg.payload) : {}),
      tokens_used: t.tokens_used || 0,
      cache_read_tokens: t.cache_read_tokens || 0,
      input_tokens: t.input_tokens || 0,
      output_tokens: t.output_tokens || 0,
      cache_creation_tokens: t.cache_creation_tokens || 0,
      cost_usd: t.cost_usd || 0,
      duration_ms,
    };
    this.db.run(q.updateTable('message').set({ payload: JSON.stringify(payload) }).where('id', '=', msg.id));
    const message = this.db.get(q.selectFrom('message').selectAll().where('id', '=', msg.id));
    this.emit('message:updated', { taskId, message });
  }

  // The turn currently executing for this task (agent replies born from a
  // signal are attributed to it). If the signal lands just after the turn row
  // left 'running' (watcher poll race), the newest turn is the right owner.
  runningTurnId(taskId: string) {
    const t =
      this.db.get(
        q.selectFrom('turn').select('id')
          .where('task_id', '=', taskId).where('status', '=', 'running')
          .orderBy('started_at', 'desc').limit(1),
      ) ||
      this.db.get(
        q.selectFrom('turn').select('id')
          .where('task_id', '=', taskId)
          .orderBy('enqueued_at', 'desc').limit(1),
      );
    return t ? t.id : null;
  }

  // The request as the human filed it, whatever lifecycle the task is in now:
  // `request_text` while it is a DRAFT, and the conversation's opening message
  // after that (startDraft/createTask write it there and clear nothing). One row,
  // no payloads — unlike getConversation, which assembles the whole timeline, and
  // unlike getTask, whose whole row plus running-turn subqueries this deliberately
  // does not pay for (FILED_REQUEST_TEXT_SQL is the same expression
  // listRequestRows selects for a whole page of requests in one statement).
  filedRequestText(taskId: string) {
    const row = this.db.get(
      q.selectFrom('task').select(filedRequestText.as('text')).where('id', '=', taskId),
    );
    return row?.text || '';
  }

  /**
   * The rows behind the Greenhouse API's `list_requests` (src/api-server.ts),
   * newest-filed first: only the columns that projection reads, the filed text
   * resolved in the same statement, and `since`/`limit` applied by SQLite rather
   * than by filtering a full `SELECT *` of every task in the install afterwards.
   *
   * `since` is an `updated_at` watermark in epoch ms and is **inclusive**: a
   * client polls with the newest `updatedAt` it has seen, and so always gets that
   * one boundary request back again. Exclusive would be one row leaner per poll
   * and would silently lose a request updated in the same millisecond as the
   * watermark; re-sending a row a client can match by id is the cheaper mistake.
   */
  listRequestRows({ projectId = null, since = null, limit = null }: any = {}) {
    let query = q
      .selectFrom('task')
      .select([
        'id', 'project_id', 'title', 'lifecycle', 'base_branch', 'mergeability',
        'adopted_branch', 'adopted_sha', 'created_at', 'updated_at',
      ])
      .select(filedRequestText.as('text'))
      .orderBy('created_at', 'desc');
    if (projectId) query = query.where('project_id', '=', String(projectId));
    if (Number.isFinite(since)) query = query.where('updated_at', '>=', Number(since));
    if (Number.isFinite(limit)) query = query.limit(Math.max(0, Math.trunc(limit)));
    return this.db.all(query);
  }

  // The task's conversation, oldest first. Tasks created before the message
  // table existed get their request synthesized from the task row so the
  // conversation always opens with the first human message.
  getConversation(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    let messages = this.db
      .all(
        q.selectFrom('message').selectAll().where('task_id', '=', taskId)
          .orderBy('created_at').orderBy(sql`rowid`),
      );
    if (!messages.length) {
      messages = [
        {
          id: `${taskId}-request`, task_id: taskId, author: 'human', kind: 'request',
          body: task.request_text, payload: null, turn_id: null, created_at: task.created_at,
        },
      ];
    }
    // General (non-comment-anchored) task suggestions ride alongside the
    // conversation so the renderer can attach each to the submission (turn_id) it
    // was made under; comment-anchored
    // ones render inline in their thread instead (see getReview) but are still
    // included here so nothing needs a second fetch to resolve one either way.
    // A widget or a live demo needs neither: each is a reference in a message's
    // own body (design/widget-attachment-spike.md, design/live-preview.md), so it
    // arrives with the message it was written in.
    return {
      messages,
      suggestions: this.listTaskSuggestions(taskId),
    };
  }

  // ---- review view (review-view.md) ----------------------------------------

  cloneRepoDir(task: TaskRow) {
    return path.join(task.workspace_dir, 'repo');
  }

  // The on-disk tree the review view + LSP read for a task. While the task is
  // in flight this is the live clone (checked out at head_commit, so the ALL
  // view's RIGHT-side diff line numbers map straight onto it; a commit view's
  // reach it through headLineMap). Once the task is adopted/merged,
  // destroyTask wipes workspace_dir in the background (deferDestroyTask) rather
  // than before the human sees the result — so this checks lifecycle rather
  // than clone existence, otherwise a review peek that lands mid-teardown could
  // read a clone that's concurrently being rm -rf'd out from under it. Once
  // it's gone this materializes a read-only checkout of the reviewed revision
  // (adopted_sha) from the host repo on demand and reuses it, which is what
  // makes LSP work on finished requests.
  taskRepoDir(task: TaskRow) {
    if (['ADOPTED', 'MERGED'].includes(task.lifecycle)) return this.materializeTaskRevision(task);
    const clone = this.cloneRepoDir(task);
    if (fs.existsSync(clone)) return clone;
    return this.materializeTaskRevision(task);
  }

  // Lazily reconstruct a finished task's reviewed tree at adopted_sha under
  // lspTreesRoot, checked out from the host repo (which holds the objects after
  // Adopt/Merge). Idempotent: a `revision` marker records which sha is already
  // materialized so re-opening a review reuses the checkout instead of
  // re-extracting. The tree is content-only (no `.git`) — enough for a language
  // server to index and for readTaskFile — and is removed when the task is
  // deleted (removeTaskRevision, from destroyTask).
  materializeTaskRevision(task: TaskRow) {
    if (!task.adopted_sha)
      throw new Error('task has no reviewed revision to materialize');
    const base = path.join(this.config.lspTreesRoot, task.id);
    const repoDir = path.join(base, 'repo');
    const marker = path.join(base, 'revision');
    try {
      if (fs.readFileSync(marker, 'utf8').trim() === task.adopted_sha) return repoDir;
    } catch { /* not materialized yet (or a stale/partial one) → (re)build below */ }
    fs.rmSync(base, { recursive: true, force: true });
    fs.mkdirSync(repoDir, { recursive: true });
    materializeRevision(this.hostRepoDir(task), task.adopted_sha, repoDir);
    fs.writeFileSync(marker, task.adopted_sha + '\n');
    return repoDir;
  }

  // Drop any materialized done-task LSP tree (see materializeTaskRevision).
  // Called from destroyTask; a no-op while the task's live clone was in use.
  removeTaskRevision(task: TaskRow) {
    fs.rmSync(path.join(this.config.lspTreesRoot, task.id), { recursive: true, force: true });
  }
  hostRepoDir(task: TaskRow) {
    // host_gitdir may be the worktree, its .git dir, or a bare repo — resolve
    // to a dir git can run in either way.
    return resolveHostRepoDir(task.host_gitdir);
  }

  // The LSP "source" (lsp.ts) for a task's reviewed tree. Container/cache names
  // are derived from the task id rather than stored, so renaming the scheme
  // (`adoption-lsp-<id>` → `greenhouse-lsp-<id>`) leaves any container created
  // under the old name unmatched: nothing reuses it and no teardown derives its
  // name to remove it. Cheap by design — an LSP container is a rebuildable
  // cache, not state — but it is the one place the rename orphans something, and
  // what collects those now is reapUnclaimedState, which matches the old prefix
  // by name precisely because nothing here produces it any more.
  // hostDir is resolved lazily (may materialize a finished task's tree),
  // so use taskLspNames — not this — where only the names are needed (teardown).
  // Takes the id alone rather than a whole row, because the boot sweep
  // (finishInterruptedTeardowns) asks for these names about a row it selected
  // only three columns of.
  taskLspNames(task: Pick<TaskRow, 'id'>) {
    return {
      key: `task:${task.id}`,
      containerName: `greenhouse-lsp-${task.id}`,
      cacheVol: `greenhouse-lsp-cache-${task.id}`,
    };
  }
  taskLspSource(task: TaskRow) {
    const repoDir = this.hostRepoDir(task);
    return {
      ...this.taskLspNames(task),
      labels: labelArgs({ kind: 'lsp', taskId: task.id, projectId: task.project_id }),
      hostDir: this.taskRepoDir(task),
      ...this.projectLspConfig(task.project_id, repoDir, task.base_branch),
    };
  }

  // The two project-supplied halves of a source's LSP config (lsp.ts's `image` /
  // `servers`), read from the same ref and the same committed `.greenhouse/` dir
  // as everything else about the sandbox: the servers a project can use are the
  // ones its own image installs, and the language→command mapping for them can
  // ride along in `lsp.json` when our defaults don't cover the language.
  //
  // `image` is a thunk, not a value: resolving it means a `git show` plus a
  // possible `podman build`, and lsp.ts only wants that when it actually has to
  // launch a container (and bounds how long it will wait for it). One thunk per
  // (repoDir, ref), so a build that outlived the lookup that started it is
  // shared with — not restarted by — the next one.
  // `servers`, by contrast, is read eagerly — but memoized for a few seconds,
  // because this runs per *query*, and the peek's hover-resolvability prefetch
  // asks a query per identifier in a file: reading `.greenhouse/lsp.json` off the
  // base tip costs three `git` spawns, and paying that hundreds of times while a
  // file warms up would be pure waste. Short TTL rather than forever, so a commit
  // to base is picked up without an app restart.
  // Keyed on the projectId too, not just (repoDir, ref): the project's
  // developer-local overlay (projectConfigOverlayDir) can replace `lsp.json`
  // outright, so two projects on the same repo at the same ref legitimately
  // resolve to different registries.
  projectLspConfig(projectId: string, repoDir: string, ref: string) {
    const key = `${projectId} ${repoDir} ${ref}`;
    let cached = this._lspProjectServers.get(key);
    if (!cached || now() - cached.at >= PROJECT_LSP_TTL_MS) {
      const servers = readProjectLspServers(repoDir, ref, this.projectConfigOverlayDir(projectId));
      cached = { at: now(), servers };
      this._lspProjectServers.set(key, cached);
    }
    return { image: this.projectImageFor(projectId, repoDir, ref), servers: cached.servers };
  }

  // The project's derived image at `ref` (base image + its committed
  // `.greenhouse/Containerfile`), as a thunk: resolving it means a `git show`
  // plus a possible `podman build`, so callers ask only when they actually have
  // to launch a container. One thunk per (repoDir, ref), so a build that
  // outlived the lookup that started it is shared with — not restarted by — the
  // next one, including across the two features that share it (the review peek
  // and the Codebase tab's statistics).
  //
  // The thunk takes an optional `{ onLog }`, handed every line of the build's log
  // so a caller waiting on it can show the build (the peek sheet does). It is a
  // broadcast, because the build is shared: each waiter gets the lines from here
  // on, preceded by the tail of what the build has printed already, so a peek
  // that joins a build in flight still opens on a full box of output.
  projectImageFor(projectId: string, repoDir: string, ref: string) {
    // The review's agent-agnostic base (the default vendor's image); the derived
    // image is built FROM it, and it is folded into the key and the tag below so
    // a change of default vendor re-resolves rather than reusing a derived image
    // built on the other agent's base.
    const base = this.reviewImage().image;
    // U+001F (unit separator), not a literal NUL: it has the same "can't appear
    // in a path or a git ref" property, but one raw NUL byte anywhere in a file
    // makes grep call the whole thing binary and print no matches at all — on
    // this, the largest source file in the repo. (`rg`, and `grep -a`, are
    // unaffected either way.)
    const key = `${projectId}\u001f${repoDir}\u001f${ref}\u001f${base}`;
    let thunk: (opts?: any) => Promise<any> = this._lspImageThunks.get(key);
    if (!thunk) {
      let inflight: Promise<string> | null = null;
      let log: string[] = [];
      const listeners = new Set<(line: string) => void>();
      const emit = (line: string) => {
        log.push(line);
        if (log.length > PROJECT_IMAGE_LOG_LINES) log.splice(0, log.length - PROJECT_IMAGE_LOG_LINES);
        for (const fn of listeners) {
          try { fn(line); } catch { /* a log line never breaks a build */ }
        }
      };
      thunk = ({ onLog = null }: any = {}) => {
        // A resolution in flight is shared; a settled one is re-run, so an edited
        // `.greenhouse/Containerfile` (or a base-image rebuild) is picked up on
        // the next container launch rather than being cached for the session.
        const fresh = !inflight;
        if (onLog) {
          if (fresh) log = [];
          else for (const line of log) onLog(line);
          listeners.add(onLog);
        } else if (fresh) log = [];
        if (fresh) {
          inflight = (async () => {
            const body = readProjectContainerfile(repoDir, ref, this.projectConfigOverlayDir(projectId));
            if (!body) return base;
            validateProjectContainerfile(body);
            return ensureProjectImage(
              base,
              body,
              readProjectDepManifests(repoDir, ref),
              // Names the image; same triple → same tag. The projectId is in there
              // because the overlay is per project: two projects on one repo can build
              // different images from the same ref, and a shared name would leave one
              // of them untagged (so `podman image prune`-collectable).
              `${base} ${projectId} ${repoDir} ${ref}`,
              { onLog: emit },
            );
          })();
          const done = () => { inflight = null; };
          inflight.then(done, done);
        }
        const off = () => { if (onLog) listeners.delete(onLog); };
        return inflight!.then((image: string) => { off(); return image; }, (e) => { off(); throw e; });
      };
      this._lspImageThunks.set(key, thunk);
    }
    return thunk;
  }

  // The LSP source for the Codebase tab: the project's working tree (default,
  // `revision` null) or a materialized checkout of the selected revision. Keyed
  // per (project, revision) — switching revision spins up a distinct container,
  // and closeProjectCodebase drops the previous one. Names are sanitized to the
  // podman-legal charset.
  codebaseLspSource(project: ProjectRow, revision: string) {
    const rev = this.resolveCodebaseRev(project, revision);
    const revKey = rev || WORKTREE_REV;
    const safe = `${project.id}-${revKey}`.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 200);
    const repoDir = resolveHostRepoDir(project.host_gitdir);
    const hostDir = rev ? this.materializeCodebaseRevision(project, rev) : repoDir;
    return {
      key: `cb:${project.id}:${revKey}`,
      hostDir,
      containerName: `greenhouse-lsp-cb-${safe}`,
      cacheVol: `greenhouse-lsp-cache-cb-${safe}`,
      labels: labelArgs({ kind: 'lsp', projectId: project.id, detail: rev || 'working tree' }),
      // The Codebase tab indexes the human's own repo, so its `.greenhouse/`
      // config is read from whatever it has checked out (HEAD) rather than from a
      // task's base branch — there is no task, and no agent to gate against.
      ...this.projectLspConfig(project.id, repoDir, 'HEAD'),
    };
  }

  // Materialize a project's revision to a read-only checkout for the Codebase
  // LSP to index — the codebase analog of materializeTaskRevision, keyed per
  // project (one live checkout at a time) with a `revision` sha marker so
  // re-querying the same revision reuses it. Content-only (no `.git`).
  materializeCodebaseRevision(project: ProjectRow, rev: string) {
    const dir = resolveHostRepoDir(project.host_gitdir);
    const sha = resolveCommitish(dir, rev);
    if (!sha) throw new Error(`no such revision: ${rev}`);
    const base = path.join(this.config.lspTreesRoot, `cb-${project.id}`);
    const repoDir = path.join(base, 'repo');
    const marker = path.join(base, 'revision');
    try {
      if (fs.readFileSync(marker, 'utf8').trim() === sha) return repoDir;
    } catch { /* not materialized yet (or a stale one) → (re)build below */ }
    fs.rmSync(base, { recursive: true, force: true });
    fs.mkdirSync(repoDir, { recursive: true });
    materializeRevision(dir, sha, repoDir);
    fs.writeFileSync(marker, sha + '\n');
    return repoDir;
  }

  // Review-view LSP lookup (design/lsp-review-spike.md): resolve a clicked
  // identifier to its definition / references / hover-type. `params` is
  // { file, line, character (0-based), kind }; `file` is repo-relative and
  // `line`/`character` index the clone at head_commit (RIGHT-side diff lines).
  async lspQuery(source: ReviewSource, params: LspQueryParams) {
    return this.lsp.query(this.resolveReviewSource(source).lsp(), params);
  }

  // Codebase-tab LSP lookup — the same peek, driven by the tab's selected
  // revision (working tree by default). `line`/`character` index the file as it
  // is in that revision, which is the tree the server indexes, so they line up.
  async lspQueryCodebase(projectId: string, revision: string, params: LspQueryParams) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    const source = this.codebaseLspSource(project, revision);
    // Keep one server per project: drop any other-revision codebase session
    // before (re)using this one, so switching revision doesn't leak containers.
    await this.lsp.closeProjectCodebase(projectId, source.key).catch(() => {});
    return this.lsp.query(source, params);
  }

  // Read a file (or a line window of it) from a review source's reviewed tree —
  // the tree the LSP indexed, whether that's a task's live clone, its materialized
  // adopted_sha checkout, or a PR's materialized head — for the review peek pane.
  // Distinct from readCodebaseFile, which reads the project's *host* working tree.
  readSourceFile(source: ReviewSource, filePath: string, fromLine: number, count: number) {
    const dir = this.resolveReviewSource(source).treeDir();
    const abs = path.resolve(dir, String(filePath || ''));
    // Reachable from the renderer with an arbitrary string — confine to the tree.
    if (abs !== dir && !abs.startsWith(dir + path.sep)) throw new Error('path escapes tree');
    const stat = fs.statSync(abs);
    if (!stat.isFile()) throw new Error('not a file');
    const all = fs.readFileSync(abs, 'utf8').split('\n');
    if (fromLine == null) return { path: filePath, content: all.join('\n'), totalLines: all.length };
    // 1-based inclusive window around a location, for a peek snippet.
    const start = Math.max(1, fromLine);
    const end = Math.min(all.length, start + (count || 1) - 1);
    return { path: filePath, fromLine: start, lines: all.slice(start - 1, end), totalLines: all.length };
  }

  // The absolute host path of a file in the tree a code surface is showing, for
  // the app to hand to the human's editor (app/src/main/editor.ts). The path is
  // resolved here rather than in the renderer for the same reason
  // projectConfigEditDir is: this side is the one that knows where each tree
  // lives, and confines a renderer-supplied name to it.
  sourceFilePath(source: CodeSource, filePath: string) {
    const dir = this.sourceTreeDir(source);
    const abs = path.resolve(dir, String(filePath || ''));
    // Reachable from the renderer with an arbitrary string — confine to the tree.
    if (abs !== dir && !abs.startsWith(dir + path.sep)) throw new Error('path escapes tree');
    const stat = fs.statSync(abs);
    if (!stat.isFile()) throw new Error('not a file');
    return abs;
  }

  // Where each kind of code surface's tree is on disk (SOURCE_TREE_DIRS).
  sourceTreeDir(source: CodeSource) {
    const s = source || ({} as CodeSource);
    const dir = SOURCE_TREE_DIRS[s.kind as keyof typeof SOURCE_TREE_DIRS];
    if (!dir) throw new Error(`unknown source: ${s.kind || JSON.stringify(source)}`);
    return dir(this, s as never);
  }

  // An image file in a review source's reviewed tree, as a `data:` URI —
  // readSourceFile's image sibling, the way readCodebaseImage is
  // readCodebaseFile's. Needed because a file sheet opened from a diff's file
  // header reads that tree, and readSourceFile utf8-decodes: a PNG came back as
  // mojibake flagged binary.
  readSourceImage(source: ReviewSource, filePath: string) {
    const dir = this.resolveReviewSource(source).treeDir();
    const rel = String(filePath || '');
    const mime = CODEBASE_IMAGE_MIME[path.extname(rel).toLowerCase() as keyof typeof CODEBASE_IMAGE_MIME];
    if (!mime) throw new Error('not an image');
    // Same confinement as readSourceFile: an arbitrary renderer string.
    const abs = path.resolve(dir, rel);
    if (abs !== dir && !abs.startsWith(dir + path.sep)) throw new Error('path escapes tree');
    const stat = fs.statSync(abs);
    if (!stat.isFile()) throw new Error('not a file');
    if (stat.size > MAX_CODEBASE_IMAGE_SIZE) throw new Error('file too large');
    return { path: rel, dataUrl: `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}` };
  }

  // Extra read-only context dirs → unique /context/<name> mount points.
  contextMounts(task: TaskRow) {
    let dirs = [];
    try {
      dirs = JSON.parse(task.context_dirs || '[]');
    } catch {
      dirs = [];
    }
    const used = new Set();
    return dirs.map((host: string) => {
      let name = path.basename(host).replace(/[^A-Za-z0-9._-]/g, '_') || 'ctx';
      let dest = `/context/${name}`;
      let i = 2;
      while (used.has(dest)) dest = `/context/${name}-${i++}`;
      used.add(dest);
      return { host, dest, name: dest.slice('/context/'.length) };
    });
  }

  // ---- review sources -------------------------------------------------------
  //
  // Everything the review view *reads* — the diff, the commit list, the expand
  // arrows, a file sheet, a string search, an LSP peek — is a function of a
  // `{repo, base, head}` triple and a tree on disk. Nothing about it is
  // task-shaped; a task is just one way to fill those in. So the read commands
  // take a **source** and resolve it once, here:
  //
  //   { kind: 'task', taskId }              a request's own work
  //   { kind: 'pr', projectId, number }     a GitHub pull request (read-only)
  //
  // What resolving hands back is deliberately **not** a tagged struct: it is an
  // object carrying the five things a read needs (`refs`, `treeDir`, `lsp`,
  // `review`, and its viewed-mark storage), already bound to that source. Every
  // consumer then just calls them, and adding a third kind of review — a stash, a
  // local branch comparison, a tag range — is one more entry in the table below
  // rather than another arm in five `if (src.kind === …)` chains scattered across
  // this file. (That stacking is exactly what the first cut of this did.)
  //
  // The *mutating* commands (addComment, submitReview, adoptTask, …) deliberately
  // do NOT accept a source: they stay taskId-keyed, which puts "a PR review is
  // read-only" in the shape of the API rather than in a runtime check.
  resolveReviewSource(source: ReviewSource) {
    const s = source || ({} as CodeSource);
    const make = REVIEW_SOURCE_KINDS[s.kind as keyof typeof REVIEW_SOURCE_KINDS];
    if (!make) throw new Error(`unknown review source: ${s.kind || JSON.stringify(source)}`);
    return make(this, s as never);
  }

  // The code half of a review — a pure function of the triple, shared by every
  // source. Neither failure is fatal: a review that can't compute its diff still
  // renders, saying so.
  reviewCode(refs: ReviewRefs) {
    let diff: { files: DiffFile[] } = { files: [] };
    let diffError: string | null = null;
    try {
      if (!refs.base || !refs.head) throw new Error('this review has no revisions to compare yet');
      diff = structuredDiff(refs.repo, refs.base, refs.head);
    } catch (e) {
      diffError = String(errorMessage(e) || e);
    }
    let commits: CommitSummary[] = [];
    try {
      if (refs.base && refs.head) commits = commitList(refs.repo, refs.base, refs.head);
    } catch {
      /* leave empty */
    }
    return { diff, diffError, commits };
  }

  // Where to read a task's review diff from: the live clone normally, or the host
  // repo (using the recorded refs) once adopted — the clone is gone by then.
  taskReviewRefs(task: TaskRow) {
    if (task.adopted_sha) {
      return {
        repo: this.hostRepoDir(task),
        base: task.adopted_base_sha,
        head: task.adopted_sha,
        adopted: true,
      };
    }
    const repo = this.cloneRepoDir(task);
    // Base the diff on the host repo's live branch tip, not the clone's
    // possibly-stale mirror of it (resolveRef) — otherwise a base that moved
    // on the host after the clone last fetched it makes the review show
    // already-landed commits as the task's own. Falls back to the clone-side
    // ref for a base that only exists inside the clone. See resolveBaseTip.
    const base =
      resolveBaseTip(this.hostRepoDir(task), repo, task.base_branch) ||
      resolveRef(repo, task.base_branch);
    return {
      repo,
      base,
      head: `task/${task.id}`,
      adopted: false,
    };
  }

  // Full payload for the review screen: the code half (reviewCode) plus whatever
  // annotations the source has. Dispatches per source kind rather than branching
  // inside one body, because the annotation halves have nothing in common: a task
  // has threads/checks/mergeability, a PR has none of them by construction.
  getReview(source: ReviewSource) {
    return this.resolveReviewSource(source).review();
  }

  // ---- GitHub pull requests -----------------------------------------------
  //
  // Read-only throughout, and that's the absence of code rather than a policy:
  // the only outward calls are `gh pr list` (github.ts) and a `git fetch`.
  // Everything else is the review surface we already have, pointed at a different
  // `{repo, base, head}` triple.

  // Is this project's PR page available at all? A GitHub `origin` *and* the
  // per-project toggle — the tab isn't rendered unless both hold.
  prsEnabledFor(project: ProjectView | null | undefined) {
    return !!(project?.github && project.github_prs_enabled);
  }

  prRow(projectId: string, number: number) {
    return this.db.get(q.selectFrom('github_pr').selectAll().where('id', '=', `${projectId}:${number}`));
  }

  // What we know about a PR *right now*: the live list if it's been fetched this
  // session, else the cached snapshot on its row — so a review opened from a
  // restored selection works before (and without) a network round trip.
  knownPr(projectId: string, number: number): PullRequest | null {
    const listed = this._prLists.get(projectId)?.prs?.find((p: PullRequest) => p.number === number);
    if (listed) return listed;
    const row = this.prRow(projectId, number);
    if (!row?.snapshot) return null;
    try {
      return JSON.parse(row.snapshot);
    } catch {
      return null;
    }
  }

  // Remember a listed PR: the snapshot the list paints from before the network
  // answers, and the row the reviewer's own viewed marks hang off.
  rememberPrs(projectId: string, prs: PullRequest[]) {
    const t = now();
    for (const pr of prs) {
      this.db.run(
        q.insertInto('github_pr')
          .values({
            id: `${projectId}:${pr.number}`, project_id: projectId,
            snapshot: JSON.stringify(pr), updated_at: t,
          })
          .onConflict((oc) => oc.column('id').doUpdateSet({
            snapshot: (eb) => eb.ref('excluded.snapshot'),
            updated_at: (eb) => eb.ref('excluded.updated_at'),
          })),
      );
    }
  }

  // A page of this project's pull requests. Answers from cache immediately unless
  // `refresh` is set, and always says `stale` when what it returned came from
  // cache, so the page can show it's refreshing rather than pretend it's live.
  // `limit` is how "Load more" works: `gh pr list` exposes no cursor, so a longer
  // page is re-requested rather than a next one fetched (§2b). No background
  // polling anywhere — read-only means there is nothing to notify about.
  async listProjectPrs({ projectId, limit = PR_PAGE_SIZE, refresh = false }: any = {}) {
    const project = this.getProject(projectId);
    if (!project) throw new Error('no such project');
    if (!project.github) {
      return { prs: [], limit, enabled: false, error: 'This project’s repo has no GitHub `origin` remote.' };
    }
    if (!project.github_prs_enabled) return { prs: [], limit, enabled: false };
    const cached = this._prLists.get(projectId);
    if (!refresh && cached && cached.limit >= limit) {
      return {
        prs: cached.prs,
        limit: cached.limit,
        enabled: true,
        error: cached.error ?? null,
        hasMore: !!cached.hasMore,
        stale: true,
      };
    }
    const { prs, hasMore, error } = await listPullRequests({ repo: project.github, limit });
    if (error) {
      // A `gh` that can't answer shouldn't blank a list we already have; say why
      // alongside whatever was cached. An auth failure gets `gh`'s own message,
      // which is the actionable one.
      const auth = /auth|login|credential|token/i.test(error) ? null : await ghAuthStatus(project.github.host);
      const detail = auth && !auth.ok ? auth.error : error;
      const out = {
        prs: cached?.prs ?? this.cachedPrSnapshots(projectId),
        limit,
        enabled: true,
        error: detail,
        hasMore: false,
      };
      this._prLists.set(projectId, { prs: out.prs, limit, error: detail, hasMore: false });
      return out;
    }
    this._prLists.set(projectId, { prs, limit, error: null, hasMore });
    this.rememberPrs(projectId, prs);
    this.emit('github:pr_list_updated', { projectId });
    return { prs, limit, enabled: true, error: null, hasMore };
  }

  // Every PR this install has seen in this project, newest-opened first — what the
  // page shows when `gh` can't be reached at all.
  cachedPrSnapshots(projectId: string) {
    return this.db
      .all(
        q.selectFrom('github_pr').select('snapshot')
          .where('project_id', '=', projectId).where('snapshot', 'is not', null),
      )
      .map((r) => {
        try {
          return JSON.parse(r.snapshot!);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  // Where a PR review reads its code from. `base...head` is merge-base relative,
  // so it doesn't matter whether `base` is the branch tip now or the tip when the
  // PR was opened — the fork point is the same either way, which is also why a
  // merged or closed PR still shows its historical diff. Using `baseRefOid` (what
  // GitHub is showing right now) keeps the diff identical to the PR page.
  prReviewRefs(project: ProjectRow, pr: PullRequest) {
    const repo = resolveHostRepoDir(project.host_gitdir);
    this.ensurePrObjects(project, repo, pr);
    return {
      repo,
      base: pr.baseRefOid || (pr.baseRefName ? `origin/${pr.baseRefName}` : null),
      head: pr.headRefOid || prHeadRef(pr.number),
      adopted: true, // read-only: no clone, no annotations, nothing to write back
    };
  }

  // Fetch the PR's objects into the human's repo unless they're already pinned
  // there. "Pinned" is deliberately about the *ref*, not just object presence:
  // `refs/greenhouse/pr/<n>` resolving to this head is what keeps the objects from
  // being garbage-collected, so a head that happens to be reachable some other way
  // is still fetched once to get its own ref. Two `rev-parse`s to re-check, so
  // re-opening a PR costs no network.
  ensurePrObjects(project: ProjectRow, repoDir: string, pr: PullRequest) {
    const have = (rev: string | null) => !rev || git(repoDir, ['cat-file', '-e', `${rev}^{commit}`]).code === 0;
    const pinned = git(repoDir, ['rev-parse', '--verify', '--quiet', prHeadRef(pr.number)]).out;
    const headPinned = pr.headRefOid ? pinned === pr.headRefOid : !!pinned;
    if (headPinned && have(pr.baseRefOid)) return;
    const { error } = fetchPrObjects(repoDir, { number: pr.number, baseRefName: pr.baseRefName });
    if (error) {
      // A merged PR whose branches are gone upstream can no longer be fetched, but
      // if we pinned it earlier everything the diff needs is already here.
      if (have(pr.headRefOid) && have(pr.baseRefOid)) return;
      throw new Error(`could not fetch pull request #${pr.number}: ${error}`);
    }
    const t = now();
    this.db.run(
      q.updateTable('github_pr').set({ updated_at: t })
        .where('id', '=', `${project.id}:${pr.number}`),
    );
  }

  // A PR review's payload: the same code half every review has, and none of the
  // annotations — a PR has no threads, no checks and no mergeability of ours, and
  // its `task` is null, which is what makes the view read-only (ReviewView already
  // renders exactly this shape for an integrated request).
  prReview(project: ProjectRow, pr: PullRequest) {
    const refs = this.prReviewRefs(project, pr);
    const { diff, diffError, commits } = this.reviewCode(refs);
    const row = this.prRow(project.id, pr.number);
    // Local marks belong to the head they were taken against; a force-push makes
    // them meaningless rather than merely stale.
    const marksCurrent = !row?.head_oid || !pr.headRefOid || row.head_oid === pr.headRefOid;
    const parse = (raw: string | null) => {
      try {
        const v = JSON.parse(raw || '{}');
        return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
      } catch {
        return {};
      }
    };
    return {
      task: null,
      pr,
      diff,
      diffError:
        diffError && !pr.baseRefOid
          ? `${diffError} (the base branch “${pr.baseRefName}” is no longer on the remote)`
          : diffError,
      threads: [],
      commits,
      mergeability: 'UNKNOWN',
      headCommit: pr.headRefOid,
      adopted: true,
      adoptedBranch: null,
      viewedFiles: marksCurrent ? parse(row?.viewed_files ?? null) : {},
      viewedHunks: marksCurrent ? parse(row?.viewed_hunks ?? null) : {},
      checks: [],
      checksConfigured: false,
      baseRemote: null,
    };
  }

  // The LSP source for a PR review — a sibling of codebaseLspSource, and the one
  // part of a PR review that needs a container at all (everything else is
  // ref-addressed git against the host repo).
  //
  // `headRefOid` is in the KEY, not just the materialized tree's marker: lsp.ts
  // keeps a container only while the image it started from is current, so putting
  // the head in the key means a force-pushed PR gets a new session and a new tree
  // rather than a server indexing a checkout that no longer matches the diff.
  prLspSource(project: ProjectRow, pr: PullRequest) {
    const repoDir = resolveHostRepoDir(project.host_gitdir);
    const safe = `${project.id}-${pr.number}`.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 200);
    return {
      key: `pr:${project.id}:${pr.number}:${pr.headRefOid || ''}`,
      hostDir: this.materializePrRevision(project, pr),
      containerName: `greenhouse-lsp-pr-${safe}`,
      cacheVol: `greenhouse-lsp-cache-pr-${safe}`,
      labels: labelArgs({ kind: 'lsp', projectId: project.id, detail: `#${pr.number}` }),
      // Read from the PR's BASE tip (or the project's local overlay), NEVER the PR
      // head. This is load-bearing, not incidental reuse: `.greenhouse/Containerfile`
      // is fed to `podman build` and may contain RUN, so reading it from the head
      // would run a PR author's shell on the reviewer's machine at image-build
      // time, before the reviewer had read a line of the diff — a remote code
      // execution triggered by browsing. A fork PR is a stranger's code by
      // construction. ("Read it from the head, it's the code we're reviewing" is
      // the intuitive and wrong thing a later change would do.) The pleasant
      // corollary: a PR that *edits* that file reviews as plain text in the diff,
      // and takes effect only once it's merged.
      ...this.projectLspConfig(project.id, repoDir, pr.baseRefOid || pr.baseRefName || 'HEAD'),
    };
  }

  // A read-only checkout of the PR head for the language server to index — the PR
  // analog of materializeCodebaseRevision, one live checkout per project with a
  // `revision` marker so re-opening the same PR reuses it and a force-push
  // rebuilds it. Content-only (no `.git`), under lspTreesRoot like the others.
  materializePrRevision(project: ProjectRow, pr: PullRequest) {
    const dir = resolveHostRepoDir(project.host_gitdir);
    this.ensurePrObjects(project, dir, pr);
    const sha = resolveCommitish(dir, pr.headRefOid || prHeadRef(pr.number));
    if (!sha) throw new Error(`pull request #${pr.number}'s head is not in the repo`);
    const base = path.join(this.config.lspTreesRoot, `pr-${project.id}`);
    const repoDir = path.join(base, 'repo');
    const marker = path.join(base, 'revision');
    try {
      if (fs.readFileSync(marker, 'utf8').trim() === sha) return repoDir;
    } catch { /* not materialized yet (or another PR's) → (re)build below */ }
    fs.rmSync(base, { recursive: true, force: true });
    fs.mkdirSync(repoDir, { recursive: true });
    materializeRevision(dir, sha, repoDir);
    fs.writeFileSync(marker, sha + '\n');
    return repoDir;
  }

  // Per-project "return me where I was" for the PR page, matching the request
  // list's own last_selected_task_id / list_scroll.
  saveLastSelectedPr(projectId: string, number: number) {
    this.db.run(
      q.updateTable('project')
        .set({ last_selected_pr: number == null ? null : Number(number), updated_at: now() })
        .where('id', '=', projectId),
    );
  }

  // Which page (Requests / GitHub PRs / Codebase) this project's tab strip was
  // last left on. The key is the renderer's (PROJECT_PAGES) and is stored
  // opaquely — one we no longer know falls back to Requests there, the same way
  // codebase_metric's does.
  saveLastSelectedPage(projectId: string, page: string) {
    this.db.run(q.updateTable('project').set({ last_selected_page: page || null }).where('id', '=', projectId));
  }

  savePrListScroll(projectId: string, scrollTop: number) {
    this.db.run(
      q.updateTable('project')
        .set({ pr_list_scroll: Math.max(0, Math.round(Number(scrollTop) || 0)), updated_at: now() })
        .where('id', '=', projectId),
    );
  }

  taskReview(task: TaskRow) {
    const taskId = task.id;
    const refs = this.taskReviewRefs(task);
    const { diff, diffError, commits } = this.reviewCode(refs);
    const suggestions = this.listTaskSuggestions(taskId);
    const threads = this.db
      .all(q.selectFrom('thread').selectAll().where('task_id', '=', taskId).orderBy('created_at'))
      .map((t) => ({
        ...t,
        comments: this.db
          .all(q.selectFrom('comment').selectAll().where('thread_id', '=', t.id).orderBy('created_at')),
        // An array, not just the newest one: the agent can suggest_task the
        // same comment_id more than once across review rounds (e.g. to refine
        // an earlier suggestion), and every one of them deserves its own
        // button/link — same "call it more than once, they all render" model
        // an attached live demo has.
        suggestions: suggestions.filter((s) => s.comment_id === t.id),
      }));
    return {
      // Only ever read by the app (bin/server.ts is the sole caller), so the same
      // row it gets everywhere else — a review that was left open is part of what
      // a launch waits for, and this row is the one carrying the whole last agent
      // reply (appTaskRow).
      task: this.appTaskRow(task),
      diff,
      diffError,
      threads,
      commits,
      mergeability: task.mergeability,
      headCommit: task.head_commit,
      adopted: refs.adopted,
      adoptedBranch: task.adopted_branch,
      viewedFiles: JSON.parse(task.viewed_files || '{}'),
      viewedHunks: JSON.parse(task.viewed_hunks || '{}'),
      checks: this.getChecks(taskId),
      checksConfigured: this.hasChecks(task),
      // null when the base is a local branch — the Checks tab uses this to say
      // whether Refresh will fetch a remote or just recheck on-disk refs.
      baseRemote: baseRemote(this.hostRepoDir(task), task.base_branch),
    };
  }

  // ---- CI checks (design/orchestrator.md §12) ------------------------------

  // Current checks for a task (latest run of each), for the review's Checks tab.
  getChecks(taskId: string) {
    return this.db.all(
      q.selectFrom('check_run')
        .select([
          'id', 'name', 'command', 'status', 'output',
          'exit_code as exitCode', 'head_commit as headCommit',
          'started_at as startedAt', 'finished_at as finishedAt',
        ])
        .where('task_id', '=', taskId)
        .orderBy('created_at'),
    );
  }

  // Does this task's repo define a `.greenhouse/checks.yaml`? True also when a
  // prior run left rows behind (e.g. an adopted task whose live clone is gone),
  // so the Checks tab keeps showing the last result rather than "not configured".
  hasChecks(task: TaskRow) {
    const clone = this.cloneRepoDir(task);
    if (fs.existsSync(clone) && hasChecksConfig(clone, this.projectConfigOverlayDir(task.project_id))) return true;
    return this.db.get(
      q.selectFrom('check_run').select((eb) => eb.lit(1).as('one'))
        .where('task_id', '=', task.id).limit(1),
    ) != null;
  }

  // Run the repo's `.greenhouse/checks.yaml` checks against the task's head, in
  // its own container (design/orchestrator.md §12). Mirrors recomputeMergeability
  // as a host-triggered, per-submit refresh — but the commands run *inside* the
  // container (execRepo territory), so we thaw a frozen review container first
  // and re-freeze it after. Checks run concurrently (independent `podman exec`
  // sessions against the same container) rather than one at a time, so overall
  // wall-clock is roughly the slowest check, not the sum of all of them.
  // Replaces the task's prior check rows wholesale; each check's exit code
  // decides pass/fail. Advisory only — never gates Adopt/Merge.
  // Fire-and-forget safe (returns the final rows; callers may ignore).
  async runTaskChecks(taskId: string, { trigger: _trigger = 'manual' }: { trigger?: string } = {}) {
    const task = this.getTask(taskId);
    if (!task) return { checks: [] };
    // Only meaningful while a live container + clone exist.
    if (!task.container || !LIVE_CONTAINER_LIFECYCLES.includes(task.lifecycle)) {
      return { checks: this.getChecks(taskId) };
    }
    this._checksBusy ||= new Set();
    if (this._checksBusy.has(taskId)) return { checks: this.getChecks(taskId) }; // a run is already in flight
    this._checksBusy.add(taskId);
    const container = task.container;
    try {
      const cfg = readChecksConfig(this.cloneRepoDir(task), this.projectConfigOverlayDir(task.project_id));
      // A fresh run replaces the prior one entirely (snapshot, not history).
      this.db.run(q.deleteFrom('check_run').where('task_id', '=', taskId));
      if (!cfg.checks.length) {
        this.emit('checks:updated', { taskId });
        return { checks: [], errors: cfg.errors };
      }
      const head = task.head_commit || null;
      const rows = cfg.checks.map((c) => {
        const id = randomUUID().slice(0, 8);
        this.db.run(
          q.insertInto('check_run').values({
            id, task_id: taskId, name: c.name, command: c.run,
            status: 'pending', head_commit: head, created_at: now(),
          }),
        );
        return { id, ...c };
      });
      this.emit('checks:updated', { taskId });

      // Thaw (idempotent) up front. This races the still-finishing turn's own
      // freeze on a submit-triggered run — runTurn's finally block checks
      // _checksBusy and defers to us instead of pausing underneath an active
      // exec, so we're the sole owner of this container's frozen state until
      // our own finally block below hands it back.
      await unpause(container).catch(() => {});
      if (!(await isRunning(container).catch(() => false))) await run(['start', container]).catch(() => {});
      // Run every check concurrently against the same container — independent
      // exec sessions, so they don't block on each other the way a sequential
      // loop would.
      await Promise.all(
        rows.map(async (r) => {
          this.db.run(
            q.updateTable('check_run').set({ status: 'running', started_at: now() }).where('id', '=', r.id),
          );
          this.emit('checks:updated', { taskId });
          const startedAt = now();
          // Live tail (feature: CI check output side sheet): broadcast a whole
          // output-so-far snapshot at most every CHECK_STREAM_INTERVAL_MS —
          // replacing, not appending, so a sheet opened mid-run catches up in
          // one event instead of missing whatever ran before it subscribed.
          // Snapshots (not per-line deltas) also make the listener trivial: no
          // ordering/dedup to get right, just render whatever arrived last.
          let buf = '';
          let lastEmit = 0;
          const emitSnapshot = (force: boolean) => {
            const t = now();
            if (!force && t - lastEmit < CHECK_STREAM_INTERVAL_MS) return;
            lastEmit = t;
            const snapshot = tailString(buf, CHECK_OUTPUT_MAX);
            this.db.run(q.updateTable('check_run').set({ output: snapshot }).where('id', '=', r.id));
            this.emit('checks:output', { taskId, checkId: r.id, output: snapshot });
          };
          const { code, out, timedOut } = await execCheck(container, r.run, CHECK_TIMEOUT_MS, (line: string) => {
            // Bounded to the snapshot size for the same reason execCheck caps
            // its own capture: `buf` exists only to be tailed below.
            buf = appendTail(buf, (buf ? '\n' : '') + line, CHECK_OUTPUT_MAX);
            emitSnapshot(false);
          });
          const output = tailString(
            timedOut ? `${out}\n[check killed after ${CHECK_TIMEOUT_MS / 1000}s]` : out,
            CHECK_OUTPUT_MAX,
          );
          const status = timedOut ? 'error' : code === 0 ? 'passed' : 'failed';
          this.db.run(
            q.updateTable('check_run')
              .set({ status, exit_code: code, output, started_at: startedAt, finished_at: now() })
              .where('id', '=', r.id),
          );
          this.emit('checks:output', { taskId, checkId: r.id, output });
          this.emit('checks:updated', { taskId });
        }),
      );
    } catch (e) {
      // Surface a whole-run failure as an errored placeholder rather than crashing.
      this.db.run(q.deleteFrom('check_run').where('task_id', '=', taskId));
      this.db.run(
        q.insertInto('check_run').values({
          id: randomUUID().slice(0, 8), task_id: taskId, name: 'checks', command: '',
          status: 'error', output: String(errorMessage(e) || e), created_at: now(),
        }),
      );
      this.emit('checks:updated', { taskId });
    } finally {
      // Restore the review-frozen state if nothing else needs it running (no
      // active turn; still parked awaiting review) — not just when *this* run
      // found it already paused: a submit-triggered run thaws a container
      // that's still mid-turn (not yet paused, since the turn-end freeze
      // defers to us — see runTurn's finally block), so we're just as often
      // the one responsible for freezing it down once we're done.
      try {
        const t2 = this.getTask(taskId);
        // run_state, not runningTurnId: the latter always resolves to *some*
        // turn (falling back to the most recently enqueued one, by design,
        // for message attribution) so it's never falsy once a task has had a
        // turn at all — useless as an "is a turn active" check.
        // ...and not while a human's terminal or a live view holds it thawed
        // (holdThaw; releaseThaw re-freezes it once the last holder is gone).
        if (
          t2 &&
          t2.run_state !== 'running' &&
          t2.lifecycle === 'AWAITING_REVIEW' &&
          !t2.paused &&
          !this._thawHolds?.has(taskId)
        ) {
          await pause(container).catch(() => {});
        }
      } catch {
        /* best effort */
      }
      this._checksBusy.delete(taskId);
    }
    return { checks: this.getChecks(taskId) };
  }

  // Renderer-triggered manual (re-)run from the Checks tab's "Run checks" button.
  async runChecks({ taskId }: { taskId: string }) {
    return this.runTaskChecks(taskId, { trigger: 'manual' });
  }

  // ---- the reviewer's own terminal into a task container -------------------
  //
  // Thaw the container and hand the app the podman argv for an interactive shell
  // in the clone, for it to hand to the human's terminal emulator (the spawning
  // is the app's job — it's the side that knows the platform, see
  // app/src/main/terminal.ts). The thaw is held (holdThaw) until endTerminal.
  async beginTerminal(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such request');
    if (!task.container || !LIVE_CONTAINER_LIFECYCLES.includes(task.lifecycle)) {
      throw new Error('this request has no live container to open a terminal in');
    }
    await this.holdThaw(taskId);
    const container = this.requireTask(taskId).container;
    return {
      container,
      // `exec -it`: the emulator gives it the tty. `exec bash` so the shell the
      // human types into is the process the emulator waits on.
      argv: ['exec', '-it', container, ...inAgentNamespace(['bash', '-lc', 'cd /workspace/repo && exec bash'])],
    };
  }

  // The launched shell is gone.
  endTerminal(taskId: string) {
    return this.releaseThaw(taskId);
  }

  // Keep a task's container thawed for something the human is using in it: a
  // terminal, or a live view. Re-freezing under either would suspend it, a
  // shell's prompt mid-keystroke or a window that stops drawing, so while a
  // hold exists both freeze paths (a turn ending, a checks run finishing) skip
  // this container and leave it to releaseThaw, the same "one owner of the
  // frozen state at a time" arrangement runTaskChecks has with runTurn.
  // Refcounted: two open terminals and a live view on one request hold it once
  // each.
  async holdThaw(taskId: string) {
    this._thawHolds ||= new Map();
    const held = this._thawHolds.get(taskId);
    if (held) {
      held.count += 1;
      return;
    }
    this._thawHolds.set(taskId, { count: 1 });
    // Thaw via ensureContainer rather than a bare unpause: it also covers the
    // container that can no longer be thawed at all (paused when the host went
    // down; see its comment), rebuilding it from the /workspace mount instead
    // of handing the human something dead.
    try {
      await this.ensureContainer(this.requireTask(taskId));
    } catch (e) {
      this._thawHolds.delete(taskId);
      throw e;
    }
  }

  // Drop one hold, and when it was the last, put the container back into the
  // frozen state a finished turn would have left it in (as runTurn's finally
  // does: `pause` while the long-lived claude process is alive so the next turn
  // reuses its warm session, `stop` otherwise). Leaves it running when someone else
  // still needs it thawed: a checks run in flight, or a turn actually running.
  async releaseThaw(taskId: string) {
    const held = this._thawHolds?.get(taskId);
    if (!held) return { held: 0 };
    held.count -= 1;
    if (held.count > 0) return { held: held.count };
    this._thawHolds.delete(taskId);
    const task = this.getTask(taskId);
    if (!task?.container) return { held: 0 };
    if (this._checksBusy?.has(taskId)) return { held: 0 };
    // A human-paused task is frozen whatever its run_state says — pauseTask
    // freezes it mid-turn, so leaving it thawed here would silently un-pause the
    // agent. Otherwise a running turn owns the container and we leave it alone.
    if (task.paused) {
      await pause(task.container).catch(() => {});
      return { held: 0 };
    }
    if (task.run_state === 'running') return { held: 0 };
    const freeze =
      task.run_state === 'blocked' ||
      ['AWAITING_REVIEW', 'CLARIFYING', 'FAILED'].includes(task.lifecycle);
    if (!freeze) return { held: 0 };
    const live = this.liveSessions.get(taskId);
    if (live?.alive) await pause(task.container).catch(() => {});
    else await stop(task.container).catch(() => {});
    return { held: 0 };
  }

  // Mark/unmark a file as "viewed" in the review, keyed by a content hash the
  // UI supplies, so it auto-unmarks when that file's diff changes (GitHub-style).
  // Per *reviewer*, not per author, so it's local state on whichever source is
  // being read — hence a source rather than a taskId, even though it writes.
  setFileViewed({ source, file, hash }: { source: ReviewSource; file: string; hash: string | null }) {
    const src = this.resolveReviewSource(source);
    const map = viewedMarks(src, 'viewed_files');
    if (hash) map[file] = hash;
    else delete map[file];
    src.writeMarks('viewed_files', JSON.stringify(map));
  }

  // The same mark one level down: a single hunk within a file, keyed by a hash
  // of that hunk's own lines (so it survives the hunk moving as the file grows
  // above it, and clears when the hunk itself is rewritten). Deliberately a
  // separate column from `viewed_files` — the two marks don't imply each other
  // in either direction (design/review-view.md §9).
  setHunkViewed({ source, file, hash, viewed }: { source: ReviewSource; file: string; hash: string; viewed: boolean }) {
    const src = this.resolveReviewSource(source);
    const map = viewedMarks(src, 'viewed_hunks');
    const marks = new Set(Array.isArray(map[file]) ? map[file] : []);
    if (viewed) marks.add(hash);
    else marks.delete(hash);
    if (marks.size) map[file] = [...marks];
    else delete map[file]; // don't accumulate empty arrays for every file ever touched
    src.writeMarks('viewed_hunks', JSON.stringify(map));
  }

  // Diff for the review screen: the complete branch diff (ref 'ALL') or a
  // single commit's diff (ref = sha). GitHub-style commit-by-commit review.
  getDiff({ source, ref }: { source: ReviewSource; ref: string }) {
    const refs = this.resolveReviewSource(source).refs();
    try {
      if (!ref || ref === 'ALL') {
        if (!refs.base || !refs.head) return { ref: 'ALL', files: [] };
        return { ref: 'ALL', ...structuredDiff(refs.repo, refs.base, refs.head) };
      }
      return { ref, ...commitDiff(refs.repo, ref) };
    } catch (e) {
      return { ref: ref || 'ALL', files: [], error: String(errorMessage(e) || e) };
    }
  }

  // Where the lines a diff has just been rendered from sit in the tree this
  // review's *code* reads out of: the tree the language server indexed and
  // readSourceFile reads, which is the review's head.
  //
  // In the ALL view the two numberings are the same one, and nothing asks. A
  // commit-by-commit view is what this exists for: its RIGHT-side line numbers
  // are lines of `commit`, and every commit landed since has moved them. Handed
  // to a language server as they are, they resolved whatever identifier had
  // drifted onto that line at head, a different symbol from the one under the
  // reviewer's pointer, which is the bug this answers.
  headLineMap({ source, file, commit }: { source: ReviewSource; file: string; commit: string }) {
    const refs = this.resolveReviewSource(source).refs();
    if (!refs.head || !commit || commit === 'ALL') return identityLineMap(file);
    return lineMap(refs.repo, file, commit, refs.head);
  }

  // Reveal hidden unchanged context around a hunk (the review view's
  // GitHub-style expand arrows) — reads from the same commit `getDiff` used as
  // the diff's head side for `ref`, since a gap between hunks is identical
  // content on both sides of the diff.
  getDiffContext(
    { source, ref, filePath, fromLine, count }:
      { source: ReviewSource; ref: string; filePath: string; fromLine: number; count: number },
  ) {
    const refs = this.resolveReviewSource(source).refs();
    const commit = !ref || ref === 'ALL' ? refs.head : ref;
    return { lines: fileLinesAtCommit(refs.repo, commit, filePath, fromLine, count) };
  }

  // Distilled activity feed for the task's newest turn (backfills the pane when
  // it opens; live updates arrive via 'agent:activity' events). Reads the live
  // workspace while the task exists; falls back to the snapshot persisted on
  // Adopt/Merge once the workspace has been destroyed.
  getActivity({ taskId }: { taskId: string }) {
    const task = this.getTask(taskId);
    if (!task) return { items: [] };
    const items = this.readActivityItems(task);
    if (items.length) return { items };
    const snapshot = this.db.get(
      q.selectFrom('task_activity_log').select('items').where('task_id', '=', taskId),
    );
    if (snapshot) {
      try {
        return { items: JSON.parse(snapshot.items) };
      } catch {
        /* corrupt snapshot → empty */
      }
    }
    return { items: [] };
  }

  // Read the activity items from the task's workspace: the persisted, timestamped
  // activity.jsonl if present, else distilled from the newest stream log (older
  // tasks). Returns [] if the workspace is gone. Shared by getActivity (live
  // read) and persistActivity (snapshot before teardown). Either source is read
  // only up to its last ACTIVITY_TAIL_BYTES — both files grow with everything
  // the agent has ever done, and the feed is the recent tail of that anyway
  // (the stream-log path was already capped to its last 400 items by
  // distillLog; this stops it having to parse gigabytes to get there).
  readActivityItems(task: TaskRow) {
    try {
      const text = readFileTail(
        path.join(task.workspace_dir, 'activity.jsonl'),
        ACTIVITY_TAIL_BYTES,
      );
      const items = text
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          try {
            return JSON.parse(l);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      if (items.length) return items;
    } catch {
      /* fall back to distilling the stream log (older tasks, no timestamps) */
    }
    let logs = [];
    try {
      logs = fs
        .readdirSync(task.workspace_dir)
        .filter((f) => f.startsWith('turn-') && f.endsWith('.stream.jsonl'))
        .map((f) => ({ f, m: fs.statSync(path.join(task.workspace_dir, f)).mtimeMs }))
        .sort((a, b) => b.m - a.m);
    } catch {
      return [];
    }
    if (!logs.length) return [];
    const text = readFileTail(path.join(task.workspace_dir, logs[0].f), ACTIVITY_TAIL_BYTES);
    return distillLog(text);
  }

  // Snapshot the activity feed into the DB so it survives destroyTask wiping the
  // workspace. Called on Adopt/Merge before teardown.
  //
  // What is deliberately NOT snapshotted is a **visual image read**'s picture:
  // it lives in the workspace that is about to be wiped (attachments.ts's
  // storeActivityImage), and keeping a request's screenshots for the life of the
  // install is not what they are for. So the reference goes with them, and the
  // step stays what it always was — the path the agent looked at.
  persistActivity(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) return;
    const snapshotted = this.db.get(
      q.selectFrom('task_activity_log').select('task_id').where('task_id', '=', taskId),
    );
    if (snapshotted) return;
    const items = this.readActivityItems(task).map(({ image, ...it }) => it);
    if (items.length) {
      this.db.run(q.insertInto('task_activity_log').values({ task_id: taskId, items: JSON.stringify(items) }));
    }
  }

  // The picture behind one activity step, for the Greenhouse API's
  // `read_activity_image` (design/greenhouse-api.md §3). The id a client holds is
  // only a content address — deliberately not a path, and not scoped to a request
  // either — so it is resolved against the requests that still have a workspace,
  // which is also exactly how long a picture exists: destroyTask takes it with
  // the rest of the workspace on Adopt/Merge.
  activityImage(imageId: string) {
    const rows = this.db.all(
      q.selectFrom('task').select('workspace_dir')
        .where('workspace_dir', 'is not', null).where('workspace_dir', '!=', ''),
    );
    return readActivityImage(imageId, rows.map((r) => r.workspace_dir));
  }

  // Human adds a review comment → a pending thread anchored at the viewed
  // commit (defaults to the current head). A range comment (GitHub-style
  // multi-line) passes startLine < line; the thread anchors at the LAST line,
  // with anchor_start_line marking the range start.
  //
  // The anchor gets coarser as its trailing fields are omitted
  // (review-view.md §2): no `line` anchors the whole file, no `file` either
  // anchors the whole commit. Both are the shape a note about a file or a
  // commit as a whole wants, human-written or agent-written (insertAgentNote).
  addComment({ taskId, file, line, side, body, commit, startLine, author = 'human', submitted = 0 }: NewComment) {
    const task = this.requireTask(taskId);
    const tid = randomUUID().slice(0, 8);
    const t = now();
    const anchorCommit = commit || task.head_commit || '';
    const anchorFile = file || null;
    // A line without a file would anchor nowhere — drop it with the file.
    const anchorLine = anchorFile && Number.isInteger(line) ? line! : null;
    const start =
      anchorLine != null && startLine != null && Number.isInteger(startLine) && startLine < anchorLine
        ? startLine
        : null;
    this.db.run(
      q.insertInto('thread').values({
        id: tid, task_id: taskId, anchor_commit: anchorCommit, anchor_file: anchorFile,
        anchor_side: side || 'RIGHT', anchor_line: anchorLine, anchor_start_line: start,
        display_line: anchorLine, status: 'open', submitted, created_at: t,
      }),
    );
    this.db.run(
      q.insertInto('comment').values({
        id: randomUUID().slice(0, 8), thread_id: tid, author, body, created_at: t,
      }),
    );
    this.emit('thread:updated', { taskId });
    return tid;
  }

  // The agent annotates its own diff (`add_comment`, mcp-contract.md §4.8) —
  // "this whole file is generated", "this commit is the mechanical half of the
  // rename". Same threads the human's comments make, with two differences that
  // fall out of it being the agent's own note rather than a review comment:
  // it's created `submitted = 1`, so submitReview never hands it back to the
  // agent as a comment to act on and the pending badge doesn't count it as an
  // unsent draft; and it anchors by default at the task branch's current tip
  // rather than task.head_commit, which only advances on submit_for_review and
  // so doesn't yet name the commits the note is about.
  insertAgentNote(taskId: string, payload: SignalPayloads['add_comment']) {
    const task = this.getTask(taskId);
    if (!task) return undefined;
    const repo = this.cloneRepoDir(task);
    const resolve = (rev: string) => {
      try {
        return git(repo, ['rev-parse', rev]).out || null;
      } catch {
        return null;
      }
    };
    const commit =
      (payload.commit && resolve(payload.commit)) || resolve(`task/${task.id}`) || task.head_commit || '';
    return this.addComment({
      taskId,
      file: (payload.file || '').trim() || null,
      line: Number.isInteger(payload.line) ? payload.line : null,
      side: 'RIGHT',
      body: payload.body || '',
      commit,
      author: 'agent',
      submitted: 1,
    });
  }

  // Append a human reply to an existing thread. Marks the thread as having
  // unsent content so the next Submit re-sends it (with full conversation) to
  // the agent. A reply on a resolved thread reopens it.
  replyToThread({ taskId, threadId, body }: { taskId: string; threadId: string; body: string }) {
    const th = this.db.get(
      q.selectFrom('thread').selectAll().where('id', '=', threadId).where('task_id', '=', taskId),
    );
    if (!th) throw new Error('no such thread');
    this.db.run(
      q.insertInto('comment').values({
        id: randomUUID().slice(0, 8), thread_id: threadId, author: 'human', body, created_at: now(),
      }),
    );
    const status = th.status === 'resolved' ? 'open' : th.status;
    this.db.run(q.updateTable('thread').set({ submitted: 0, status }).where('id', '=', threadId));
    this.emit('thread:updated', { taskId, threadId });
  }

  // Human marks a thread resolved or reopens it. Resolving is human-only —
  // the agent only ever replies to a thread (recordAgentReply); nothing it does
  // flips thread status.
  setThreadStatus({ taskId, threadId, status }: { taskId: string; threadId: string; status: string }) {
    // Narrowed here rather than cast at the write: the app hands this in over
    // IPC, so `status` really is an unchecked string until this line.
    if (status !== 'open' && status !== 'resolved') throw new Error(`bad status: ${status}`);
    const th = this.db.get(
      q.selectFrom('thread').select('id').where('id', '=', threadId).where('task_id', '=', taskId),
    );
    if (!th) throw new Error('no such thread');
    this.db.run(q.updateTable('thread').set({ status }).where('id', '=', threadId));
    this.emit('thread:updated', { taskId, threadId });
  }

  // Human deletes a pending review comment thread they haven't sent yet.
  // Only a thread that has never reached the agent is deletable — one that was
  // already submitted (even if reopened by a later reply) carries conversation
  // history the agent has seen, so it can't be silently thrown away. A thread
  // is "unsent" when it's pending (submitted=0), the agent hasn't acted on it,
  // and it contains no agent-authored comments.
  deleteThread({ taskId, threadId }: { taskId: string; threadId: string }) {
    const th = this.db.get(
      q.selectFrom('thread').selectAll().where('id', '=', threadId).where('task_id', '=', taskId),
    );
    if (!th) throw new Error('no such thread');
    const agentComment = this.db.get(
      q.selectFrom('comment').select((eb) => eb.lit(1).as('one'))
        .where('thread_id', '=', threadId).where('author', '=', 'agent').limit(1),
    );
    // suggest_task can attach a suggestion to a thread without also replying to
    // or disputing it, so agent_action/agentComment alone don't prove
    // the agent left it untouched — check task_suggestion directly too, or a
    // later human reply (which resets submitted back to 0, mcp-contract.md
    // §4.4) would make an already-suggested-from thread look freshly unsent.
    const hasSuggestion = this.db.get(
      q.selectFrom('task_suggestion').select((eb) => eb.lit(1).as('one'))
        .where('comment_id', '=', threadId).limit(1),
    );
    if (th.submitted !== 0 || th.agent_action || agentComment || hasSuggestion) {
      throw new Error('only an unsent pending comment can be deleted');
    }
    const named = new Set<string>();
    for (const c of this.db.all(q.selectFrom('comment').select('body').where('thread_id', '=', threadId))) {
      for (const name of storedAttachmentNames(c.body)) named.add(name);
    }
    this.db.run(q.deleteFrom('comment').where('thread_id', '=', threadId));
    this.db.run(q.deleteFrom('thread').where('id', '=', threadId));
    this.reclaimAttachments(named); // the comment is gone, so its screenshots can go too
    this.emit('thread:updated', { taskId, threadId });
  }

  // Submit the pending comments as one review batch to the agent.
  submitReview(taskId: string, note: string | null = null) {
    const task = this.requireTask(taskId);
    const pending = this.db.all(
      q.selectFrom('thread').selectAll().where('task_id', '=', taskId).where('submitted', '=', 0),
    );
    if (!pending.length && !note) throw new Error('no pending comments to submit');

    const lines = pending.map((th) => {
      const convo = this.db
        .all(q.selectFrom('comment').select(['author', 'body']).where('thread_id', '=', th.id).orderBy('created_at'))
        .map((c) => `    ${c.author}: ${c.body}`)
        .join('\n');
      // Coarser anchors read as what they are rather than as a bogus line 0
      // (review-view.md §2): no file at all means the whole commit.
      const loc = !th.anchor_file
        ? `whole commit ${(th.anchor_commit || '').slice(0, 8)}`
        : th.anchor_line == null
          ? `${th.anchor_file} (whole file)`
          : th.anchor_start_line
            ? `${th.anchor_file}:${th.anchor_start_line}-${th.anchor_line}`
            : `${th.anchor_file}:${th.anchor_line}`;
      const where = th.anchor_file ? `${th.anchor_side}, ` : '';
      return `- [comment_id ${th.id}] ${loc} (${where}status ${th.status}):\n${convo}`;
    });
    const comments =
      (note ? `Overall: ${note}\n` : '') +
      `Threads (reply/dispute/resolve each by its comment_id; the conversation so far is shown):\n` +
      lines.join('\n');

    this.db.run(
      q.updateTable('thread').set({ submitted: 1 })
        .where('task_id', '=', taskId).where('submitted', '=', 0),
    );
    // a review is a conversation message: the overall note plus the code threads
    this.addMessage(taskId, {
      author: 'human', kind: 'review', body: note || '',
      payload: { threadIds: pending.map((th) => th.id) },
    });
    this.enqueueTurn(taskId, 'review_batch', this.turnPrompt('review_batch', task, { comments }));
    this.updateTask(taskId, { updated_at: now(), unread: 0 }); // turn-take: human -> ai
    this.resumeIfPaused(task);
    this.emit('thread:updated', { taskId });
    this.emitTask(taskId);
    this.tick();
  }

  // ---- side questions (design/review-view.md §7) ---------------------------
  // A reviewer selects a span of code in a peek snippet and asks the agent
  // about it. Unlike a review comment this asks for *no work*: it takes a turn
  // (the same warm session), the agent answers with `answer_side_question`, and
  // the task never leaves the lifecycle it was in. Kept out of the main
  // conversation on purpose — it's a side channel, rendered in its own stacked
  // sheet next to the code it's about.

  // Every side question on a task, each with its chat, oldest first. Small
  // enough to hand over whole: the sheet finds its own by anchor and the rest
  // costs nothing.
  listSideQuestions(taskId: string) {
    const questions = this.db.all(
      q.selectFrom('side_question').selectAll().where('task_id', '=', taskId).orderBy('created_at'),
    );
    return questions.map((question) => ({
      ...question,
      messages: this.db.all(
        q.selectFrom('side_message').select(['id', 'author', 'body', 'turn_id', 'created_at'])
          .where('question_id', '=', question.id)
          .orderBy('created_at').orderBy(sql`rowid`),
      ),
    }));
  }

  sideQuestionForTurn(turn: Pick<TurnRow, 'id'>) {
    const m = this.db.get(
      q.selectFrom('side_message').select('question_id')
        .where('turn_id', '=', turn.id).orderBy('created_at').limit(1),
    );
    return m
      ? this.db.get(q.selectFrom('side_question').selectAll().where('id', '=', m.question_id))
      : null;
  }

  addSideMessage(taskId: string, questionId: string, author: Author, body: string, turnId: string | null) {
    const t = now();
    this.db.run(
      q.insertInto('side_message').values({
        id: randomUUID().slice(0, 8), question_id: questionId, author,
        body: body || '', turn_id: turnId || null, created_at: t,
      }),
    );
    this.db.run(q.updateTable('side_question').set({ updated_at: t }).where('id', '=', questionId));
    this.emit('side_question:updated', { taskId, questionId });
  }

  // Human asks (or follows up on) a side question about `snippet` at
  // file:startLine-endLine, and hands the agent a turn to answer it.
  // `questionId` continues an existing chat; without one the anchor is
  // find-or-created, so re-selecting the same lines resumes rather than forks.
  askSideQuestion({ taskId, questionId, file, startLine, endLine, snippet, body }: NewSideQuestion) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    // The answer needs the agent's own container/session. Once a request is
    // integrated (or abandoned) both are gone — the peek still works off the
    // materialized revision, but there is nobody left to ask.
    if (['ADOPTED', 'MERGED', 'ABANDONED', 'DRAFT'].includes(task.lifecycle)) {
      throw new Error(`this request's agent is no longer running (${task.lifecycle})`);
    }
    if (!String(body || '').trim()) throw new Error('empty question');

    let question: SideQuestionRow | undefined = questionId
      ? this.db.get(
          q.selectFrom('side_question').selectAll()
            .where('id', '=', questionId).where('task_id', '=', taskId),
        )
      : this.db.get(
          q.selectFrom('side_question').selectAll()
            .where('task_id', '=', taskId).where('file', '=', file)
            .where('start_line', '=', startLine).where('end_line', '=', endLine),
        );
    if (!question) {
      const t = now();
      const id = randomUUID().slice(0, 8);
      this.db.run(
        q.insertInto('side_question').values({
          id, task_id: taskId, file, start_line: startLine, end_line: endLine,
          snippet: snippet || '', head_commit: task.head_commit || null,
          created_at: t, updated_at: t,
        }),
      );
      question = this.db.get(q.selectFrom('side_question').selectAll().where('id', '=', id))!;
    }

    const conversation = [
      ...this.db.all(
        q.selectFrom('side_message').select(['author', 'body'])
          .where('question_id', '=', question.id)
          .orderBy('created_at').orderBy(sql`rowid`),
      ),
      { author: 'human', body },
    ]
      .map((m) => `${m.author}: ${m.body}`)
      .join('\n\n');
    // The human's message carries the turn it kicks off, which is also how the
    // turn finds its way back to this question (sideQuestionForTurn).
    const turnId = this.enqueueTurn(taskId, 'side_question', buildSideQuestionPrompt({ question, conversation }));
    this.addSideMessage(taskId, question.id, 'human', body, turnId);
    // Deliberately no task row write (not even updated_at/unread): asking a
    // side question is not a turn-take on the request, so it must not reorder
    // or re-flag it in the inbox. The chat's own event is what the sheet reads.
    this.tick();
    return { questionId: question.id, turnId };
  }

  // The agent's answer (answer_side_question, mcp-contract.md §4.6). Marks the
  // request unread like every other ai→human hand-off, so an answer that lands
  // after the reviewer moved on is still visible in the inbox.
  recordSideAnswer(taskId: string, questionId: string, text: string) {
    const question = this.db.get(
      q.selectFrom('side_question').selectAll()
        .where('id', '=', questionId).where('task_id', '=', taskId),
    );
    if (!question) return; // unknown question_id — ignore rather than crash the turn
    this.addSideMessage(taskId, question.id, 'agent', text, this.runningTurnId(taskId));
    this.updateTask(taskId, { updated_at: now(), unread: 1 }); // turn-take: ai -> human
  }

  // A sensible default branch name from the task title.
  defaultBranchName(task: TaskRow) {
    const slug = (task.title || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    return slug || `task-${task.id}`;
  }

  // Manual "refresh" (review-time): bring the host's view of the base branch up
  // to date and recompute mergeability against it. Container may be frozen —
  // all host-side against the on-disk clone.
  //
  // The upstream fetch only happens when the base actually *is* an upstream ref
  // (`fetchRemotesFor` — e.g. `origin/main`). For a base that's a local branch there
  // is nothing to fetch: the host repo's own ref is the truth, and hitting the
  // network for it just makes Refresh slow (or fail outright on a repo with no
  // `origin`/no creds) for no change in the answer. Then all we need is
  // `recomputeMergeability`, which reads the base straight off the host repo
  // and pulls that exact commit into the clone by SHA.
  //
  // The remote-base fetch deliberately writes into the clone's
  // `refs/remotes/<remote>/*` namespace — distinct from the clone's `host`
  // remote (the read-only bind mount, see entrypoint.sh), which mirrors the
  // host repo's own *local* branches instead. `origin/*` is already seeded once
  // at container creation (entrypoint.sh, if the host repo has a real origin
  // configured); this just brings that snapshot forward on demand. Keeping
  // these under separate names lets both be resolved unambiguously.
  refreshUpstream(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    const hostRepo = this.hostRepoDir(task);
    const [remote = null] = fetchRemotesFor(hostRepo, [task.base_branch]);
    if (remote) {
      git(this.cloneRepoDir(task), [
        'fetch', task.host_gitdir, `+refs/remotes/${remote}/*:refs/remotes/${remote}/*`,
      ]);
    }
    this.recomputeMergeability(taskId);
    this.emitTask(taskId);
    return { mergeability: this.requireTask(taskId).mergeability, baseRemote: remote };
  }

  // Ask the agent to rebase its branch onto the (latest) base so the delivered
  // branch stays mergeable into real origin/master.
  rebaseWithAgent(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    // "Rebase onto the latest base" has to mean the latest. When the base is a
    // remote-tracking ref, the host repo's copy of it is only as new as the
    // human's last fetch, and the agent's own `git fetch host <base>` reads
    // that copy through the read-only bind mount. Fetching here is what makes
    // the commit the agent rebases onto equal the remote's current tip.
    fetchRemotesFor(this.hostRepoDir(task), [task.base_branch]);
    this.addMessage(taskId, {
      author: 'human', kind: 'rebase',
      // A log of the action taken, not an instruction — the actual rebase
      // instruction goes to the agent separately via this.turnPrompt('rebase', ...) below.
      body: `triggered rebase onto \`${task.base_branch}\`.`,
      // Rendered as a compact timeline action too (see the base-change one above).
      payload: { event: 'base-moved', to: task.base_branch },
    });
    this.enqueueTurn(taskId, 'rebase', this.turnPrompt('rebase', task));
    this.updateTask(taskId, { updated_at: now(), unread: 0 }); // turn-take: human -> ai
    this.emitTask(taskId);
    this.tick();
  }

  // Adopt: import the task's work into the host repo as a NEW branch (never
  // touches the base branch), then destroy the task.
  async adoptTask(taskId: string, branch: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    const newBranch = (branch && branch.trim()) || this.defaultBranchName(task);
    // capture the base tip the work sits on (from the clone) before destroy, so
    // the adopted diff can be recomputed from the host repo afterward.
    const cloneDir = this.cloneRepoDir(task);
    const baseSha =
      resolveBaseTip(this.hostRepoDir(task), cloneDir, task.base_branch) ||
      git(cloneDir, ['rev-parse', resolveRef(cloneDir, task.base_branch)]).out ||
      null;
    const result = adopt({
      hostRepoDir: this.hostRepoDir(task),
      cloneRepoDir: this.cloneRepoDir(task),
      taskBranch: `task/${task.id}`,
      newBranch,
      baseSha,
    });
    this.addMessage(taskId, {
      author: 'human', kind: 'integration', body: '',
      payload: { event: 'adopted', branch: result.branch },
    });
    this.updateTask(taskId, {
      lifecycle: 'ADOPTED',
      adopted_branch: result.branch,
      adopted_sha: result.sha,
      adopted_base_sha: baseSha,
    });
    this.persistActivity(taskId); // snapshot before the workspace is wiped
    this.emitTask(taskId);
    this.deferDestroyTask(taskId); // container/workspace teardown — not on the human's critical path
    return result;
  }

  // Merge to base: integrate the task's work directly into the host repo's base
  // branch (advances base), then destroy the task. For small projects where a
  // separate branch + PR is overkill. The recorded refs let the diff be
  // recomputed from the host repo afterward (same as Adopt).
  async mergeTask(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    const cloneDir = this.cloneRepoDir(task);
    const baseSha =
      resolveBaseTip(this.hostRepoDir(task), cloneDir, task.base_branch) ||
      git(cloneDir, ['rev-parse', resolveRef(cloneDir, task.base_branch)]).out ||
      null;
    let result;
    try {
      result = mergeToBase({
        hostRepoDir: this.hostRepoDir(task),
        cloneRepoDir: this.cloneRepoDir(task),
        taskBranch: `task/${task.id}`,
        base: task.base_branch,
      });
    } catch (e) {
      if (!(e instanceof MergeConflictError)) throw e;
      // The Checks-tab mergeability can go stale between when it was last
      // computed and this real merge attempt (the base moved in the
      // meantime) — that's exactly the "check said clean, merge failed"
      // case. Rather than just surfacing the raw git error, refresh the
      // check against the base's now-current tip and, since the agent's
      // clone `origin` is a live bind mount of the host repo, have it pull
      // that tip and rebase onto it — same flow as clicking "Rebase onto
      // {base}" manually, just triggered automatically by the failure.
      this.recomputeMergeability(taskId);
      this.rebaseWithAgent(taskId);
      throw new Error(
        `${task.base_branch} moved and now conflicts with this work — asked the agent to ` +
        `rebase onto the latest ${task.base_branch}. (${e.message})`,
      );
    }
    // If the merge auto-rebased onto a moved base, the merged commits have new
    // hashes — publish that as its own timeline item (listing the real merged
    // commits) just before the "merged" event, so the changelog doesn't read as
    // nothing-but-superseded commits (the pre-rebase set recorded at submit).
    // Same rule as the submit changelog: an empty listing would render as
    // "Auto-rebased 0 commits upon main" and say nothing.
    if (result.rebased && result.rebased.commits.length > 0) {
      this.addMessage(taskId, {
        author: 'human', kind: 'commits', body: '',
        payload: { event: 'commits', action: 'auto-rebased', ...result.rebased },
      });
    }
    this.addMessage(taskId, {
      author: 'human', kind: 'integration', body: '',
      payload: { event: 'merged', branch: result.branch },
    });
    this.updateTask(taskId, {
      lifecycle: 'MERGED',
      adopted_branch: result.branch,
      adopted_sha: result.taskSha,
      adopted_base_sha: baseSha,
    });
    this.persistActivity(taskId); // snapshot before the workspace is wiped
    this.emitTask(taskId);
    this.deferDestroyTask(taskId); // container/workspace teardown — not on the human's critical path
    return result;
  }

  // Force apply: force-overwrite one of the host repo's branches to point at
  // the task's work as-is (no rebase, no fast-forward requirement), then
  // destroy the task. Unlike Merge to base, this is NOT gated by mergeability —
  // the point is to let a rework that diverged from where it started *become*
  // that branch, discarding whatever is currently on it. Lands as the same
  // MERGED lifecycle either way, just via an overwrite.
  //
  // `target` picks which branch: 'base' is the task's base branch, 'tip' is the
  // branch the request was forked off to rework (task.tip). A tip that names
  // something other than a local branch of the host repo — a commit, a
  // `refs/remotes/*` ref — has no ref to overwrite, and forceApplyToBranch
  // rejects it by name.
  async forceApplyTask(taskId: string, target: 'base' | 'tip' = 'base') {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    const branch = target === 'tip' ? task.tip : task.base_branch;
    if (!branch) throw new Error('this request has no tip branch to apply to');
    const cloneDir = this.cloneRepoDir(task);
    const baseSha =
      resolveBaseTip(this.hostRepoDir(task), cloneDir, task.base_branch) ||
      git(cloneDir, ['rev-parse', resolveRef(cloneDir, task.base_branch)]).out ||
      null;
    const result = forceApplyToBranch({
      hostRepoDir: this.hostRepoDir(task),
      cloneRepoDir: this.cloneRepoDir(task),
      taskBranch: `task/${task.id}`,
      branch,
      base: task.base_branch,
    });
    this.addMessage(taskId, {
      author: 'human', kind: 'integration', body: '',
      payload: { event: 'merged', branch: result.branch },
    });
    this.updateTask(taskId, {
      lifecycle: 'MERGED',
      adopted_branch: result.branch,
      adopted_sha: result.taskSha,
      adopted_base_sha: baseSha,
    });
    this.persistActivity(taskId); // snapshot before the workspace is wiped
    this.emitTask(taskId);
    this.deferDestroyTask(taskId); // container/workspace teardown — not on the human's critical path
    return result;
  }

  // Recompute each open thread's display line against the current head, marking
  // outdated where the anchored line was rewritten (review-view.md §5).
  reanchorThreads(taskId: string) {
    const task = this.requireTask(taskId);
    if (!task.head_commit) return;
    const repo = this.cloneRepoDir(task);
    const threads = this.db.all(
      q.selectFrom('thread').selectAll().where('task_id', '=', taskId).where('status', '=', 'open'),
    );
    for (const th of threads) {
      if (!th.anchor_commit || th.anchor_commit === task.head_commit) continue;
      // A commit-level anchor has nothing to migrate: it names a commit, and a
      // commit doesn't move. A file-level one has no line to invalidate, so it
      // only goes outdated when its file is deleted — a rename it follows
      // (display_file). Line anchors still lose their file to a rename, as
      // they always have; migrateLine reports that as TOUCHED.
      if (!th.anchor_file) continue;
      if (th.anchor_line == null) {
        let path;
        try {
          path = migrateFile(repo, th.anchor_file, th.anchor_commit, task.head_commit);
        } catch {
          continue;
        }
        if (path === 'GONE') {
          this.db.run(q.updateTable('thread').set({ status: 'outdated' }).where('id', '=', th.id));
        } else if (path !== th.display_file) {
          this.db.run(q.updateTable('thread').set({ display_file: path }).where('id', '=', th.id));
        }
        continue;
      }
      let mapped;
      try {
        mapped = migrateLine(repo, th.anchor_file, th.anchor_commit, task.head_commit, th.anchor_line);
      } catch {
        continue;
      }
      if (mapped === 'TOUCHED' || mapped === 'GONE') {
        this.db.run(q.updateTable('thread').set({ status: 'outdated' }).where('id', '=', th.id));
      } else {
        this.db.run(q.updateTable('thread').set({ display_line: mapped }).where('id', '=', th.id));
      }
    }
  }

  // ---- account management (subscription auth) ------------------------------
  //
  // Each subscription has one login for request execution and usage polling.
  loadAccounts() {
    this.accounts = readAccounts(this.config.accountsFile);
    return this.accounts;
  }

  persistAccounts() {
    writeAccounts(this.config.accountsFile, this.accounts);
    this.emit('accounts:updated', this.listAccounts());
    this.emit('token:updated', this.getTokenStatus());
    this.refreshUsage(); // new/changed account → don't wait for the poll timer
  }

  // ---- usage limits (subscription 5h/weekly, claude-usage.ts) --------------
  //
  // Polled on a timer (start()/stop()) and refreshed on demand (accounts
  // changing, or the sidebar's manual refresh). Which accounts are asked, the
  // token refresh that keeps a 'login' account usable and the never-throw
  // contract all live in claude-usage.ts; what stays here is the cached state
  // and the event that carries it to the renderer. A token refreshed along the
  // way is persisted quietly, without an accounts:updated on every poll.
  //
  // One entry per account (UsageBars.tsx shows them side by side), each tagged
  // with the account it's for. With no accounts configured there's still one
  // entry — the 'no Claude account configured' error, which is what the sidebar
  // hangs its "Add one" link off — so the renderer never has to tell an empty
  // list apart from a not-yet-fetched one.
  async refreshUsage() {
    const accounts = usageAccounts(this.accounts);
    const codex = this.accounts.filter((a): a is CodexLoginAccount => a.type === 'codex');
    const previous = new Map<string | null, Usage>(
      ((this.usage || []) as (Usage & { accountId: string | null })[]).map((u) => [u.accountId, u]),
    );
    const opts = { onRefreshed: () => writeAccounts(this.config.accountsFile, this.accounts) };
    const withHistory = (accountId: string | null) => {
      const { accountId: _id, label: _label, ...prev } = previous.get(accountId) || ({} as any);
      return previous.has(accountId) ? (prev as Usage) : null;
    };
    const forClaude = async (account: Account) => {
      const accountId = account?.id ?? null;
      return {
        accountId,
        label: account ? account.label || 'Untitled' : '',
        vendor: 'claude' as Vendor,
        ...(await usageForAccount(account, withHistory(accountId), opts)),
      };
    };
    const forCodex = async (account: CodexLoginAccount) => ({
      accountId: account.id,
      label: account.label || 'Untitled',
      vendor: 'codex' as Vendor,
      ...(await this.codexUsageForAccount(account, withHistory(account.id))),
    });
    // One entry per usage-relevant account, Claude accounts then Codex ones, so
    // the sidebar shows each subscription side by side whichever CLI it is for.
    // With no accounts at all there's still one entry, the "no account
    // configured" error the sidebar hangs its "Add one" link off.
    const claudeEntries = await Promise.all(
      (accounts.length || codex.length ? accounts : [null as unknown as Account]).map(forClaude),
    );
    const codexEntries = await Promise.all(codex.map(forCodex));
    this.usage = [...claudeEntries, ...codexEntries];
    this.emit('usage:updated', this.usage);
    return this.usage;
  }

  // One Codex account's usage limits, in the same shape the sidebar renders for
  // Claude: fetched host-side (codex-auth.ts) with the account's access token,
  // refreshed first when near expiry. Never throws, a failed fetch keeps the
  // last-known buckets under an error, exactly as usageForAccount does.
  async codexUsageForAccount(account: CodexLoginAccount, previous: Usage | null): Promise<Usage> {
    const failed = (error: string): Usage => ({
      fetchedAt: null,
      session: null,
      week: null,
      weekScoped: null,
      ...previous,
      error,
    });
    try {
      const tokens = await codexAccessToken(codexTokensOf(account), {
        onRefreshed: (t) => {
          Object.assign(account, {
            accessToken: t.accessToken,
            refreshToken: t.refreshToken,
            accountId: t.accountId,
            planType: t.planType,
            expiresAt: t.expiresAt,
          });
          writeAccounts(this.config.accountsFile, this.accounts);
        },
      });
      return { ...(await fetchCodexUsage({ accessToken: tokens.accessToken, accountId: tokens.accountId })), error: null };
    } catch (e) {
      return failed((e instanceof Error && e.message) || String(e));
    }
  }

  getUsage() {
    return this.usage;
  }

  // ---- Claude Code version freshness (claude-version.ts) --------------------
  //
  // Compares what's actually baked into the sandbox image against npm's
  // published `latest`, so Configuration → Claude Code can say whether an
  // update is available (a new Claude Code release sometimes unlocks new
  // models). Polled on the same cadence as usage limits and refreshed on
  // demand; never throws: a failure (registry unreachable, image not built
  // yet) is stored as `this.claudeUpdate.error` and the last-known values are
  // kept.
  //
  // With settings' `claudeAutoUpdate` on (the default), finding an update is
  // also what applies it: the same re-pin and rebuild the section's Update
  // button does, run from here without anyone pressing it. The guard is the
  // pin, not the installed version: an update is applied only while the pin
  // still names an older version than `latest`, so a rebuild that failed (or
  // one that a task's own build overtook) is not retried on every poll but
  // waits for the next release, or for the next task launch, which rebuilds
  // with the pin anyway (ensureContainer). The Update button stays for
  // retrying by hand.
  async refreshClaudeUpdate() {
    try {
      const [installed, latest] = await Promise.all([
        getInstalledClaudeVersion(this.agentImage('claude')),
        fetchLatestClaudeVersion(),
      ]);
      this.claudeUpdate = {
        ...this.claudeUpdate,
        installed,
        latest,
        updateAvailable: !!(installed && latest && installed !== latest),
        error: null,
        fetchedAt: Date.now(),
      };
    } catch (e) {
      this.claudeUpdate = { ...this.claudeUpdate, error: errorMessage(e) };
    }
    this.emit('claude:updated', this.claudeUpdate);
    const { updateAvailable, latest, updating } = this.claudeUpdate;
    if (updateAvailable && !updating && this.claudeAutoUpdateWanted(latest)) {
      return this.installClaudeCode(latest);
    }
    return this.claudeUpdate;
  }

  // Whether the automatic update should install `latest` now: the switch is on
  // and the pin has not already been moved to it (see refreshClaudeUpdate).
  claudeAutoUpdateWanted(latest: string) {
    const settings = readSettings(this.config.settingsFile);
    return settings.claudeAutoUpdate !== false && String(settings.claudeCodeVersion || '').trim() !== latest;
  }

  getClaudeUpdate() {
    return this.claudeUpdate;
  }

  // Which Claude Code version the sandbox image is built to install: settings'
  // `claudeCodeVersion` (see settings.ts), resolved from npm's `latest` the
  // first time anything needs a version and then persisted — so every later
  // build reinstalls that same CLI instead of drifting with the registry, and
  // the version reaching the Containerfile is a real input the layer cache can
  // key on (no nonce).
  //
  // Never throws: a task launch must not fail because npm is unreachable. With
  // no pin and no registry, this returns '' — the build installs an unpinned
  // `latest`, exactly as it did before pinning existed, and the next launch
  // retries the resolve. Only writes settings when it actually resolved one,
  // so the empty case never gets persisted as if it were a choice.
  async claudeCodeVersion() {
    const pinned = String(readSettings(this.config.settingsFile).claudeCodeVersion || '').trim();
    if (pinned) return pinned;
    try {
      const latest = await fetchLatestClaudeVersion();
      writeSettings(this.config.settingsFile, { claudeCodeVersion: latest });
      return latest;
    } catch {
      return '';
    }
  }

  // Which Codex CLI version the sandbox image installs, the same resolve-once,
  // pin-and-persist shape as claudeCodeVersion above (settings.codexVersion,
  // threaded into ensureImage as CODEX_VERSION). Resolved once from npm and then
  // stable, so the Codex install layer builds once and caches rather than
  // re-downloading its ~250 MB on every rebuild. There is no automatic-update
  // path for it yet; bumping the pin is a follow-up (a Codex version card beside
  // Claude Code's in Configuration → Agent CLIs).
  async codexVersion() {
    const pinned = String(readSettings(this.config.settingsFile).codexVersion || '').trim();
    if (pinned) return pinned;
    try {
      const latest = await fetchLatestCliVersion('codex');
      writeSettings(this.config.settingsFile, { codexVersion: latest });
      return latest;
    } catch {
      return '';
    }
  }

  // The base sandbox image for a vendor: one tag per agent CLI, built from the
  // Containerfile's `claude`/`codex` stage. `config.image` is the shared prefix;
  // the vendor suffix keeps the two agents in separate images, since neither is
  // installed alongside the other (design/codex-support.md §4.2).
  agentImage(vendor: Vendor): string {
    return `${this.config.image}-${vendor}`;
  }

  // The vendor a request runs under when it names no account: the default
  // account's, else Claude. It is also the vendor whose image the review's
  // agent-agnostic containers run on (see reviewImage).
  defaultVendor(): Vendor {
    const a = this.defaultAccount();
    return a ? accountVendor(a) : 'claude';
  }

  // The image and build target the review's agent-agnostic containers use: the
  // LSP peek, the Codebase tab's scc run and the GitHub PR peek all need a
  // project's language servers rather than any agent, and both agent images
  // carry the same common tooling, so they run on the default vendor's image.
  // A single-vendor install therefore builds exactly one base image and reuses
  // one derived image per project, unchanged from before Codex.
  reviewImage(): { image: string; target: Vendor } {
    const vendor = this.defaultVendor();
    return { image: this.agentImage(vendor), target: vendor };
  }

  // Configuration → Claude Code's "Update" action: re-resolve npm's `latest`
  // and install it (installClaudeCode). A failed version lookup leaves the
  // existing pin alone and reports itself through the same `error` field as the
  // periodic check: the alternative, rebuilding with no pin, would silently
  // *unpin* a deliberate choice, and the renderer (ClaudeCodeUpdate.tsx) awaits
  // this for its new status rather than handling a rejection.
  async updateClaudeCode() {
    if (this.claudeInstall) return this.claudeInstall;
    let latest;
    try {
      latest = await fetchLatestClaudeVersion();
    } catch (e) {
      this.claudeUpdate = { ...this.claudeUpdate, error: errorMessage(e) };
      this.emit('claude:updated', this.claudeUpdate);
      return this.claudeUpdate;
    }
    return this.installClaudeCode(latest);
  }

  // Persist `latest` as the new pin (so this rebuild, and every later
  // ensureContainer's ensureImage() call, passes it as the CLAUDE_CODE_VERSION
  // build-arg), and rebuild the base image right away rather than waiting for
  // the next task to trigger it lazily, so the human sees a real result
  // immediately instead of a button that silently defers the work. A no-op
  // rebuild (still refreshes the check) when this deployment doesn't ship
  // sandbox sources to build from (imageDir with no Containerfile, e.g. a
  // packaged build that pre-built the image elsewhere).
  //
  // One install at a time: the button and the automatic update can both ask
  // while a rebuild is running, and a second `podman build` of the same tag
  // would only race the first. Both get the running one's promise. The status
  // says `updating` for its duration, so the section can show the rebuild
  // whichever of the two started it, and a build failure lands in `error` the
  // way a failed check does rather than rejecting.
  installClaudeCode(latest: string) {
    if (this.claudeInstall) return this.claudeInstall;
    this.claudeInstall = (async () => {
      this.claudeUpdate = { ...this.claudeUpdate, updating: true, error: null };
      this.emit('claude:updated', this.claudeUpdate);
      writeSettings(this.config.settingsFile, { claudeCodeVersion: latest });
      let buildError: string | null = null;
      try {
        if (this.config.imageDir && fs.existsSync(path.join(this.config.imageDir, 'Containerfile'))) {
          await ensureImage(this.agentImage('claude'), this.config.imageDir, {
            target: 'claude',
            claudeVersion: latest,
          });
        }
      } catch (e) {
        buildError = errorMessage(e);
      }
      this.claudeUpdate = { ...this.claudeUpdate, updating: false };
      this.claudeInstall = null;
      const status = await this.refreshClaudeUpdate();
      if (buildError) {
        this.claudeUpdate = { ...status, error: buildError };
        this.emit('claude:updated', this.claudeUpdate);
      }
      return this.claudeUpdate;
    })();
    return this.claudeInstall;
  }

  listAccounts() {
    const defaultId = defaultAccountId(this.accounts);
    return this.accounts.map((a) => publicAccount(a, defaultId));
  }

  // A Claude task uses its selected full login, else the default Claude login.
  // Setup tokens are unsupported; retrying an old request uses a full login.
  claudeAccountForTask(task: Pick<TaskRow, 'account_id'> | null | undefined): ClaudeLoginAccount | undefined {
    const selected = this.accounts.find((a) => a.id === task?.account_id);
    if (selected?.type === 'login') return selected;
    const logins = this.accounts.filter((a): a is ClaudeLoginAccount => a.type === 'login');
    return logins.find((a) => a.default) || logins[0];
  }

  // Container preflight checks presence. spawnAgentSession refreshes the token
  // before use, after the image build and container startup.
  tokenForTask(task: Pick<TaskRow, 'account_id'> | null | undefined) {
    return this.claudeAccountForTask(task)?.accessToken || '';
  }

  // The Codex account a task runs under: its selected account if it is a Codex
  // one, else the default account when that is a Codex one. Undefined otherwise
  // (a Claude task, or no Codex account to fall back to).
  codexAccountForTask(task: Pick<TaskRow, 'account_id'> | null | undefined): CodexLoginAccount | undefined {
    if (task && task.account_id) {
      const a = this.accounts.find((x) => x.id === task.account_id);
      if (a?.type === 'codex') return a;
    }
    const def = this.defaultAccount();
    return def?.type === 'codex' ? def : undefined;
  }

  // The runnable account a task without one of its own runs under — the human's
  // pick (setDefaultAccount) or the first runnable one, whichever vendor.
  defaultAccount(): Account | undefined {
    const id = defaultAccountId(this.accounts);
    return this.accounts.find((a) => a.id === id && isRunnable(a));
  }

  // The existing signed-in banner applies to either vendor's full login.
  getTokenStatus() {
    const a = this.defaultAccount();
    if (!a) return { present: false };
    return { present: true, validPrefix: true, savedAt: a.savedAt };
  }

  removeAccount({ id }: { id: string }) {
    this.accounts = this.accounts.filter((a) => a.id !== id);
    this.persistAccounts();
    return this.listAccounts();
  }

  // Rename an account (either kind). The label is all that changes — tasks
  // reference accounts by id, so nothing that picked this one is disturbed.
  renameAccount({ id, label }: { id: string; label: string }) {
    const a = this.accounts.find((x) => x.id === id);
    if (!a) throw new Error(`no such account: ${id}`);
    a.label = String(label || '').trim() || 'Untitled';
    this.persistAccounts();
    return this.listAccounts();
  }

  // Pick the full login used by requests that do not select an account.
  setDefaultAccount({ id }: { id: string }) {
    const target = this.accounts.find((x) => x.id === id);
    if (!target) throw new Error(`no such account: ${id}`);
    if (!isRunnable(target)) throw new Error('setup tokens are unsupported; sign in to Claude instead');
    for (const a of this.accounts) {
      if (a === target) a.default = true;
      else delete a.default;
    }
    this.persistAccounts();
    return this.listAccounts();
  }

  // Run Claude's browser login in a scratch config directory, then save its
  // credentials for requests and usage. The host user's CLI config is untouched.
  // Refreshes are handled host-side by claude-usage.ts.
  //
  // With `accountId`, this signs that account in again rather than adding a
  // second one: the credentials replace the ones on that record and everything
  // else about it survives, so the tasks that selected it keep working and a
  // running session picks the new token up at its next refresh (reissueAccount).
  // A dead refresh token is the reason to do this, and it cannot be repaired any
  // other way. The named account may be a legacy setup-token record, which this
  // turns into the full login its row has been asking for.
  beginLogin({ label, accountId }: { label?: string; accountId?: string } = {}) {
    if (this.loginProc) return { started: false, reason: 'already running' };
    const previous = accountId ? this.accounts.find((a) => a.id === accountId) : undefined;
    if (accountId && (!previous || accountVendor(previous) !== 'claude')) {
      return { started: false, reason: `no such Claude account: ${accountId}` };
    }
    const emit = (phase: string, extra: any = {}) => this.emit('login:setup', { phase, ...extra });
    const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-login-'));
    const cleanup = () => {
      try {
        fs.rmSync(scratchDir, { recursive: true, force: true });
      } catch {
        /* best-effort — a leftover scratch dir under os.tmpdir() is harmless */
      }
    };
    let buf = '';
    let urlSent = false;

    const proc = spawn('claude', ['auth', 'login', '--claudeai'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CLAUDE_CONFIG_DIR: scratchDir },
    });
    this.loginProc = proc;
    emit('started');

    const onChunk = (d: string) => {
      // An ANSI TUI redraws itself for as long as the human takes to finish in
      // the browser, so this stream has no natural end: keep only the tail the
      // scrapers actually read (the URL is matched as it arrives, the token is
      // printed last), or a slow login grows the buffer — and re-scans all of it
      // per chunk — until it doesn't fit.
      buf = appendTail(buf, d, SETUP_OUTPUT_MAX);
      if (!urlSent) {
        const url = extractUrl(buf);
        if (url) {
          urlSent = true;
          emit('url', { url }); // fallback link in case auto-open didn't fire
        }
      }
    };
    proc.stdout.on('data', onChunk);
    proc.stderr.on('data', onChunk);

    const finish = (code: number | null) => {
      // A launch that failed has reported itself from the 'error' handler;
      // node then emits 'close' with the errno as the code (-2 for ENOENT),
      // which is not a login result and must not be reported as one.
      if (this.loginProc !== proc) return;
      this.loginProc = null;
      try {
        if (code !== 0) throw new Error(`login exited with code ${code}`);
        const raw = fs.readFileSync(path.join(scratchDir, '.credentials.json'), 'utf8');
        const creds = JSON.parse(raw).claudeAiOauth;
        if (!creds || !creds.accessToken || !creds.refreshToken || !creds.expiresAt) {
          throw new Error('no credentials written — login did not complete');
        }
        const acct: ClaudeLoginAccount = {
          id: newAccountId(),
          label: String(label || '').trim() || previous?.label || 'Untitled',
          type: 'login',
          accessToken: creds.accessToken,
          refreshToken: creds.refreshToken,
          expiresAt: creds.expiresAt,
          scopes: creds.scopes || [],
          clientId: creds.clientId,
          savedAt: now(),
        };
        const saved = previous ? reissueAccount(previous, acct) : acct;
        if (!previous) this.accounts.push(acct);
        this.persistAccounts();
        emit('done', { status: publicAccount(saved, defaultAccountId(this.accounts)) });
      } catch (e) {
        emit('failed', { error: errorMessage(e) });
      } finally {
        cleanup();
      }
    };

    proc.on('error', (e) => {
      this.loginProc = null;
      cleanup();
      emit('failed', { error: launchFailure('claude', e) });
    });
    proc.on('close', finish);

    // safety timeout so a stalled browser login doesn't hang forever
    setTimeout(() => {
      if (this.loginProc === proc) proc.kill();
    }, 5 * 60 * 1000).unref();

    return { started: true };
  }

  // The Codex counterpart of beginLogin: sign in to a ChatGPT
  // subscription with `codex login`, which opens the browser itself on an OAuth
  // authorize page, receives the redirect on a local server at
  // http://localhost:1455/auth/callback and then writes an auth.json we read
  // into a new `codex` account. The same page's URL is printed to stderr for a
  // browser that did not open, and the UI shows it as the fallback link the
  // way it shows the Claude flows' (it is an `oauth` URL, so extractUrl finds
  // it). The CLI's other flow, `codex login --device-auth`, is for a machine
  // with no browser and is not used here: it prints a URL and a one-time code
  // to type on that page, and opens nothing. Run with CODEX_HOME pointed at a
  // throwaway dir under the Greenhouse home so the host user's own ~/.codex is
  // never read or written; the refresh token it holds then stays here on the
  // host and only short-lived access tokens ever enter a container
  // (codex-auth.ts). Emits `codex-login:setup` events mirroring login:setup's
  // phases, and takes the same optional `accountId` to sign an existing Codex
  // account in again instead of adding a second one.
  beginCodexLogin({ label = '', accountId }: { label?: string; accountId?: string } = {}) {
    if (this.codexLoginProc) return { started: false, reason: 'already running' };
    const previous = accountId ? this.accounts.find((a) => a.id === accountId) : undefined;
    if (accountId && previous?.type !== 'codex') {
      return { started: false, reason: `no such Codex account: ${accountId}` };
    }
    const emit = (phase: string, extra: any = {}) => this.emit('codex-login:setup', { phase, ...extra });
    const scratchDir = fs.mkdtempSync(path.join(path.dirname(this.config.accountsFile), 'codex-login-'));
    const cleanup = () => {
      try {
        fs.rmSync(scratchDir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    };
    let buf = '';
    let sent = false;
    const proc = spawn('codex', ['login'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CODEX_HOME: scratchDir },
    });
    this.codexLoginProc = proc;
    emit('started');

    const onChunk = (d: string) => {
      buf = appendTail(buf, d, SETUP_OUTPUT_MAX);
      if (!sent) {
        const url = extractUrl(buf);
        if (url) {
          sent = true;
          emit('url', { url }); // fallback link in case auto-open didn't fire
        }
      }
    };
    proc.stdout.on('data', onChunk);
    proc.stderr.on('data', onChunk);

    const finish = (exit: number | null) => {
      // A launch that failed has reported itself from the 'error' handler;
      // node then emits 'close' with the errno as the code (-2 for ENOENT),
      // which is not a login result and must not be reported as one.
      if (this.codexLoginProc !== proc) return;
      this.codexLoginProc = null;
      try {
        if (exit !== 0) {
          // The CLI's last line says why (its local server's port 1455 being
          // taken by another `codex login` is the likely one).
          const last = buf.trim().split('\n').pop()?.trim();
          throw new Error(`login exited with code ${exit}${last ? `: ${last}` : ''}`);
        }
        const tokens = tokensFromAuthJson(JSON.parse(fs.readFileSync(path.join(scratchDir, 'auth.json'), 'utf8')));
        if (!tokens) throw new Error('no credentials written; login did not complete');
        const acct: CodexLoginAccount = {
          id: newAccountId(),
          label: String(label || '').trim() || previous?.label || 'Untitled',
          type: 'codex',
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          accountId: tokens.accountId,
          planType: tokens.planType,
          expiresAt: tokens.expiresAt,
          savedAt: now(),
        };
        const saved = previous ? reissueAccount(previous, acct) : acct;
        if (!previous) this.accounts.push(acct);
        this.persistAccounts();
        emit('done', { status: publicAccount(saved, defaultAccountId(this.accounts)) });
      } catch (e) {
        emit('failed', { error: errorMessage(e) });
      } finally {
        cleanup();
      }
    };

    proc.on('error', (e) => {
      this.codexLoginProc = null;
      cleanup();
      emit('failed', { error: launchFailure('codex', e) });
    });
    proc.on('close', finish);

    // safety timeout so a stalled browser login doesn't hang forever
    setTimeout(() => {
      if (this.codexLoginProc === proc) proc.kill();
    }, 15 * 60 * 1000).unref();

    return { started: true };
  }

  // ---- scheduler -----------------------------------------------------------

  runningCount() {
    return Number(
      this.db.get(
        q.selectFrom('task').select((eb) => eb.fn.countAll<number>().as('n'))
          .where('run_state', '=', 'running'),
      )!.n,
    );
  }

  nextQueuedTurn() {
    return this.db.get(
      // An ABANDONED task keeps its queued turn (Unabandon ticks again) but
      // must never be picked up while abandoned — its container is stopped.
      q.selectFrom('turn as tn')
        .innerJoin('task as tk', 'tk.id', 'tn.task_id')
        .selectAll('tn')
        .where('tn.status', '=', 'queued')
        .where('tk.run_state', '=', 'idle')
        .where('tk.paused', '=', 0)
        .where('tk.system_paused', '=', 0)
        .where('tk.lifecycle', '!=', 'ABANDONED')
        .orderBy('tn.enqueued_at')
        .limit(1),
    );
  }

  // Move any blocked task whose backoff has elapsed back to idle so the
  // scheduler can replay its still-queued turn.
  unblockElapsed() {
    const rows = this.db.all(
      q.selectFrom('task').select('id')
        .where('run_state', '=', 'blocked').where('blocked_until', '<=', now()),
    );
    for (const { id } of rows) {
      this.updateTask(id, { run_state: 'idle', blocked_until: null, error: null });
      this.emitTask(id);
    }
  }

  tick() {
    this.unblockElapsed();
    while (this.runningCount() < this.maxConcurrent()) {
      const turn = this.nextQueuedTurn();
      if (!turn) break;
      // mark running synchronously so the loop won't re-pick this task
      this.updateTask(turn.task_id, { run_state: 'running', phase: null });
      this.runTurn(turn); // async, fire-and-forget
    }
  }

  // ---- turn execution ------------------------------------------------------

  async runTurn(turn: TurnRow) {
    const task = this.requireTask(turn.task_id);
    this.updateTurn(turn.id, { status: 'running', started_at: now() });
    this.updateTask(task.id, {
      // A side-question turn leaves the lifecycle alone (no entry in
      // START_LIFECYCLE) — the request is still awaiting review, it's just
      // answering a question while it waits.
      ...(START_LIFECYCLE[turn.reason] ? { lifecycle: START_LIFECYCLE[turn.reason] } : {}),
      // A queued human_message turn can start right after the previous turn
      // parked the task on ask_human (the message was sent before the
      // questions landed): is_waiting_on_user would then outlive this turn
      // and resurface as a spurious "needs you" if it is ever requeued; the
      // same stale flag answerClarification clears for the same reason.
      ...(turn.reason === 'human_message' ? { is_waiting_on_user: 0 } : {}),
      error: null,
    });
    this.emitTask(task.id);

    try {
      // A container created before the /context staging mount existed is
      // recreated once, the first turn it has context directories, so that it
      // gets the mount. That ends the warm agent process in it, so the session
      // is dropped and resumed from disk below.
      const recreate = await this.lacksContextStaging(this.requireTask(task.id));
      if (recreate) this.killSession(task.id);
      let container = await this.ensureContainer(this.requireTask(task.id), { recreate });
      // A container created before the agent desktop was switched on has no
      // GNOME installed, and one created from a sandbox image older than the
      // display's video capture has no ffmpeg. Recreating it builds it from the
      // current image; the clone and the agent's session are on the /workspace
      // mount, so nothing is lost, and the next session resumes from disk like
      // after a restart.
      const display = readSettings(this.config.settingsFile).agentDisplay;
      const desktop = this.wantsDesktop();
      if (
        (desktop && !(await hasDesktop(container))) ||
        (display && (await predatesVideoCapture(container)))
      ) {
        this.killSession(task.id);
        container = await this.ensureContainer(this.requireTask(task.id), { recreate: true });
      }
      if (display) this.startDisplayCapture(task.id, container, { desktop });
      const t = this.requireTask(task.id);
      const logFile = path.join(t.workspace_dir, `turn-${turn.id}.stream.jsonl`);
      this.writeTurnMode(t, turn);
      this.writeRequestIndex(t);

      // stream distilled activity to the UI as the agent works; host-stamp each
      // event and persist it so timestamps survive reloads/backfill.
      const activityFile = path.join(t.workspace_dir, 'activity.jsonl');
      // Where a **visual image read**'s bytes go, kept in the task's own
      // workspace and content-addressed, so Adopt/Merge take them with it. The
      // two CLIs report such a read differently, so each gets the half it can
      // use: a Claude turn puts the bytes on the stream (storeActivityImage),
      // while a Codex turn names the file the agent looked at and the picture is
      // copied out of the container (storeActivityImageFile).
      const saveImage = (data: string, mediaType: string) =>
        storeActivityImage(data, mediaType, t.workspace_dir, t.id);
      const saveImageFile = (containerPath: string) =>
        storeActivityImageFile(containerPath, { container, workspaceDir: t.workspace_dir, taskId: t.id });

      // Reuse this task's long-lived session if it's still alive (the frozen
      // process from its previous turn); otherwise the loop below spawns a
      // fresh one. A dead handle (process gone — e.g. after a restart) is
      // dropped so we don't try to write to a closed pipe.
      let session = this.liveSessions.get(task.id);
      if (session && !session.alive) {
        this.liveSessions.delete(task.id);
        session = undefined;
      }

      // Live token/cost accounting, updated as the turn streams. Both drivers
      // report each request's tokens as a normalised `usage` AgentEvent (the
      // per-message dedup and the delta-from-cumulative are the driver's job),
      // so this stores every component the same way whichever CLI produced it.
      // `tokens_used` is the headline count and excludes cache reads (the same
      // context re-read on every step); the raw components are what the activity
      // readout breaks it down into. Cost arrives only from Claude (Codex
      // reports none), so a Codex task's cost stays zero and its readout hides
      // the line. `context_tokens` is a level, not a sum, assigned, and only
      // when the event measured one.
      const addUsage = (
        input: number,
        output: number,
        cacheRead: number,
        cacheCreation: number,
        cost: number,
        context: number | null,
      ) => {
        const tokens = input + output + cacheCreation;
        const cur = this.getTask(task.id);
        if (!cur) return;
        this.updateTask(task.id, {
          tokens_used: (cur.tokens_used || 0) + tokens,
          cache_read_tokens: (cur.cache_read_tokens || 0) + cacheRead,
          input_tokens: (cur.input_tokens || 0) + input,
          output_tokens: (cur.output_tokens || 0) + output,
          cache_creation_tokens: (cur.cache_creation_tokens || 0) + cacheCreation,
          ...(context === null ? {} : { context_tokens: context }),
          cost_usd: (cur.cost_usd || 0) + cost,
        });
        const curTurn = this.db.get(
          q.selectFrom('turn')
            .select([
              'tokens_used', 'cache_read_tokens', 'input_tokens', 'output_tokens',
              'cache_creation_tokens', 'cost_usd',
            ])
            .where('id', '=', turn.id),
        );
        this.updateTurn(turn.id, {
          tokens_used: (curTurn?.tokens_used || 0) + tokens,
          cache_read_tokens: (curTurn?.cache_read_tokens || 0) + cacheRead,
          input_tokens: (curTurn?.input_tokens || 0) + input,
          output_tokens: (curTurn?.output_tokens || 0) + output,
          cache_creation_tokens: (curTurn?.cache_creation_tokens || 0) + cacheCreation,
          cost_usd: (curTurn?.cost_usd || 0) + cost,
        });
        this.emitUsage(task.id);
      };

      // The normalised stream both drivers report through (agent-session.ts's
      // AgentEvent), the vendor-neutral replacement for the old `onLine` parse.
      const onEvent = (ev: AgentEvent) => {
        switch (ev.kind) {
          case 'started': {
            // The CLI is running the turn now, not just being launched, drop
            // the building/launching sub-status.
            const cur = this.getTask(task.id);
            if (cur?.phase) {
              this.updateTask(task.id, { phase: null });
              this.emitTask(task.id);
            }
            return;
          }
          case 'model':
            // Which model the CLI resolved this session to, the task only
            // carries an alias, and the exact version is what the commit trailer
            // must name (recordModelInfo).
            this.recordModelInfo(this.requireTask(task.id), ev.id);
            return;
          case 'usage':
            addUsage(ev.input, ev.output, ev.cacheRead, ev.cacheWrite, 0, ev.context);
            return;
          case 'cost':
            if (ev.usd > 0) addUsage(0, 0, 0, 0, ev.usd, null);
            return;
          case 'thinking':
            // The reasoning phase is live state, not a step: nothing persists
            // it (the feed has no row for it, and activity.jsonl is the feed),
            // and a window opened mid-thought picks it up from the next
            // estimate, which is at most a second away. Stamped with the turn
            // as a step is, so the peek box can draw this turn's connector
            // before any step has named it.
            this.emit('agent:thinking', { taskId: task.id, turn: turn.id, tokens: ev.tokens });
            return;
          case 'activity':
            for (const base of ev.items) {
              const item = { ...base, ts: now(), turn: turn.id };
              try {
                fs.appendFileSync(activityFile, JSON.stringify(item) + '\n');
              } catch {
                /* best effort */
              }
              this.emit('agent:activity', { taskId: task.id, item });
            }
            return;
        }
      };

      // The stored turn.prompt keeps the human's attachments exactly as
      // composed (an `attachment://` reference into the store, or an inline
      // `data:` screenshot on a prompt built before pastes went there — that's
      // what the DB and review UI render forever); only the text actually handed
      // to the model materializes those as real files under the
      // now-guaranteed-to-exist clone, so it isn't handed a dead `attachment://`
      // URL, nor forced to read a screenshot back out of its own base64
      // (attachments.ts's mountEmbeddedAttachments).
      let promptForStdin = mountEmbeddedAttachments(
        turn.prompt,
        this.cloneRepoDir(t),
        turn.id,
        this.config.attachmentsDir,
      );

      // Drive the turn and classify how it ended, looping only for the "turn
      // ended cleanly but the agent never called a terminal MCP tool" case: it
      // stopped early, typically chatting that it will "continue once a subagent
      // reports back", not realising a headless turn is one continuous session
      // that nothing resumes. Rather than fail the turn and hand the human a
      // dead half-done state, nudge the same live session (NUDGE_PROMPT) up to
      // MAX_NUDGES times and let it finish. A crash, an error result, a terminal
      // signal, or a rate limit all leave the loop on the first pass.
      let nudges = 0;
      const MAX_NUDGES = 2;
      let outcome;
      while (true) {
        // (Re)spawn the long-lived process only when none is alive — the
        // first-ever turn, the first turn after a restart, or after we dropped a
        // dead/wedged session. Every other turn reuses the frozen process, which
        // is the whole point (no --resume → no cache rebuild). A stray claude
        // from a hard crash (SIGKILL/OOM/power loss, which skips stop()'s
        // cleanup) would otherwise keep an old session alive alongside the new
        // one; session_id is unique per task/container, so pkill can only match
        // this task's own orphan (exit 1 = nothing to kill, the normal case).
        if (!session || !session.alive) {
          session = await this.spawnAgentSession(t, container);
          this.liveSessions.set(task.id, session);
        }

        outcome = await session.runTurn(promptForStdin, { onEvent, logFile, saveImage, saveImageFile });

        // A message the human injected into this turn (sendMessage) that the
        // turn's end did not confirm as delivered: the process died holding it,
        // or the turn ended on an error result. Give it the delivery it would
        // have had if there had been nothing to inject into, so a message is
        // never lost with the session that was holding it. Enqueued before
        // classification, so a failed or rate-limited turn leaves it queued for
        // whenever the task runs again.
        for (const unread of outcome.unreadInjections ?? []) {
          this.enqueueTurn(
            task.id,
            'human_message',
            this.turnPrompt('human_message', this.requireTask(task.id), { body: unread }),
          );
        }

        // Self-heal (Claude only): spawned fresh with --session-id but the
        // session already exists on disk (a failed earlier attempt created it),
        // so the process exits immediately complaining. Drop it and respawn with
        // --resume. Codex generates its own thread id per thread/start, so it
        // never collides this way.
        if (outcome.exited && !t.session_started && /already in use/i.test(outcome.err || '')) {
          this.updateTask(task.id, { session_started: 1 });
          t.session_started = 1;
          this.killSession(task.id);
          session = undefined;
          continue;
        }
        // Any process that emitted output established the on-disk session/thread;
        // a later (re)spawn must resume it, not recreate it. (A Codex thread's id
        // is persisted separately, from its thread/start reply, see
        // spawnAgentSession's onThreadId.)
        if (session.sawOutput && !t.session_started) {
          this.updateTask(task.id, { session_started: 1 });
          t.session_started = 1;
        }

        // Drain the signal file synchronously before classifying. The watcher
        // polls on an interval, so a terminal signal the agent wrote in the last
        // instant before the turn's `result` may not have been read yet —
        // without this flush we'd misread that as "no terminal signal" and fail
        // a turn whose submit_for_review is already sitting on disk.
        this.watcher.tick();

        // Signals were applied live by the watcher; classify how the turn ended.
        // sawTerminal is lifecycle-based, not result-based: applySignal may have
        // interrupted the turn (endTurnSoon) the instant a terminal signal
        // landed, so its `result` can carry an interrupt/error subtype on a
        // perfectly successful turn — that's expected, not a failure.
        const fresh = this.getTask(task.id);
        if (!fresh) return; // task was deleted mid-turn — nothing to classify
        // A side-question turn has no lifecycle change to read (it answers a
        // reviewer's question and leaves the task where it was), so it's
        // classified off its own terminal signal having landed instead.
        const sawTerminal =
          turn.reason === 'side_question'
            ? !!this.db.get(
                q.selectFrom('side_message').select((eb) => eb.lit(1).as('one'))
                  .where('turn_id', '=', turn.id).where('author', '=', 'agent'),
              )
            : ['AWAITING_REVIEW', 'CLARIFYING'].includes(fresh.lifecycle);
        // The driver classified the turn's own end (agent-session.ts): a usage
        // limit among the failure means BLOCKED-and-requeued, any other failure
        // means FAILED. No log re-read, no flush race.
        const rl = outcome.failure?.rateLimit ?? null;
        if (sawTerminal) {
          this.updateTurn(turn.id, { status: 'done', ended_at: now() });
          // The turn's terminal event has now been through onEvent/addUsage (the
          // sole source of a Claude turn's cost), so turn.cost_usd is final. The
          // questions/submission message was created earlier, the instant the
          // terminal signal landed, so patch this turn's cost into it now.
          this.finalizeTurnCost(task.id, turn.id);
        } else if (rl) {
          // Rate-limited (orchestrator.md §7): BLOCKED + auto-requeue. Keep the
          // turn 'queued' so the scheduler replays it once the limit clears.
          // Drop the session: the replay re-sends this same user message, which
          // would duplicate it in a still-live transcript — a fresh --resume
          // starts clean from the persisted history instead.
          this.killSession(task.id);
          this.updateTask(task.id, {
            run_state: 'blocked', blocked_until: rl.resetAt, error: rl.message,
          });
          this.updateTurn(turn.id, { status: 'queued', started_at: null });
          this.emit('task:blocked', { taskId: task.id, resetAt: rl.resetAt, message: rl.message });
        } else if (fresh.lifecycle === 'ABANDONED') {
          // The human abandoned the request mid-turn, and abandonTask stopped
          // the container out from under this process — the death is ours, not
          // the agent's, so this is not a failed turn. Requeue it exactly as the
          // rate-limit path does: Unabandon ticks the scheduler and it replays.
          this.killSession(task.id);
          this.updateTurn(turn.id, { status: 'queued', started_at: null });
        } else if (outcome.interrupted) {
          // The human ended this turn to hand the agent a message (sendMessage
          // with interrupt): a deliberate end, not a failure and not a turn
          // that stopped short, so no nudge. The message's own turn is already
          // queued, so the finally block's tick() starts it: in this same warm
          // session when the interrupt landed, or from a fresh --resume when
          // the agent ignored it and the SIGKILL backstop killed the process.
          if (outcome.exited) this.killSession(task.id);
          this.updateTurn(turn.id, { status: 'done', ended_at: now() });
          // No questions/submission message exists for this turn; the human
          // message that ended it carries its turn_id instead, and this puts
          // the turn's duration/cost on it for the timeline's activity card.
          this.finalizeTurnCost(task.id, turn.id);
        } else if (!outcome.exited && !outcome.failure && nudges < MAX_NUDGES) {
          // Turn ended cleanly but no terminal signal: the agent stopped short.
          // Nudge the same live session and re-classify (see the loop comment).
          nudges++;
          promptForStdin = turn.reason === 'side_question' ? SIDE_QUESTION_NUDGE : NUDGE_PROMPT;
          continue;
        } else {
          const why = outcome.exited
            ? `agent exit ${outcome.code}${outcome.err ? `: ${outcome.err.split('\n').slice(-3).join(' ')}` : ''}`
            : outcome.failure
              ? `agent error: ${outcome.failure.message}`
              : `no terminal signal${nudges ? ` (after ${nudges} nudge${nudges > 1 ? 's' : ''})` : ''}`;
          // Drop the session on failure: a retry replays this same prompt, and
          // a resumed --resume avoids re-sending it into a still-live transcript
          // (and recovers cleanly if the process itself is what wedged).
          this.killSession(task.id);
          this.failTurn(task.id, turn, why);
        }
        break;
      }
    } catch (e) {
      // Drop the session on an unexpected failure too, so the finally freezes
      // with `stop` (not `pause`) and a retry resumes cleanly — matches the
      // rate-limit/FAILED-classification paths above.
      this.killSession(task.id);
      const t = this.getTask(task.id);
      // Same as the ABANDONED branch above: an abandon that landed mid-turn is
      // not a failure of the turn, so it keeps its place in the queue.
      if (t?.lifecycle === 'ABANDONED') this.updateTurn(turn.id, { status: 'queued', started_at: null });
      else if (t) this.failTurn(task.id, turn, String(e));
    } finally {
      // Before the freeze below, so the capture script reads its EOF and exits
      // instead of staying frozen in the container until the next thaw.
      this.stopDisplayCapture(task.id);
      const fresh = this.getTask(task.id);
      if (fresh) {
        // don't clobber a 'blocked' run_state set by rate-limit classification.
        if (fresh.run_state === 'running') this.updateTask(task.id, { run_state: 'idle', phase: null });
        const t2 = this.requireTask(task.id);
        // Freeze the container between turns while idle/blocked (releases the
        // slot). How we freeze depends on whether the task's long-lived claude
        // process survived: if it did (the normal AWAITING_REVIEW/CLARIFYING
        // case), `podman pause` cgroup-freezes it in place so the NEXT turn
        // reuses the warm session (no --resume, no cache rebuild) — the whole
        // point of this design. If no live session remains (a crash, a rate
        // limit, or a FAILED turn, which all drop it), `podman stop` fully
        // freezes the container and the next turn resumes from disk. FAILED is
        // included deliberately: a failed task holds no slot and does nothing
        // until the human retries, so its container should be frozen, not left
        // running — otherwise an app shutdown pauses it and marks system_paused
        // (stop()), which the scheduler then treats as "don't start turns"
        // (nextQueuedTurn), silently stranding a subsequent retry turn 'queued'.
        // Skip it entirely while runTaskChecks has this same container thawed
        // for an in-flight CI run (submit_for_review kicks one off right
        // before this turn ends) — freezing mid-exec would hang the check
        // against a paused cgroup for the rest of its CHECK_TIMEOUT_MS. That
        // run's own finally block re-freezes once it's done. Skipped for the same
        // reason while a human's terminal or a live view holds this container
        // thawed (holdThaw): freezing would suspend their prompt or the window.
        if (
          (['AWAITING_REVIEW', 'CLARIFYING', 'FAILED'].includes(t2.lifecycle) || t2.run_state === 'blocked') &&
          t2.container &&
          !this._checksBusy?.has(task.id) &&
          !this._thawHolds?.has(task.id)
        ) {
          const live = this.liveSessions.get(task.id);
          if (live?.alive) await pause(t2.container).catch(() => {});
          else await stop(t2.container).catch(() => {});
        }
        // Start the idle clock: the turn has been handed back (successfully or
        // not), so from here the container is only being kept warm on spec.
        // Armed even where the freeze above was skipped or didn't apply — a
        // checks run, an attached terminal or a queued follow-up turn defers the
        // stop when the timer actually fires (containerInUse), which is what
        // keeps this to one arming point instead of one per owner.
        if (t2.container) this.scheduleContainerIdleStop(task.id);
        this.emitTask(task.id);
      }
      this.tick();
    }
  }

  // The one place the vendor union is taken apart to start a task's process:
  // reap any orphan from a hard crash, then spawn the CLI this task's account
  // runs and wrap it in its AgentSession. Claude Code is `claude -p
  // --input-format stream-json` driven over stdin, keyed on --session-id/--resume;
  // Codex is `codex app-server` driven over JSON-RPC, its thread started or
  // resumed inside the session. Each turn's user message rides stdin, never an
  // argv element, a prompt embedding an inline screenshot can run past the
  // kernel's argv size limit and fail the spawn with E2BIG, so `-i` keeps stdin
  // attached through podman exec.
  async spawnAgentSession(t: TaskRow, container: string): Promise<AgentSession> {
    const vendor = vendorOf(t);
    if (vendor === 'codex') {
      // A stray app-server from a hard crash would drive the container
      // unattended; there is only one per container, so reap it by name.
      await run(['exec', container, 'pkill', '-9', '-f', 'codex app-server']).catch(() => {});
      const credential = await this.codexCredentialForTask(t);
      const argv = [
        'exec', '-i',
        '-e', 'HOME=/workspace/.home',
        '-e', `CODEX_HOME=${CODEX_HOME}`,
        '-w', '/workspace/repo', container,
        ...inAgentNamespace(['codex', 'app-server']),
      ];
      return new CodexSession(spawnPodman(argv), {
        credential,
        // A started thread resumes by its own id (persisted onto session_id);
        // before the first thread/start there is none, so start fresh.
        resumeThreadId: t.session_started ? t.session_id : null,
        model: t.model || undefined,
        effort: t.effort || undefined,
        cwd: '/workspace/repo',
        onThreadId: (id) => {
          this.updateTask(t.id, { session_id: id, session_started: 1 });
          t.session_id = id;
          t.session_started = 1;
        },
      });
    }
    const account = this.claudeAccountForTask(t);
    if (!account) throw new Error('no Claude account configured; sign in under Configuration → Accounts');
    const refresh = async () => ({
      accessToken: await accessTokenFor(account, {
        onRefreshed: () => writeAccounts(this.config.accountsFile, this.accounts),
      }),
      expiresAt: account.expiresAt,
    });
    const credential = await refresh();
    // Claude: session_id is unique per task/container, so pkill matches only
    // this task's own orphan (exit 1 = nothing to kill, the normal case).
    await run(['exec', container, 'pkill', '-f', t.session_id]);
    for (let i = 0; i < 20 && (await run(['exec', container, 'pgrep', '-f', t.session_id])).code === 0; i++) {
      await sleep(TERMINAL_SIGNAL_GRACE_MS / 20);
    }
    await run(['exec', container, 'pkill', '-9', '-f', t.session_id]);
    const resume = !!t.session_started;
    const argv = [
      'exec', '-i', '-e', 'HOME=/workspace/.home',
      '-e', `CLAUDE_CODE_OAUTH_TOKEN=${credential.accessToken}`,
      '-w', '/workspace/repo', container,
      ...inAgentNamespace([
        'claude', '-p',
        ...(resume ? ['--resume', t.session_id] : ['--session-id', t.session_id]),
        ...claudeModelArgs(t.model, t.advisor),
        ...(t.effort ? ['--effort', t.effort] : []),
        '--input-format', 'stream-json',
        '--output-format', 'stream-json', '--verbose',
        '--dangerously-skip-permissions',
        '--mcp-config', '/opt/greenhouse-agent/mcp.json',
      ]),
    ];
    return new ClaudeSession(spawnPodman(argv), { ...credential, refresh });
  }

  // The Codex credential handed to a task's in-container app-server: the account's
  // access token (refreshed host-side first when near expiry), the ChatGPT
  // account id, and a `refresh` the server calls when the token is about to
  // expire mid-turn, which refreshes host-side too, so the refresh token never
  // enters the container (design/codex-support.md §4.3).
  async codexCredentialForTask(task: TaskRow): Promise<CodexCredential> {
    const account = this.codexAccountForTask(task);
    if (!account) throw new Error('no Codex account configured; sign in under Configuration → Accounts');
    const persist = (tokens: CodexTokens) => {
      Object.assign(account, {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accountId: tokens.accountId,
        planType: tokens.planType,
        expiresAt: tokens.expiresAt,
      });
      writeAccounts(this.config.accountsFile, this.accounts);
    };
    // codexAccessToken returns the stored tokens unchanged when they are still
    // valid, and calls persist() itself when it had to refresh.
    let tokens = await codexAccessToken(codexTokensOf(account), { onRefreshed: persist });
    return {
      accessToken: tokens.accessToken,
      accountId: tokens.accountId,
      planType: tokens.planType,
      refresh: async () => {
        tokens = await codexAccessToken({ ...tokens, expiresAt: 0 }, { onRefreshed: persist });
        return { accessToken: tokens.accessToken, accountId: tokens.accountId, planType: tokens.planType };
      },
    };
  }

  // Tell the in-container MCP server which turn is running, so it can reject a
  // tool that doesn't belong to it (mcp-contract.md §3). Written next to the
  // signal channel on the same bind mount, because that server is spawned once
  // with the long-lived agent process and driven across every turn, its env
  // is fixed at spawn time and can't say which turn is current.
  //
  // Best-effort: the gate is a courtesy that lets the agent correct itself
  // inside its turn, not the guarantee. The host enforces the same rule when
  // signals land (applySignal), so a missing file only costs the nicer error.
  writeTurnMode(task: TaskRow, turn: TurnRow) {
    try {
      const dir = path.join(task.workspace_dir, 'repo', '.agent');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'turn.json'),
        JSON.stringify({ turn_id: turn.id, reason: turn.reason }) + '\n',
      );
    } catch {
      /* not fatal — see above */
    }
  }

  // Record which model is driving this task, in two places:
  //
  //   - on the task row (`resolved_model`), because the row only carries the
  //     *alias* the human picked ('opus'), which says nothing about the version
  //     that actually ran and means something different six months later;
  //   - in `<repo>/.agent/model.json` beside the signal channel, where the
  //     sandbox's `prepare-commit-msg` hook reads it to credit the model as a
  //     co-author with its exact name (`Co-Authored-By: Claude Opus 5 <…>`).
  //
  // The id comes from Claude Code's own `system`/`init` stream event — the only
  // place the resolved version appears. That event fires when a `claude` process
  // is spawned, not once per turn, so this is recorded whenever one is seen; the
  // file is then read off the bind mount by every later turn of that process,
  // which runs the same model.
  //
  // Best effort on the file: not writing it only costs the trailer (the hook
  // leaves the message as the agent wrote it), never the turn.
  recordModelInfo(task: TaskRow, modelId: string) {
    if (!task) return;
    // The display name and the co-author address the trailer credits are the
    // vendor's: a Claude id parses to "Claude Opus 5" under noreply@anthropic.com,
    // a Codex id names its catalogue entry under noreply@openai.com. A model with
    // no name to give (an unrecognizable Claude id) leaves the message alone.
    const vendor = vendorOf(task);
    const name = vendor === 'codex' ? codexModelName(FALLBACK_CODEX_MODELS, modelId) : modelDisplayName(modelId);
    const email = vendor === 'codex' ? 'noreply@openai.com' : 'noreply@anthropic.com';
    if (!name) return;
    if (task.resolved_model !== modelId) {
      this.updateTask(task.id, { resolved_model: modelId });
      this.emitTask(task.id);
    }
    try {
      const dir = path.join(task.workspace_dir, 'repo', '.agent');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'model.json'), JSON.stringify({ id: modelId, name, email }) + '\n');
    } catch {
      /* not fatal — see above */
    }
  }

  // Drop this project's request index next to the signal channel, so the
  // in-container `find_requests` tool can search the project's *other* requests
  // (mcp-contract.md §4.7, src/request-index.ts). Written per turn for the same
  // reason turn.json is: the MCP server is spawned once with the long-lived
  // `claude` process, so anything it must read fresh has to arrive as a file on
  // the bind mount rather than as env.
  //
  // Off for this project (`request_query_enabled = 0`) means *no file*, which is
  // what the tool reports as "not enabled" — a stale snapshot from before the
  // human turned it off would otherwise keep answering queries.
  //
  // Best-effort: an unwritable/unbuildable index costs the agent a lookup, never
  // the turn.
  writeRequestIndex(task: TaskRow) {
    const file = path.join(task.workspace_dir, 'repo', '.agent', 'requests.json');
    try {
      const project = this.getProject(task.project_id);
      if (!project || !project.request_query_enabled) {
        fs.rmSync(file, { force: true });
        return;
      }
      // Only the columns buildRequestIndex reads (request-index.ts's
      // IndexInputTask), never `SELECT *`. This runs on every turn's start path,
      // and a whole-row select reads every request's text and payloads, most of
      // which the index never names.
      const tasks = this.db.all(
        q.selectFrom('task')
          .select([
            'id', 'title', 'request_text', 'base_branch', 'lifecycle', 'adopted_branch',
            'adopted_sha', 'adopted_base_sha', 'created_at', 'updated_at',
          ])
          .where('project_id', '=', task.project_id).orderBy('created_at', 'desc'),
      );
      const lastSubmission = (id: string) =>
        this.db.get(
          q.selectFrom('message').select('body')
            .where('task_id', '=', id).where('kind', '=', 'submission')
            .orderBy('created_at', 'desc').limit(1),
        );
      const index = buildRequestIndex({
        tasks,
        projectId: task.project_id,
        selfId: task.id,
        summaryFor: (id: string) => lastSubmission(id)?.body || '',
        commitsInRange: this.baseCommitRanger(task),
      });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(index) + '\n');
    } catch {
      /* not fatal — see above */
    }
  }

  // The title bar's search box (app TitleBarSearch.tsx): the requests whose
  // title and messages match `query`, best first (src/request-search.ts says
  // how), in one project or, with `projectId` null, in all of them.
  //
  // Preparing a request's messages for matching (building the set of their
  // words) costs about twice what the matching itself does, and a search runs
  // on every keystroke, so the prepared text is kept per request. Message bodies are never edited once written and messages are
  // never deleted on their own, so the number of a request's messages tells
  // whether its entry is current, and the query that counts them reads no
  // bodies.
  searchRequests({ query, projectId }: { query: string; projectId: string | null }): SearchResult[] {
    let tasks = q.selectFrom('task')
      .select((eb) => [
        'task.id', 'task.title', 'task.updated_at',
        eb.selectFrom('message').select((m) => m.fn.countAll<number>().as('n'))
          .whereRef('message.task_id', '=', 'task.id').where('message.body', '!=', '').as('count'),
      ]);
    if (projectId) tasks = tasks.where('task.project_id', '=', projectId);
    const rows = this.db.all(tasks) as { id: string; title: string; updated_at: number; count: number }[];
    const stale = rows.filter((r) => this.searchTexts.get(r.id)?.count !== r.count).map((r) => r.id);
    if (stale.length) {
      const bodies = new Map<string, string[]>(stale.map((id) => [id, []]));
      for (const m of this.db.all(
        q.selectFrom('message').select(['task_id', 'body'])
          .where('task_id', 'in', stale).where('body', '!=', '').orderBy('created_at'),
      )) bodies.get(m.task_id)!.push(m.body);
      for (const [id, list] of bodies) {
        this.searchTexts.set(id, { count: list.length, messages: prepareMessages(list) });
      }
    }
    // A search across every project sees every request, so it is where the
    // entries of deleted requests are dropped.
    if (!projectId && this.searchTexts.size > rows.length) {
      const live = new Set(rows.map((r) => r.id));
      for (const id of this.searchTexts.keys()) if (!live.has(id)) this.searchTexts.delete(id);
    }
    return rankRequests(query, rows.map((r) => ({ ...r, messages: this.searchTexts.get(r.id)!.messages })));
  }


  // The base branch's FIRST-PARENT commits, newest first, plus the positions to
  // slice it by — from ONE `git log` of the host repo rather than a `rev-list`
  // per request. Merge-to-base always fast-forwards (git.ts's mergeToBase), so a
  // request that landed that way *is* a contiguous slice of this line, between
  // the base it was merged onto (adopted_base_sha) and the tip it left behind
  // (adopted_sha) — which is what turns "which request produced this commit?"
  // into an answerable question for the commits in between, not just for the two
  // or three shas each request records.
  //
  // First-parent deliberately, rather than the whole DAG: it is the only walk
  // where slicing between two points can't attribute someone else's commit to a
  // request. The cost is that a request integrated as a real merge commit (Adopt,
  // then a merge by hand) reports only its recorded tip, since its own commits
  // sit off this line — a missing answer rather than a wrong one.
  //
  // Memoized per (repo, branch) and revalidated against the branch's current tip
  // — a ref lookup per call, a fresh walk only when the branch has moved.
  // `pos7` is the same order keyed by 7-char prefix, since an abbreviated sha is
  // how a commit is written in prose (see resolveRequestRefs).
  baseCommitIndex(hostRepo: string, base: string) {
    const tip = resolveBaseSha(hostRepo, base);
    if (!tip) return null;
    const key = `${hostRepo}\u001f${base}`;
    if (!this.baseCommitIndexes) this.baseCommitIndexes = new Map();
    const cached = this.baseCommitIndexes.get(key);
    if (cached?.tip === tip) return cached;
    const out = git(hostRepo, ['log', '--format=%H', '--first-parent', tip]).out || '';
    const order = out.split('\n').filter(Boolean);
    const index = {
      tip,
      order,
      pos: new Map(order.map((s, i) => [s, i])),
      pos7: new Map(order.map((s) => [s.slice(0, 7), s])),
    };
    this.baseCommitIndexes.set(key, index);
    return index;
  }

  // `(baseSha, tipSha) -> [shas]` over that history, or null when either end
  // isn't on the branch (a request adopted to a side branch, or merged back when
  // the base was some other branch) — request-index.ts then falls back to the
  // recorded tip.
  baseCommitRanger(task: TaskRow): ((from: string | null, to: string) => string[]) | undefined {
    const index = this.baseCommitIndex(this.hostRepoDir(task), task.base_branch);
    if (!index) return undefined;
    return (baseSha: string | null, tipSha: string) => {
      const a = index.pos.get(tipSha);
      const b = baseSha == null ? undefined : index.pos.get(baseSha);
      return a === undefined || b === undefined || b < a ? [] : index.order.slice(a, b);
    };
  }

  // Resolve the request references in a message — the request ids and
  // abbreviated commit shas an agent writes in prose once it can look other
  // requests up (mcp-contract.md §4.7/§7) — into the card the renderer turns into
  // a link with a hover peek (markdown.tsx). Batched: one call per rendered
  // message, `{token: card}` for the tokens that resolve and nothing for the rest,
  // which stay plain text.
  //
  // Deliberately NOT project-scoped: both kinds of token are unique across the
  // install, so resolving globally means every surface that renders Markdown gets
  // references without a project threaded through it.
  //
  // Three ways a token resolves, cheapest first:
  //   1. a request id (by prefix) — what find_requests hands the agent;
  //   2. a request's own recorded tip: its integrated sha, or its branch head;
  //   3. any other commit on a base branch, by finding the request whose merged
  //      range covers it — which is what makes a sha pasted out of `git log`
  //      resolve, not just the one commit a request happened to end at.
  resolveRequestRefs(tokens: string[]) {
    const out: any = {};
    const want = [
      ...new Set(
        (Array.isArray(tokens) ? tokens : [])
          .map((t) => String(t || '').trim().toLowerCase())
          .filter((t) => /^[0-9a-f]{4,40}$/.test(t)),
      ),
    ].slice(0, REQUEST_REF_MAX);
    if (!want.length) return out;
    // ONE narrow read of the three columns a token can match on, however many
    // tokens there are, matched in memory from there. A `WHERE id LIKE ?` per
    // token instead means re-scanning the table — whose widest column is the
    // request text with the human's pasted screenshots inline — once per token:
    // 50ms a token measured against a real 47 MB database, against ~2ms for this
    // whole read. A DRAFT has never been sent to an agent and has no work behind
    // it, so it is no more referenceable than it is findable (request-index.ts).
    const rows = this.db.all(
      q.selectFrom('task').select(['id', 'adopted_sha', 'head_commit'])
        .where('lifecycle', '!=', 'DRAFT'),
    );
    const unresolved = [];
    for (const token of want) {
      const ids = rows.filter((r) => r.id.startsWith(token));
      if (ids.length === 1) {
        out[token] = this.requestRefCard(ids[0].id, { matched: 'id' });
        continue;
      }
      // Below 7 chars a "sha" is too short to be one in prose (git's own default
      // abbreviation is 7), and matching it would resolve half the history.
      if (token.length < 7) continue;
      const tips = rows.filter(
        (r) => r.adopted_sha?.startsWith(token) || r.head_commit?.startsWith(token),
      );
      if (tips.length === 1) {
        const tip = [tips[0].adopted_sha, tips[0].head_commit].find((s) => s?.startsWith(token));
        out[token] = this.requestRefCard(tips[0].id, { matched: 'commit', commit: tip ?? undefined });
        continue;
      }
      if (!tips.length) unresolved.push(token);
    }
    for (const [token, hit] of Object.entries<any>(this.requestsForCommits(unresolved))) {
      out[token] = this.requestRefCard(hit.taskId, { matched: 'commit', commit: hit.commit });
    }
    return out;
  }

  // Which request each of these commits belongs to, for commits that aren't any
  // request's recorded tip: locate one on a base branch (baseCommitIndex) and
  // take the request whose merged range covers that position. Returns
  // `{prefix: {taskId, commit}}` for the ones that land somewhere.
  //
  // Batched over the whole set rather than called per commit, because every
  // (repo, branch) pair costs a `git rev-parse` to revalidate its cached walk —
  // per commit that turned a message full of shas into a subprocess per sha
  // (measured 1.5s for 32 of them; this is one round of git for all of them).
  requestsForCommits(prefixes: string[]) {
    const found: any = {};
    if (!prefixes.length) return found;
    const branches = this.db.all(
      q.selectFrom('task').select(['host_gitdir', 'base_branch']).distinct()
        .where('adopted_sha', 'is not', null).where('adopted_base_sha', 'is not', null),
    );
    for (const b of branches) {
      // A project whose repo has since been moved or removed can't be walked —
      // resolveHostRepoDir throws for it. That's one project's references going
      // unresolved (plain text), not every message in the app failing to render.
      let index = null;
      try {
        index = this.baseCommitIndex(resolveHostRepoDir(b.host_gitdir), b.base_branch);
      } catch {
        continue;
      }
      if (!index) continue;
      const candidates = this.db.all(
        q.selectFrom('task').select(['id', 'adopted_sha', 'adopted_base_sha'])
          .where('host_gitdir', '=', b.host_gitdir).where('base_branch', '=', b.base_branch)
          .where('adopted_sha', 'is not', null).where('adopted_base_sha', 'is not', null),
      );
      for (const prefix of prefixes) {
        if (found[prefix]) continue;
        const commit = index.pos7.get(prefix.slice(0, 7));
        if (!commit || !commit.startsWith(prefix)) continue;
        const at = index.pos.get(commit);
        for (const row of candidates) {
          const from = index.pos.get(row.adopted_sha);
          const to = index.pos.get(row.adopted_base_sha);
          if (from === undefined || to === undefined) continue;
          if (at >= from && at < to) {
            found[prefix] = { taskId: row.id, commit };
            break;
          }
        }
      }
    }
    return found;
  }

  // What a reference renders as: enough to identify the request at a glance
  // (title, where it got to, when) plus a couple of lines of the ask itself, in
  // the human's own words — the request text, screenshots stripped, since a
  // hovercard is a reminder of which request this was, not a summary of it.
  //
  // Read by id, and by column: request_text is the widest column in the table,
  // and this is the one row that actually needs it (see resolveRequestRefs).
  // How the reference was resolved, which is what the card says under the title.
  requestRefCard(taskId: string, extra: { matched: 'id' | 'commit'; commit?: string }) {
    const task = this.db.get(
      q.selectFrom('task')
        .select([
          'id', 'title', 'lifecycle', 'base_branch', 'adopted_branch', 'project_id',
          'request_text', 'created_at', 'updated_at',
        ])
        .where('id', '=', taskId),
    );
    if (!task) return null;
    return {
      id: task.id,
      title: task.title,
      status: task.lifecycle,
      base: task.base_branch,
      branch: task.adopted_branch || null,
      project: task.project_id,
      created: task.created_at,
      updated: task.updated_at,
      excerpt: excerpt(task.request_text, REQUEST_REF_EXCERPT_CHARS),
      ...extra,
    };
  }

  // The reason of the turn currently executing for this task, or null. Used to
  // reject a terminal signal that doesn't belong to the running turn.
  runningTurnReason(taskId: string) {
    const t = this.db.get(
      q.selectFrom('turn').select('reason')
        .where('task_id', '=', taskId).where('status', '=', 'running')
        .orderBy('started_at', 'desc').limit(1),
    );
    return t ? t.reason : null;
  }

  // Mark a turn failed. Normally that fails the whole request (FAILED, waiting
  // on a human retry) — but a `side_question` turn never touched the branch, so
  // it must not drag the request out of AWAITING_REVIEW with it: report the
  // failure into that chat instead and leave the task exactly where it was.
  //
  // A turn whose task is being deleted fails no request either: the process died
  // because deleteTask killed it, and the row it would mark FAILED is about to be
  // erased — so nothing may touch the task (see `this.deleting`).
  failTurn(taskId: string, turn: Pick<TurnRow, 'id' | 'reason'>, why: string) {
    this.updateTurn(turn.id, { status: 'failed', ended_at: now() });
    if (this.deleting.has(taskId)) return;
    if (turn.reason === 'side_question') {
      const q = this.sideQuestionForTurn(turn);
      if (q) this.addSideMessage(taskId, q.id, 'agent', `I couldn't answer that — ${why}`, turn.id);
      return;
    }
    this.updateTask(taskId, {
      lifecycle: 'FAILED', error: why, is_waiting_on_user: 0, updated_at: now(), unread: 1, // turn-take: ai -> human
    });
  }

  // Kill and forget a task's long-lived claude process. The next turn spawns a
  // fresh one and resumes from the on-disk session (--resume). Used wherever the
  // warm session can't be safely reused: a failed/rate-limited turn (a retry
  // would re-send the same message into a still-live transcript), or teardown.
  killSession(taskId: string) {
    const s = this.liveSessions.get(taskId);
    if (s) s.kill('SIGKILL');
    this.liveSessions.delete(taskId);
  }

  // A terminal signal (ask_human/submit_for_review) ends the turn. A well-behaved
  // agent stops right after the tool call, so the turn's `result` arrives on its
  // own and this is never needed. Otherwise, after a short grace, interrupt the
  // current turn without killing the long-lived process (so its warm cache
  // survives for the next turn); a SIGKILL backstop bounds a runaway agent that
  // ignores the interrupt (dropping the session — the next turn resumes). No-op
  // if no turn is in flight. See ClaudeSession.scheduleTurnEnd.
  endTurnSoon(taskId: string) {
    const s = this.liveSessions.get(taskId);
    if (s?.alive) s.scheduleTurnEnd(TERMINAL_SIGNAL_GRACE_MS);
  }


  // Can this loopback port be bound right now? The pool below only bars our
  // own allocators from each other — the host is free to have handed any port
  // in the range to something else entirely (a dev server, a second Greenhouse
  // install, an orphaned container), and `podman run -p` on such a port fails.
  // A bind test is the same answer podman's forwarder will get, so an occupied
  // port is skipped at reservation time instead of discovered at run time.
  hostPortFree(port: number) {
    return new Promise<boolean>((resolve) => {
      const srv = net.createServer();
      srv.unref();
      srv.once('error', () => resolve(false));
      srv.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
        srv.close(() => resolve(true));
      });
    });
  }

  // The host-port pool itself, one row per reservation (db.ts's `host_port`).
  // Everything that publishes a container port to the host allocates from here —
  // one port per launched Live Revision or live demo — so that two of them can
  // never land on each other. It stayed a pool rather than becoming a counter
  // when task containers stopped publishing a block of their own: a reservation
  // is keyed by the thing that holds it rather than by a task, which is what lets
  // a demo (keyed by its archive) and a revision (keyed by project and commit)
  // share one range without either being able to see the other (spike §4.1).
  //
  // Idempotent per owner: an owner that already holds a wide-enough block keeps
  // it, so a recreated container re-binds the exact same host ports. A held
  // block narrower than what the owner now asks for is released and reallocated
  // instead, because publishing `count` ports from its base would spill into the
  // neighbouring block.
  async reserveHostPorts(ownerKey: string, count: number) {
    for (;;) {
      const held = this.db.get(
        q.selectFrom('host_port').select(['port', 'count']).where('owner_key', '=', ownerKey),
      );
      if (held && held.count >= count) return held.port;
      if (held) this.releaseHostPorts(ownerKey);
      const used = this.db.all(q.selectFrom('host_port').select(['port', 'count']));
      // A candidate collides if its [port, port+count) window touches a reserved
      // one's — robust for blocks of different widths sharing the range.
      const collides = (p: number) => used.some((u) => p < u.port + u.count && u.port < p + count);
      let port = this.config.hostPreviewPortBase;
      scan: for (;;) {
        if (port + count > 65536) {
          throw new Error(
            `no free block of ${count} host ports between ${this.config.hostPreviewPortBase} and 65535 — ` +
            `every candidate is reserved or already bound on this host`,
          );
        }
        if (collides(port)) {
          port++;
          continue;
        }
        for (let p = port; p < port + count; p++) {
          if (!(await this.hostPortFree(p))) {
            port = p + 1;
            continue scan;
          }
        }
        break;
      }
      try {
        this.db.run(
          q.insertInto('host_port').values({
            port, count, owner_key: ownerKey, created_at: now(),
          }),
        );
      } catch {
        // The port column is the table's primary key, and another allocation
        // slipped in between our scan and this insert — a concurrent one in
        // this process (the bind probes above await) or another orchestrator
        // process on the same DB. Its row is in `used` on the next pass, so
        // rescan rather than fail the launch.
        continue;
      }
      return port;
    }
  }

  // Release one owner's block, or (with no key) every block.
  releaseHostPorts(ownerKey: string | null = null) {
    if (ownerKey == null) {
      this.db.run(q.deleteFrom('host_port'));
      return;
    }
    this.db.run(q.deleteFrom('host_port').where('owner_key', '=', ownerKey));
  }

  // Answers the container's name, which is what every caller actually wants —
  // the row's own column is null until this has run once.
  // A first spawn that died mid-setup — the container stopped or killed while
  // entrypoint.sh was still cloning (a failed turn's freeze, an app quit, a
  // host reboot) — leaves a partial clone on the /workspace bind mount: `.git`
  // exists (git clone creates it up front), but nothing is checked out, HEAD is
  // unborn, and the task branch was never created. entrypoint.sh's resume
  // branch keeps whatever has a `.git`, so every restart of the container would
  // resume that corpse and run the agent in an empty tree on no branch. Detect
  // exactly that shape and remove it, so the next start takes the first-spawn
  // path and clones afresh.
  //
  // Eligibility is deliberately double-locked: the task branch missing AND the
  // signal file missing. entrypoint.sh creates `.agent/signals.jsonl` as its
  // last setup step, so a clone with either marker finished setup once and may
  // hold agent work — never remove those. Only called from ensureContainer's
  // about-to-create / about-to-`start` paths, where no container process is
  // using the mount.
  resetAbortedClone(task: TaskRow) {
    const repoDir = this.cloneRepoDir(task);
    if (!fs.existsSync(path.join(repoDir, '.git'))) return;
    if (git(repoDir, ['rev-parse', '--verify', '--quiet', `refs/heads/task/${task.id}`]).code === 0) return;
    if (fs.existsSync(path.join(repoDir, '.agent', 'signals.jsonl'))) return;
    fs.rmSync(repoDir, { recursive: true, force: true });
    // The watcher's in-memory tail offset described the file just removed;
    // dropping the registration makes ensureContainer's re-watch (right after
    // the container is up) recompute it against the redone spawn's fresh file.
    this.watcher.unwatch(task.id);
  }

  // Every container this install has running or paused right now, each
  // attributed to the request or project it belongs to, for the title bar's
  // overview. Which container is what comes from the labels every one of them is
  // created with (src/containers.ts); the only thing read here that a label
  // cannot answer is a request's current title, which the task row holds.
  //
  // Paused counts as running because a request between turns is frozen rather
  // than stopped. The exception to reading labels is an agent container created
  // before this install labelled anything: the task table's `container` column
  // holds the name ensureContainer really used, so those are matched by name
  // until their request ends and are then labelled like everything else.
  async listContainers(): Promise<RunningContainer[]> {
    const tasks = this.db.all(q.selectFrom('task').select(['id', 'title', 'container', 'project_id']));
    const byName = new Map(tasks.filter((t) => t.container).map((t) => [t.container as string, t]));
    const byId = new Map(tasks.map((t) => [t.id, t]));

    const rows = await listRunningContainers((name) => {
      const task = byName.get(name);
      return task ? { kind: 'agent', taskId: task.id, projectId: task.project_id } : null;
    });
    return rows.map((c) => {
      const task = c.taskId ? byId.get(c.taskId) : undefined;
      if (task) return { ...c, label: task.title || task.id };
      return { ...c, label: c.detail ?? null };
    });
  }

  async ensureContainer(task: TaskRow, { recreate = false }: { recreate?: boolean } = {}): Promise<string> {
    const name = task.container || `greenhouse-${task.id}`;
    if (recreate && task.container) {
      // Tear the existing (unstartable) container down so the create branch
      // below rebuilds it fresh under the SAME name and /workspace bind mount:
      // the clone + Claude session live on that mount, not in the container, so
      // nothing the agent produced is lost (the reconstruct-from-the-mount
      // property reconcile() relies on). Used to recover a frozen container that
      // can no longer thaw — podman can leave one that was paused when the
      // machine went down marked "paused" with a dead freezer cgroup.
      await rm(name).catch(() => {});
    }
    if (task.container && !recreate) {
      this.updateTask(task.id, { phase: 'launching' });
      this.emitTask(task.id);
      // Thaw. Between turns a task with a live session is `podman pause`d (frozen
      // in place, keeping its claude process warm) rather than `podman stop`ped,
      // so unpause takes precedence — a paused container reports Running=true, so
      // the plain start() check below would skip it and leave the cgroup frozen.
      if (await isPaused(name)) await unpause(name);
      else if (!(await isRunning(name))) {
        // The entrypoint re-runs on `start`, and its resume-vs-first-spawn
        // decision is "is there a .git" — clear a clone that a killed first
        // spawn left half-made first, so it clones afresh instead of resuming
        // the corpse. (A paused container skips this on purpose: its clone may
        // be mid-flight, and unpausing lets it finish.)
        this.resetAbortedClone(task);
        await this.ensureContextStaging(task);
        await run(['start', name]);
      }
      // If the thaw didn't produce a running container, rebuild it from scratch.
      // A container frozen before an app restart or a host reboot can be
      // impossible to thaw: podman can leave a container that was `pause`d when
      // the machine went down marked "paused" but with a dead freezer cgroup, so
      // `unpause` fails and `start` refuses ("cannot start a paused container").
      // Left as-is, the turn dies in the clone-wait loop below with an opaque
      // "container exited during setup" whose surfaced logs are the stale
      // first-spawn clone — exactly the failure a submitted-after-restart review
      // hits. The clone + Claude session live on the /workspace bind mount, not
      // in the container, so recreating under the same name loses nothing (same
      // reconstruct-from-the-mount recovery the explicit recreate path relies on)
      // and the re-run entrypoint takes its resume branch against the existing
      // clone. Recurses once: the recreate call skips this branch entirely.
      if (!(await isRunning(name))) {
        return this.ensureContainer(task, { recreate: true });
      }
      // Re-apply the CPU and memory allowances, so editing them in
      // Configuration reaches the next turn of a task whose container already
      // exists instead of waiting for that container to be recreated.
      // Best-effort: a host whose cgroup setup declines a quota keeps running
      // the turn on whatever it has, which is the same thing `run` does with
      // the flags there.
      await run(['update', ...this.agentLimitArgs(), name]).catch(() => {});
    } else {
      const vendor = vendorOf(task);
      // Check authentication before building. Access tokens are supplied when
      // the CLI process starts, after any lengthy image build has finished.
      const token = vendor === 'codex' ? '' : this.tokenForTask(task);
      if (vendor === 'codex') {
        if (!this.codexAccountForTask(task)) {
          throw new Error('no Codex account configured; sign in under Configuration → Accounts');
        }
      } else if (!token) {
        throw new Error('no agent signed in; add an account under Configuration → Accounts');
      }
      // Both builds below narrate themselves into the request while the human
      // waits on them: `podman build`'s own output streams to the conversation as
      // `task:image_build` snapshots, under the "Building podman container…" the
      // activity box is already showing (appendImageBuildLog). Cleared in the
      // `finally`, so the box goes away with the build — including when a broken
      // `.greenhouse/Containerfile` ends the turn here.
      const onLog = (line: string) => this.appendImageBuildLog(task.id, line);
      // The base image for this task's vendor, built from the Containerfile's
      // `claude`/`codex` stage; the project's derived image is built FROM it.
      // With the agent desktop on, its `-desktop` variant (wantsDesktop).
      const desktop = this.wantsDesktop();
      const baseImage = desktop ? `${this.agentImage(vendor)}-desktop` : this.agentImage(vendor);
      let image = baseImage;
      const hostRepoDir = this.hostRepoDir(task);
      try {
        // Rebuild the sandbox image first if its sources (Containerfile, hooks,
        // stub MCP server, ...) changed since it was last built, so a new task
        // never runs against a stale image. Skipped when imageDir doesn't point
        // at a real Containerfile (e.g. a packaged deployment that pre-builds
        // the image and doesn't ship sandbox/ alongside the orchestrator).
        // The agent pin must always come from settings here (not from a
        // default): it goes into the build as the CLI's version build-arg, so
        // passing a stale one would reinstall the CLI back onto the older
        // version, undoing whatever an earlier Update click pinned. This is also
        // the path that resolves the very first pin, so a fresh install records
        // which CLI its first image was built with.
        if (this.config.imageDir && fs.existsSync(path.join(this.config.imageDir, 'Containerfile'))) {
          this.updateTask(task.id, { phase: 'building_image' });
          this.emitTask(task.id);
          await ensureImage(baseImage, this.config.imageDir, {
            target: vendor,
            claudeVersion: vendor === 'claude' ? await this.claudeCodeVersion() : '',
            codexVersion: vendor === 'codex' ? await this.codexVersion() : '',
            desktop,
            onLog,
          });
        }

        // Projects can pre-install their own packages on top of the shared base
        // image via a `.greenhouse/Containerfile` — read from the BASE branch tip
        // only (git.ts's readProjectContainerfile), never the task branch, so the
        // agent can't alter its own sandbox without a human merging the change
        // into base first, or from the project's developer-local overlay, which
        // replaces the committed one outright (project-config.ts) and is likewise
        // nothing the agent can reach. Falls back to the plain base image when
        // neither has one.
        // Alongside it goes the repo's own dependency manifests (same ref, same
        // reason), so that Containerfile can pre-install the project's
        // dependencies — and so podman rebuilds that install step when one of
        // those manifests is edited, and not on every commit.
        const overlayDir = this.projectConfigOverlayDir(task.project_id);
        const projectContainerfile = readProjectContainerfile(hostRepoDir, task.base_branch, overlayDir);
        if (projectContainerfile) {
          validateProjectContainerfile(projectContainerfile);
          this.updateTask(task.id, { phase: 'building_image' });
          this.emitTask(task.id);
          image = await ensureProjectImage(
            baseImage,
            projectContainerfile,
            readProjectDepManifests(hostRepoDir, task.base_branch),
            // Names the image; the base is in the key so a project worked by both
            // vendors keeps a derived image per vendor rather than the two
            // colliding on one tag.
            `${baseImage} ${task.project_id} ${hostRepoDir} ${task.base_branch}`,
            { onLog },
          );
        }
      } finally {
        this.resetImageBuildLog(task.id);
      }

      this.updateTask(task.id, { phase: 'launching' });
      this.emitTask(task.id);
      // Same reasoning as the `start` path above: this create is what runs the
      // entrypoint next, so a half-made clone from a killed first spawn has to
      // go now — which also makes the fetch below see it as the first spawn it
      // is about to redo.
      this.resetAbortedClone(task);
      // First spawn only: entrypoint.sh is about to clone the host repo and
      // fork the task branch off BASE_BRANCH (or TIP). It resolves both against
      // the copy of the host repo's refs the clone takes, so a base like
      // `origin/main` would start the request at whatever the human last
      // fetched, which can be days behind what origin/main actually points at.
      // Fetching those remotes into the host repo now is what the clone then
      // copies. Recreating an existing container skips this: that clone exists
      // on the mount already and its branch was forked when it was made, so the
      // fetch would only add a network wait to a recovery path (the review's
      // Refresh is what moves an already-forked task's base forward).
      if (!fs.existsSync(path.join(this.cloneRepoDir(task), '.git'))) {
        fetchRemotesFor(hostRepoDir, [task.base_branch, task.tip]);
      }
      fs.mkdirSync(task.workspace_dir, { recursive: true });
      // The nested dockerd's data root, in the workspace instead of the
      // container's writable layer. On a host-filesystem directory the
      // entrypoint can run dockerd with overlay2, which stores each image layer
      // once where vfs stored a full copy per layer, and the docker data is
      // then part of the workspace: `du` counts it, rmWorkspace removes it with
      // the request, and `podman rm` no longer has to delete it
      // (design/container-sandbox.md §5). Created here rather than left
      // to podman so the directory is the host user's from the start.
      const dockerRoot = path.join(task.workspace_dir, 'docker');
      fs.mkdirSync(dockerRoot, { recursive: true });
      const envFile = path.join(task.workspace_dir, 'agent.env');
      // Neither CLI stores credentials in the container configuration. Each
      // process receives fresh access tokens when it starts.
      fs.writeFileSync(envFile, '', { mode: 0o600 });
      // Codex keeps its state under $CODEX_HOME on the bind mount (so a thread
      // survives a container recreation the way a Claude session does), and reads
      // its per-task config.toml, sandbox off, the greenhouse-agent MCP server,
      // the exact model credited, from there. Written host-side into the mount
      // before the container starts (codex-config.ts); the entrypoint points
      // CODEX_HOME at it, and spawnAgentSession's exec does too.
      if (vendor === 'codex') {
        const codexHome = codexHomeOnHost(task.workspace_dir);
        fs.mkdirSync(codexHome, { recursive: true });
        fs.writeFileSync(path.join(codexHome, 'config.toml'), renderCodexConfig({ taskId: task.id }));
      }
      // Extra read-only context directories under /context/<name>, through the
      // staging directory (context-mounts.ts), so that more can be added while
      // the container runs.
      const ctxMounts = ['-v', `${await this.ensureContextStaging(task)}:/context:ro,rslave`];
      // Developer-local Claude Code auto-memory (design/configuration.md §5/§7
      // Phase 1), gated per-project. HOME (/workspace/.home) and the clone's
      // path (/workspace/repo) are both fixed for every task, so Claude Code's
      // own default auto-memory directory for this repo is always the same
      // path — bind-mounting our persistent per-project dir directly over it
      // means tasks read/write it with no settings/env overlay of our own.
      // Disabled projects instead get Claude Code's own kill switch, so a
      // disabled project never even writes to the (ephemeral, per-task) default
      // location. Baked in at `run` time like ctxMounts — toggling the project
      // setting takes effect on this task's NEXT container (re)creation, same
      // as a context-dir change.
      //
      // memory/ is the ONLY thing under projectsDir that is ever mounted. In
      // particular the developer-local `.greenhouse/` overlay next to it
      // (projectConfigOverlayDir) must never be: the base-tip gating above only
      // means anything while the agent can't write the config that cuts its own
      // sandbox, and an unmounted host directory the human edits in the app is
      // exactly that.
      // For Claude the store mounts over Claude Code's own auto-memory path, so
      // its memory feature reads and writes it with no overlay of ours; for
      // Codex it mounts at a neutral path the prompt names instead
      // (prompts/subprompts/memories.njk), since Codex has no such path and its
      // own memories feature is left off (design/codex-support.md §4.11). One
      // shared per-project store either way. Disabled: Claude gets its kill
      // switch so nothing writes the ephemeral default; Codex has nothing to
      // disable.
      const MEMORY_MOUNT_DEST =
        vendor === 'codex' ? CODEX_MEMORY_DIR : '/workspace/.home/.claude/projects/-workspace-repo/memory';
      const project = this.getProject(task.project_id);
      const memoryMounts: string[] = [];
      const memoryEnv: string[] = [];
      if (project?.memories_enabled) {
        const memDir = this.projectMemoryDir(task.project_id);
        fs.mkdirSync(memDir, { recursive: true });
        memoryMounts.push('-v', `${memDir}:${MEMORY_MOUNT_DEST}:rw`);
      } else if (vendor === 'claude') {
        // Claude Code's own kill switch, so a memories-off project never writes
        // the ephemeral per-task default. A task whose vendor row is unset is a
        // Claude task (vendorOf maps null to claude), so it gets this too. Codex
        // has no auto-memory to disable.
        memoryEnv.push('-e', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY=1');
      }
      // Every task runs Docker-in-Docker: container-root (no keep-id, so
      // host-user ↔ container-root), --privileged (confined to our rootless
      // userns, NOT host root), with dockerd started by the entrypoint.
      // GREENHOUSE_AGENT_NS has the entrypoint run the agent's side of the
      // container, dockerd included, in a nested user namespace, without which
      // --privileged lets the agent remount the read-only mounts writable
      // (agent-namespace.ts). IS_SANDBOX lets Claude run
      // --dangerously-skip-permissions as root.
      const isolation = ['--privileged', '-e', 'DOCKER=1', '-e', 'GREENHOUSE_AGENT_NS=1', '-e', 'IS_SANDBOX=1'];
      // Podman's default /dev/shm is 64MB, which is where a headless Chromium
      // dies rather than degrades: an agent running this repo's own
      // `app/scripts/screenshot.sh` (or anything else driving the Playwright the
      // base image ships) gets a renderer killed with SIGTRAP —
      // "Check failed: . : No space left on device" out of Chromium's font data
      // service — instead of a picture. Chromium's own docs name the same 64MB
      // container default as the cause. Nothing is preallocated by this: tmpfs
      // only occupies what is written to it.
      const shm = ['--shm-size', '1g'];
      // The human's CPU and memory allowances for an agent (Configuration →
      // Agent settings), as a cgroup cpu.max quota and memory.max limit.
      // Everything the agent starts inside the container, its own nested podman
      // included, sits in this cgroup's subtree, so the allowances cover the
      // whole task rather than just the claude process.
      const limits = this.agentLimitArgs();
      // The GPUs the human passed through (Configuration → Agent settings). A
      // privileged container already sees the host's device nodes, so what this
      // adds for an agent is the CDI case: `nvidia.com/gpu=all` mounts the driver
      // libraries alongside the nodes, which is what a CUDA program needs.
      const gpuDevices = this.gpuDeviceArgs();
      // Bind-mount the MCP-server source (server.js + mcp.json) read-only into the
      // container at /opt/greenhouse-agent, rather than baking it into the image —
      // an edited MCP contract reaches the next container with no image rebuild
      // and no image-cache to get wrong. (It used to be COPYd into the image, but
      // freshening that copy rode a two-level content-hash cache of our own —
      // since deleted in favour of podman's — which silently failed to invalidate
      // and shipped agents a stale contract, e.g. still advertising the removed
      // `sandbox-file:` attachment scheme.) Read-only: an
      // agent must never be able to rewrite its own MCP server (the signal channel
      // it legitimately writes lives under /workspace, not here). Mounted from
      // mcpServerDir()'s process-lifetime snapshot rather than imageDir/mcp-server
      // directly — see that method's comment for why.
      const mcpSrc = this.mcpServerDir();
      // Commit identity: author as the host repo's own git user from the start
      // (github-integration-spike.md §1) so nothing has to be re-authored on the
      // way back into the host repo. Passed as git's own GIT_AUTHOR_*/
      // GIT_COMMITTER_* vars (author == committer). Falls back to the agent
      // identity when the host repo has no user configured (entrypoint.sh mirrors
      // this default).
      const hostAuthor = hostGitAuthor(hostRepoDir);
      const gitName = hostAuthor?.name || this.config.agentName;
      const gitEmail = hostAuthor?.email || this.config.agentEmail;
      // --init: without it PID 1 in the container is entrypoint.sh's closing
      // `exec sleep infinity`, which never calls wait(). Every process the agent
      // orphans (a killed `bun run dev`'s electron, an esbuild, an Xvfb) is
      // reparented to that `sleep` and stays a zombie for the container's whole
      // life — 2021 of them across one host's containers. `--init` puts podman's
      // catatonit at PID 1 instead, which reaps them; the entrypoint runs as its
      // child and `podman stop`'s SIGTERM still reaches it through catatonit.
      // Costs no memory and fixes no memory — a zombie is a PID and a task_struct,
      // so this is a correctness/PID-exhaustion fix, not a footprint one.
      const { code, err } = await run([
        'run', '-d', '--name', name, '--init',
        ...labelArgs({ kind: 'agent', taskId: task.id, projectId: task.project_id }),
        ...isolation, ...shm, ...limits, ...gpuDevices,
        '--env-file', envFile,
        '-e', `TASK_ID=${task.id}`, '-e', `BASE_BRANCH=${task.base_branch}`,
        '-e', `TIP=${task.tip || ''}`,
        '-e', `AGENT_NAME=${this.config.agentName}`, '-e', `AGENT_EMAIL=${this.config.agentEmail}`,
        '-e', `GIT_AUTHOR_NAME=${gitName}`, '-e', `GIT_AUTHOR_EMAIL=${gitEmail}`,
        '-e', `GIT_COMMITTER_NAME=${gitName}`, '-e', `GIT_COMMITTER_EMAIL=${gitEmail}`,
        ...memoryEnv,
        '-v', `${task.workspace_dir}:/workspace:rw`,
        '-v', `${dockerRoot}:/var/lib/docker:rw`,
        '-v', `${task.host_gitdir}:/origin.git:ro`,
        '-v', `${mcpSrc}:/opt/greenhouse-agent:ro`,
        ...ctxMounts,
        ...memoryMounts,
        image,
      ]);
      if (code !== 0) throw new Error(`podman run failed: ${err}`);
      this.updateTask(task.id, { container: name });
    }
    // (re)register the signal tail on the host bind-mount path. Pass how many
    // of this task's signals we've already applied (persisted to `signal`) so a
    // fresh process (restart) resumes the tail after them instead of at EOF —
    // otherwise a terminal signal a prior process appended but never ingested
    // is lost and the submitted work strands in FAILED (see SignalWatcher.watch).
    const applied = Number(
      this.db.get(
        q.selectFrom('signal').select((eb) => eb.fn.countAll<number>().as('c'))
          .where('task_id', '=', task.id),
      )!.c,
    );
    this.watcher.watch(
      task.id,
      path.join(task.workspace_dir, 'repo', '.agent', 'signals.jsonl'),
      applied,
    );
    // Wait for the entrypoint to finish setting the clone up. `.git` existing
    // is NOT that: `git clone` creates it within moments of starting and then
    // streams objects and the checkout for as long as the repository is large,
    // so probing it (what this loop used to do, with a ~10s cap) let a turn
    // start against a half-cloned tree — no checkout, no task branch, no hooks
    // — whenever the clone outlived the cap. What says setup finished is the
    // last thing the first spawn does: create `.agent/signals.jsonl`. A resumed
    // container's clone already has that file, so resumes pass instantly.
    const readyDeadline = Date.now() + this.cloneReadyTimeoutMs;
    let cloned = false;
    while (Date.now() < readyDeadline) {
      const { code } = await run(['exec', name, 'test', '-f', '/workspace/repo/.agent/signals.jsonl']);
      if (code === 0) {
        cloned = true;
        break;
      }
      // if the container exited (e.g. clone failed), report its logs instead
      // of an opaque timeout. Merge stdout and stderr: the entrypoint's own
      // progress ("[entrypoint] resume: …", "ready on branch: …") goes to
      // stdout, so preferring stderr alone would show only git's clone/checkout
      // chatter and hide where setup actually stopped — misleading on a resume,
      // which produces no git output at all.
      if (!(await isRunning(name))) {
        const { out, err } = await run(['logs', name]);
        const tail = [out, err].join('\n').split('\n').filter(Boolean).slice(-4).join(' — ');
        throw new Error(`container exited during setup: ${tail || 'no logs'}`);
      }
      await sleep(250);
    }
    if (!cloned)
      throw new Error(
        `the clone did not become ready within ${Math.round(this.cloneReadyTimeoutMs / 60_000)} minutes — retrying starts it over`,
      );

    // Wait for the in-container dockerd to accept connections before running
    // any turn (so the agent's docker/compose commands work).
    for (let i = 0; i < 60; i++) {
      const { code } = await run(['exec', name, 'docker', 'info']);
      if (code === 0) break;
      await sleep(500);
    }
    return name;
  }

  // ---- signal → state transition (mcp-contract.md §6) ----------------------

  applySignal(taskId: string, signal: Signal) {
    // A request deleted while its container was still writing has nothing left
    // to apply a signal to, and the signal row's foreign key would refuse it.
    if (!this.getTask(taskId)) return;
    // The attachment pass reads one named free-text field per tool, and each
    // handler below reads its own; both go through the payload as a plain bag
    // of fields, which is what the discriminated union is narrowed *from*.
    const payload = (signal.payload || {}) as Record<string, any>;
    const attachmentField = ATTACHMENT_FIELDS[signal.type];
    if (attachmentField && typeof payload[attachmentField] === 'string') {
      const task = this.getTask(taskId);
      if (task && task.container) {
        const cloneDir = this.cloneRepoDir(task);
        const commit = git(cloneDir, ['rev-parse', '--verify', '--quiet', `task/${taskId}`]).out || task.head_commit || null;
        const ctx = {
          container: task.container,
          attachmentsDir: this.config.attachmentsDir,
          projectId: task.project_id,
          commit,
          cloneDir,
          // A doc reference reads its target live via readCodebaseFile, keyed
          // by (projectId, commit) — this pulls that commit's objects into the
          // host repo the first time one is actually referenced (see
          // preserveTaskRevision in git.ts), so the reference stays resolvable
          // long after the clone that produced it is gone. Lazy + memoized:
          // only paid for a message that actually contains a doc reference,
          // and only once no matter how many it contains.
          preserveRevision: (() => {
            let done = false;
            return () => {
              if (done || !commit) return;
              done = true;
              try {
                preserveTaskRevision({ hostRepoDir: this.hostRepoDir(task), cloneRepoDir: cloneDir, taskBranch: `task/${taskId}`, taskId });
              } catch { /* best-effort — a later signal can still preserve it */ }
            };
          })(),
        };
        payload[attachmentField] = extractAttachments(payload[attachmentField], ctx);
      }
    }
    this.insertSignal(taskId, signal);
    // A terminal tool that doesn't belong to the running turn is refused, not
    // applied. A `side_question` turn answers a question about a piece of code:
    // letting it submit the branch for review (or park the task on a
    // clarification) would move a request the human is in the middle of
    // reviewing, off the back of a question they asked in passing. The
    // in-container MCP server rejects the call outright so the agent can
    // correct itself (mcp-contract.md §3); this is the guarantee behind that —
    // it holds even for a container running an older server. The signal is
    // still recorded above (it's the audit log), the turn is NOT ended, and the
    // agent gets nudged to answer properly.
    // The same rule the other way round too: answering a side question is how
    // a side-question turn ends, so it can't end a work turn (which would cut
    // that turn short and strand its actual work).
    if (TERMINAL_TOOLS.has(signal.type)) {
      const allowed = TURN_TERMINAL_TOOLS[this.runningTurnReason(taskId) as TurnReason];
      if (allowed && !allowed.has(signal.type)) return;
    }
    // Terminal signals (mcp-contract.md §2) end the turn. In the old model every
    // turn was a one-shot `claude` process, so ending the turn meant ending the
    // process (SIGINT, to still get the trailing 'result' + total_cost_usd). Now
    // the process is long-lived across turns, so we end just the *turn* and keep
    // it warm — endTurnSoon interrupts via the control protocol after a grace,
    // falling back to SIGKILL only if that's ignored. The `result` it produces
    // still carries the cumulative total_cost_usd (finalizeTurnCost handles the
    // per-turn delta), and runTurn's classification is lifecycle-based, so
    // whatever subtype that result carries isn't misread as a failure.
    if (TERMINAL_TOOLS.has(signal.type)) {
      this.endTurnSoon(taskId);
    }
    switch (signal.type) {
      case 'ask_human':
        this.updateTask(taskId, {
          lifecycle: 'CLARIFYING', is_waiting_on_user: 1, pending_payload: JSON.stringify(payload),
          updated_at: now(), unread: 1, // turn-take: ai -> human
        });
        this.addMessage(taskId, {
          author: 'agent', kind: 'questions', body: payload.context || '',
          payload: { questions: payload.questions || [] }, turnId: this.runningTurnId(taskId),
        });
        this.emit('task:needs_clarification', { taskId, questions: payload.questions || [], context: payload.context });
        break;
      case 'submit_for_review': {
        // Resolve the branch tip from the clone ourselves rather than trusting
        // an agent-reported head_commit — the clone is the source of truth, and
        // the orchestrator derives the timeline changelog from it below.
        const task = this.requireTask(taskId);
        const prevHead = task.head_commit || null;
        const repo = this.cloneRepoDir(task);
        let head = git(repo, ['rev-parse', '--verify', '--quiet', `task/${taskId}`]).out || null;
        if (!head) head = payload.head_commit || prevHead; // odd states: fall back
        this.updateTask(taskId, {
          lifecycle: 'AWAITING_REVIEW', is_waiting_on_user: 0,
          head_commit: head, pending_payload: JSON.stringify(payload),
          updated_at: now(), unread: 1, // turn-take: ai -> human
        });
        this.recomputeMergeability(taskId);
        this.reanchorThreads(taskId); // head advanced → migrate open comment anchors
        // The reviewed tree just moved, and a language server this task's peeks
        // already launched still holds the didOpen'd file text of the previous
        // head; its next answer would name lines of a checkout that no longer
        // exists. Drop the session and its container (keeping the index cache
        // volume, as the idle sweep does) so the next peek starts a server over
        // the new tree. Fire-and-forget: teardown must not delay the submit.
        if (head !== prevHead) this.lsp.close(this.taskLspNames(task), { keepCache: true }).catch(() => {});
        // Kick off the repo's CI checks against the new head (§12). Async and
        // best-effort: it thaws/re-freezes the container itself and must not
        // block the signal handler or fail the submit if checks error out.
        this.runTaskChecks(taskId, { trigger: 'submit' }).catch(() => {});
        // Derive a GitHub-style changelog of how the branch moved (committed /
        // force-pushed, prev→new) and record it as its own timeline item, sitting
        // just above the reply so the conversation reads "commits, then note".
        // Best-effort: a git hiccup here must not fail the submit.
        let changelog = null;
        try {
          const baseSha =
            resolveBaseTip(this.hostRepoDir(task), repo, task.base_branch) ||
            resolveRef(repo, task.base_branch);
          // prevHead is legitimately null on the FIRST submission —
          // commitChangelog then lists everything since base as one 'pushed'
          // item. Requiring it here (as the strict-typing pass briefly did)
          // silences the changelog on exactly that submission.
          if (baseSha && head) changelog = commitChangelog(repo, baseSha, prevHead, head);
        } catch {
          /* leave changelog null */
        }
        // A changelog whose listing is empty means the branch tip moved without
        // leaving any commit of the task's own above base: a submission where the
        // agent committed nothing (head is still the base tip), or a rewrite that
        // dropped everything it had. Its timeline item would read "Agent pushed 0
        // commits" over an empty box, so don't record one. Nothing is lost —
        // commits an earlier push introduced stay listed under that push, struck
        // through once they are no longer on the chain.
        if (changelog && changelog.commits.length > 0) {
          this.addMessage(taskId, {
            author: 'agent', kind: 'commits', body: '',
            payload: { event: 'commits', ...changelog },
            turnId: this.runningTurnId(taskId),
          });
        }
        // the agent's short reply to the human is a conversation message; the
        // turn's activity rides along via turn_id. Older agents (no `reply`
        // param) fall back to a stock line per submit reason. tokens_used/
        // cost_usd aren't known yet at this point (cost in particular only
        // arrives once the process actually exits) — finalizeTurnCost patches
        // them in once runTurn classifies this turn as done.
        this.addMessage(taskId, {
          author: 'agent', kind: 'submission',
          body:
            payload.reply ||
            (payload.reason === 'addressed_comments'
              ? 'I addressed the review comments and re-submitted for review.'
              : payload.reason === 'rebased'
                ? 'Rebased onto the base branch and re-submitted for review.'
                : 'I finished the work and submitted it for review.'),
          payload: { reason: payload.reason, head_commit: head },
          turnId: this.runningTurnId(taskId),
        });
        this.emit('task:ready_for_review', { taskId, commits: changelog ? changelog.commits : [] });
        break;
      }
      case 'reply_to_comment':
        this.recordAgentReply(taskId, payload.comment_id, 'reply', payload.text);
        break;
      case 'dispute_comment':
        this.recordAgentReply(taskId, payload.comment_id, 'dispute', payload.reasoning);
        break;
      case 'add_comment':
        // Non-terminal: the agent's own note on its diff, anchored to a file or
        // a whole commit (mcp-contract.md §4.8). A thread like any other, so
        // the human replies to it and resolves it to dismiss it.
        this.insertAgentNote(taskId, payload);
        break;
      case 'answer_side_question':
        // Terminal, but nothing about the task's own state changes: the agent
        // answered a reviewer's question about a piece of code, which is not
        // work on the branch. The answer lands in that question's chat.
        this.recordSideAnswer(taskId, payload.question_id, payload.answer);
        break;
      case 'suggest_task':
        // Non-terminal: record a proposed follow-up request. Creates nothing —
        // the human turns it into a real task via createTaskFromSuggestion,
        // triggered from the button this renders as (mcp-contract.md §4.3b).
        this.insertTaskSuggestion(taskId, payload);
        break;
    }
    this.emitTask(taskId);
  }

  // Host-side dry run of the task branch landing on the base (orchestrator.md
  // §8). Resolves the base against the host repo directly, branch-first and
  // verified (resolveBaseSha: a deleted base is UNKNOWN rather than a name a
  // clone-side lookup could misread against its own frozen refs, and a tag
  // sharing the branch's name cannot win), pulls that exact commit into the
  // clone by SHA, then asks git.ts's mergeability, which simulates the very
  // rebase mergeToBase performs. This deliberately avoids checking against
  // the clone's own `origin/<base>`/local `<base>` ref: those only mirror the
  // host's branch state as of the last clone or explicit refresh, so a base
  // that has since moved (e.g. another task merged into it) left this check
  // reporting a false CLEAN right up until the real merge hit the
  // now-current, actually-conflicting tip.
  recomputeMergeability(taskId: string) {
    const task = this.requireTask(taskId);
    let m: Mergeability = 'UNKNOWN';
    try {
      const hostRepo = this.hostRepoDir(task);
      const repo = this.cloneRepoDir(task);
      const baseSha = resolveBaseSha(hostRepo, task.base_branch);
      if (baseSha) {
        git(repo, ['fetch', '--quiet', hostRepo, baseSha]);
        m = mergeability(repo, baseSha, `task/${task.id}`);
      }
    } catch {
      /* leave UNKNOWN */
    }
    this.updateTask(taskId, { mergeability: m });
  }

  // Persist an agent review-reply signal (mcp-contract.md §4.5) onto its
  // thread. Never touches thread.status — the agent only replies (or disputes);
  // only the human (setThreadStatus) can resolve a thread.
  recordAgentReply(taskId: string, commentId: string, action: 'reply' | 'dispute', text: string) {
    const th = this.db.get(
      q.selectFrom('thread').selectAll().where('id', '=', commentId).where('task_id', '=', taskId),
    );
    if (!th) return; // unknown comment_id — ignore rather than crash
    this.db.run(
      q.insertInto('comment').values({
        id: randomUUID().slice(0, 8), thread_id: th.id, author: 'agent',
        body: text || '', created_at: now(),
      }),
    );
    this.db.run(q.updateTable('thread').set({ agent_action: action }).where('id', '=', th.id));
    this.emit('thread:updated', { taskId, threadId: th.id, action });
  }

  // Poll a host TCP port until the container's server is actually answering
  // through the publish, or we give up. A bare connect is NOT enough: rootless
  // podman's forwarder (pasta/rootlessport) accepts the host-side handshake
  // unconditionally and only then dials the container — when nothing listens
  // inside, the client sees connect-then-RST, which a connect-only probe reads
  // as "serving", so a container that has not started listening yet would be
  // framed as if it had. What is served here is HTTP by contract (the URL is
  // loaded in the review iframe or a browser), so send a minimal request and
  // require at least one byte back before declaring the port live.
  waitForPort(hostPort: number, timeoutMs = 30000) {
    const deadline = now() + timeoutMs;
    const tryOnce = () =>
      new Promise<any>((resolve) => {
        const sock = net.connect({ host: '127.0.0.1', port: hostPort });
        const done = (ok: boolean) => {
          sock.destroy();
          resolve(ok);
        };
        sock.once('connect', () => {
          sock.write(`GET / HTTP/1.0\r\nHost: 127.0.0.1:${hostPort}\r\n\r\n`);
        });
        sock.once('data', () => done(true));
        sock.once('close', () => done(false));
        sock.once('error', () => done(false));
        sock.setTimeout(1000, () => done(false));
      });
    return (async () => {
      while (now() < deadline) {
        if (await tryOnce()) return true;
        await sleep(300);
      }
      return false;
    })();
  }

  // ---- Live Revisions (design/live-revision-spike.md) -----------------------
  //
  // A live demo is a server an *agent* advertised inside its own task container;
  // a Live Revision is the whole revision, built from a Containerfile the
  // *project* commits and served on one port, launched by a human from any of the
  // three surfaces that show a revision. Everything specific to that lives in
  // live-revision.ts — this is the resolution of "which revision" and the settings
  // that bound its container and its image.

  // Take a live-revision source apart, once, and hand back the revision it names
  // plus the reservations and overlay a launch needs (LIVE_REVISION_SOURCE_KINDS).
  resolveLiveRevisionSource(source: LaunchSource): LiveRevisionSource {
    const s = source || ({} as LaunchSource);
    const make = LIVE_REVISION_SOURCE_KINDS[s.kind as keyof typeof LIVE_REVISION_SOURCE_KINDS];
    if (!make) throw new Error(`unknown live revision source: ${s.kind || JSON.stringify(source)}`);
    const src = make(this, s as never);
    // hostPort is added by the launch, not by resolving: merely *looking* at a
    // revision or a demo reserves nothing.
    return { ...src, overlayDir: this.projectConfigOverlayDir(src.projectId) } as LiveRevisionSource;
  }

  // Can this revision be launched, and what does the button say if not? One cheap
  // call per (source, revision): a `git cat-file` for the committed Containerfile
  // and a stat for the overlay's. `local` is what puts "this came from your local
  // configuration" in the button's tooltip (decision 1).
  liveRevisionAvailability(source: LaunchSource): LiveRevisionAvailability {
    const src = this.resolveLiveRevisionSource(source);
    if (src.reason) return { key: src.key, available: false, reason: src.reason };
    // A live demo carries its own Containerfile inside the archive, so there is no
    // revision to read one from and nothing to be unavailable about: the `demo`
    // kind already reported the only thing that can go wrong (the archive is no
    // longer in the store).
    if (src.archive) {
      return { key: src.key, available: true, local: false, reason: null, ...this.liveRevisions.status(src.key) };
    }
    const found = resolveLiveRevisionContainerfile(src.repoDir!, src.sha!, src.overlayDir ?? null);
    return {
      key: src.key,
      available: !!found,
      local: found?.source === 'local',
      revision: src.sha,
      reason: found ? null : `this project commits no .greenhouse/${LIVE_REVISION_CONTAINERFILE}`,
      ...this.liveRevisions.status(src.key),
    };
  }

  // Build the revision and serve it. Returns once the port answers — which is not
  // the same as the product being ready (§4.3), so the frame is shown from here
  // and the loader stays up until it has loaded.
  async launchLiveRevision(source: LaunchSource): Promise<LaunchedRevision> {
    const src = this.resolveLiveRevisionSource(source);
    if (src.reason) throw new Error(src.reason);
    // One port per launched container, reserved here rather than at resolve time,
    // so merely *looking* at a revision or a demo reserves nothing. One pool for
    // both kinds, since neither can see the other's bookkeeping otherwise (§4.1).
    let hostPort = await this.reserveHostPorts(src.key, 1);
    // The reservation deliberately outlives the container (stop() keeps it so a
    // reopen serves on the same port), and while nothing of ours is bound to it
    // the host can hand the port to an unrelated process. Only a revision whose
    // container is gone gets the recheck: in every other phase the listener on
    // that port is (or is about to be) our own container, which the launch
    // below reuses or replaces on the same port.
    if (['idle', 'error'].includes(this.liveRevisions.status(src.key).phase) && !(await this.hostPortFree(hostPort))) {
      this.releaseHostPorts(src.key);
      hostPort = await this.reserveHostPorts(src.key, 1);
    }
    return this.liveRevisions.launch({ ...src, hostPort });
  }

  // The human closed it: start both countdowns (container first, image after the
  // retention window). Reopening inside either one cancels them.
  closeLiveRevision(source: LaunchSource) {
    const src = this.resolveLiveRevisionSource(source);
    this.liveRevisions.close(src.key, {
      containerMs: this.previewIdleTimeoutMs(),
      imageMs: this.liveRevisionImageTimeoutMs(),
    });
    return { key: src.key };
  }

  // ---- live views (live-view.ts) --------------------------------------------
  //
  // A request's live view runs the project's own development command in the
  // request's task container, over the agent's working tree. Which command, and
  // whether it draws a window or serves a page, is `.greenhouse/live-view.json`,
  // read from the base branch tip with the local overlay winning, as every other
  // project config file a task reads is, so an agent cannot add or change one
  // for its own request.

  // The project's live view configuration for a task, or the reason there is
  // none. Throws nothing: an invalid file is a reason too.
  liveViewConfig(task: TaskRow): { config: LiveViewConfig; local: boolean } | { reason: string } {
    let found;
    try {
      found = resolveProjectConfigFile(
        this.hostRepoDir(task),
        task.base_branch,
        LIVE_VIEW_FILE,
        this.projectConfigOverlayDir(task.project_id),
      );
    } catch (e) {
      return { reason: errorMessage(e) };
    }
    if (!found) return { reason: `this project has no .greenhouse/${LIVE_VIEW_FILE}` };
    try {
      return { config: parseLiveViewConfig(found.text), local: found.source === 'local' };
    } catch (e) {
      return { reason: errorMessage(e) };
    }
  }

  // Whether the request's Live view button can be pressed, and what its tooltip
  // says when it cannot, merged with the view's current status.
  liveViewAvailability(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such request');
    const status = this.liveViews.status(taskId);
    const unavailable = (reason: string) => ({ ...status, available: false, reason, local: false });
    if (!task.container || !LIVE_CONTAINER_LIFECYCLES.includes(task.lifecycle)) {
      return unavailable('this request has no container to run it in');
    }
    const cfg = this.liveViewConfig(task);
    if ('reason' in cfg) return unavailable(cfg.reason);
    if ('display' in cfg.config) {
      const desktop = desktopSockets();
      if (!desktop.wayland) return unavailable(desktop.reason || 'no Wayland desktop was found');
    }
    return {
      ...status,
      kind: status.kind ?? ('display' in cfg.config ? 'wayland' : 'web'),
      available: true,
      reason: null,
      local: cfg.local,
    };
  }

  // Start the live view and resolve once it has drawn its window or its page
  // answers. The container stays thawed for as long as the view is open.
  async openLiveView(taskId: string): Promise<LiveViewStatus> {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such request');
    if (this.liveViews.isOpen(taskId)) return this.liveViews.status(taskId);
    const available = this.liveViewAvailability(taskId);
    if (!available.available) throw new Error(available.reason || 'the live view is unavailable');
    const cfg = this.liveViewConfig(task) as { config: LiveViewConfig };
    await this.holdThaw(taskId);
    let hostPort: number | undefined;
    try {
      if ('port' in cfg.config) hostPort = await this.reserveHostPorts(liveViewPortKey(taskId), 1);
    } catch (e) {
      await this.releaseThaw(taskId);
      throw e;
    }
    const t = this.requireTask(taskId);
    // From here the manager owns the hold and the port: onStopped releases both.
    return this.liveViews.open({
      taskId,
      projectId: t.project_id,
      label: t.title || t.id,
      container: t.container!,
      workspaceDir: t.workspace_dir,
      config: cfg.config,
      hostPort,
    });
  }

  closeLiveView(taskId: string) {
    return this.liveViews.close(taskId);
  }

  // ---- the container idle-stop ---------------------------------------------
  //
  // Between turns a task's container is frozen with `podman pause` rather than
  // stopped, so the next turn reuses the warm `claude` process and the prompt
  // cache it holds instead of paying `--resume`'s full cache rebuild
  // (claude-session.ts). That is deliberate and stays — but a paused container
  // is *suspended*, not ended: it holds its whole memory footprint (~290 MB
  // measured) for as long as it stays that way, and until this existed the only
  // thing that ever undid it was a human pressing Adopt, Merge or Delete. A
  // request that reached AWAITING_REVIEW and simply sat there held that RAM
  // forever — 34 such containers, 9.9 GB, oldest frozen eight days, on one host
  // running for a week.
  //
  // What the freeze protects expires long before that: the prompt cache is
  // short-lived (5-minute default TTL, 1 hour maximum — see
  // design/prewarmed-sessions-spike.md), so past an hour those containers were
  // preserving cache entries that had been gone for days. So the freeze gets a
  // bound: containerIdleTimeoutMs() after a turn hands control back, stop the
  // container. `stop`, never `rm` — the workspace clone, the branch and the
  // on-disk Claude session all survive on the bind mount, so the next turn
  // costs exactly one `--resume` rebuild (the cost every app restart already
  // absorbs) through ensureContainer's start-a-stopped-container path, while
  // `rm` would force a whole re-clone for nothing.
  //
  // Same timer shape as a launched demo's container countdown
  // (LiveRevisionManager#close).
  scheduleContainerIdleStop(taskId: string, delayMs = this.containerIdleTimeoutMs()) {
    this.clearContainerIdleStop(taskId);
    const timer = setTimeout(() => {
      this.stopIdleContainer(taskId).catch(() => {});
    }, delayMs);
    // Reclaiming memory is never a reason to keep the process alive — unref so a
    // pending stop can't hold the event loop open (a 2h timer would).
    timer.unref?.();
    this.containerIdleTimers.set(taskId, timer);
  }

  clearContainerIdleStop(taskId: string) {
    const timer = this.containerIdleTimers.get(taskId);
    if (timer) clearTimeout(timer);
    this.containerIdleTimers.delete(taskId);
  }

  // Anything actively using the container defers its idle-stop. Checked when
  // the timer fires rather than at every thaw, so no new path has to remember
  // to disarm and re-arm one: a busy container just gets a fresh full timeout.
  containerInUse(taskId: string, task = this.getTask(taskId)) {
    if (!task) return false;
    // A running turn covers the frozen-mid-turn case too (pauseTask): the agent
    // hasn't handed the turn back, so its clock hasn't started — and stopping
    // there would kill the turn, not just its container. (abandonTask stops the
    // container itself, turn or no turn, and requeues the turn it interrupts.)
    if (task.run_state === 'running') return true;
    if (this._checksBusy?.has(taskId)) return true; // an in-flight checks run
    if (this._thawHolds?.has(taskId)) return true; // a terminal or a live view
    // A turn already waiting for a slot: tick() is about to thaw this anyway.
    return !!this.db.get(
      q.selectFrom('turn').select((eb) => eb.lit(1).as('one'))
        .where('task_id', '=', taskId).where('status', '=', 'queued').limit(1),
    );
  }

  async stopIdleContainer(taskId: string) {
    this.containerIdleTimers.delete(taskId);
    const task = this.getTask(taskId);
    if (!task || !task.container) return false;
    if (this.containerInUse(taskId, task)) {
      this.scheduleContainerIdleStop(taskId);
      return false;
    }
    // Already stopped (a turn ended with no live session to keep warm) — nothing
    // left to reclaim. Note a
    // *paused* container reports Running=true, which is exactly the case here.
    if (!(await isRunning(task.container).catch(() => false))) return false;
    // The long-lived claude process dies with its container either way; drop our
    // handle so the next turn spawns a fresh one (`--resume`, since
    // session_started stays set) instead of writing into dead stdin.
    this.killSession(taskId);
    // `podman stop` signals PID 1, which a frozen cgroup can't receive, so thaw
    // first — the same unconditional unpause runTaskChecks does before it execs.
    await unpause(task.container).catch(() => {});
    await stop(task.container).catch(() => {});
    process.stderr.write(
      `[idle-stop ${taskId}] container stopped after ${Math.round(this.containerIdleTimeoutMs() / 1000)}s idle\n`,
    );
    return true;
  }

  // Restarting the app must not restart every container's clock: a turn ending
  // is the only other place one is armed, so without this an app relaunched
  // daily would never reclaim anything it had frozen. Each container's
  // countdown resumes from its last turn's end, so one frozen days ago is
  // stopped moments after boot rather than two hours later.
  resumeContainerIdleStops() {
    const rows = this.db.all(
      q.selectFrom('task as t')
        .select('t.id')
        .select((eb) =>
          eb.fn.coalesce(
            eb.selectFrom('turn').select((e2) => e2.fn.max('ended_at').as('m'))
              .whereRef('turn.task_id', '=', 't.id'),
            't.updated_at',
          ).as('idle_since'),
        )
        .where('t.container', 'is not', null),
    );
    for (const { id, idle_since } of rows) {
      const left = this.containerIdleTimeoutMs() - (now() - (idle_since || 0));
      this.scheduleContainerIdleStop(id, Math.max(BOOT_IDLE_STOP_GRACE_MS, left));
    }
  }

  // ---- teardown ------------------------------------------------------------

  // Adopt/Merge/Force-apply only need destroyTask's *side effects* eventually —
  // the human-visible state (lifecycle/adopted_*) is already committed and
  // emitted by the time this is called. Tearing down the LSP server, the agent
  // container, and (especially) `rmWorkspace`'s recursive delete of the whole
  // clone can take several seconds on a real repo; running it as a fire-and-
  // forget deferred job instead of awaiting it inline is what makes Adopt/Merge
  // return to the human immediately instead of blocking on cleanup they can't
  // see and don't need to wait for.
  deferDestroyTask(taskId: string) {
    this.destroyTask(taskId).catch((e) => {
      process.stderr.write(`[destroyTask ${taskId}] deferred teardown failed: ${e?.stack || e}\n`);
    });
  }

  // Free the task's resources (container + workspace) but keep its DB rows.
  // Used by Adopt, which keeps the task as history.
  async destroyTask(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) return;
    this.watcher.unwatch(taskId);
    this.clearContainerIdleStop(taskId);
    await this.lsp.close(this.taskLspNames(task)).catch(() => {}); // stop LSP server + drop its index volume
    this.killSession(taskId); // drop the long-lived claude process before its container goes
    // A removal that fails leaves the container's whole writable layer on disk
    // (design/container-disk-usage.md), so it is at least said, where it used to
    // be dropped silently. The workspace still goes: nothing below depends on
    // the container being gone. rm() also collects the image this container was
    // the last thing holding, which is how a base image superseded while the
    // request was open finally goes.
    if (task.container) {
      await rm(task.container).catch((e) => {
        process.stderr.write(`[destroyTask ${taskId}] podman rm ${task.container} failed: ${e?.message || e}\n`);
      });
    }
    await removeContextStaging(task.workspace_dir);
    await rmWorkspace(task.workspace_dir);
    // Drop any materialized done-task LSP tree. Nothing to remove at Adopt/Merge
    // (it's built lazily on the first post-adopt review peek); this cleans it up
    // when the task is finally deleted.
    this.removeTaskRevision(task);
  }

  // Adopt, Merge and Force-apply hand their teardown to deferDestroyTask, which
  // runs it once and never again. A teardown the process did not finish (the app
  // quit while `podman rm` was still deleting a writable layer, podman waiting on
  // a lock another command held) leaves the request's container and clone on
  // disk for good while the request reads as finished: one install had 39 of its
  // 572 finished requests in that state, 70 GB between them
  // (design/container-disk-usage.md). A finished request's clone and container
  // hold nothing the app reads (the work is in the host repo, the activity feed
  // was snapshotted at integration), so what deferDestroyTask promised is
  // finished here on the next boot. The language-server cache volume and the
  // materialized review tree are owed by the same teardown and tested for the
  // same way, but they are not only left behind by a teardown that was
  // interrupted — see the comment on the volume listing below. Sequential, not parallel: each `podman rm`
  // deletes a whole writable layer, and podman serializes them on its storage
  // lock anyway, so running them together would only hold the boot's other
  // podman calls behind all of them at once. Returns how many it retried.
  async finishInterruptedTeardowns() {
    const finished = this.db.all(
      q.selectFrom('task').select(['id', 'container', 'workspace_dir'])
        .where('lifecycle', 'in', ['ADOPTED', 'MERGED']),
    );
    // One `podman ps` for every container name at once rather than a probe per
    // finished request. When podman cannot answer, the workspace test decides
    // alone.
    const { code, out } = await run(['ps', '-a', '--format', '{{.Names}}']);
    const containers = new Set(code === 0 ? out.split('\n') : []);
    // The language server's index volume is the third thing a teardown owes, and
    // the one that outlives the other two. A finished request's cache volume is
    // not only what a teardown interrupted midway leaves: a review peek works on
    // a request after it is integrated, materializing the reviewed tree and
    // indexing it, and every teardown that could reclaim what the peek created
    // is one that spares the cache on purpose — the idle sweep and app shutdown
    // both pass keepCache, because re-indexing a tree is slow and the volume is
    // only disk. So a volume created after the teardown ran had nothing left
    // that would ever remove it, which is how one install reached 92 of them.
    // Asking about it here is what gives it the same bound as the clone and the
    // container: destroyTask runs again, and its lsp.close drops the volume.
    const { code: volumeCode, out: volumeOut } = await run(['volume', 'ls', '--format', '{{.Name}}']);
    const volumes = new Set(volumeCode === 0 ? volumeOut.split('\n') : []);
    const pending = finished.filter(
      (t) =>
        fs.existsSync(t.workspace_dir) ||
        (t.container != null && containers.has(t.container)) ||
        volumes.has(this.taskLspNames(t).cacheVol) ||
        // The reviewed revision the peek checked out to index, which
        // removeTaskRevision drops and a later peek rebuilds, for the same
        // reason and with the same consequence as the cache volume above.
        fs.existsSync(path.join(this.config.lspTreesRoot, t.id)),
    );
    for (const { id } of pending) {
      await this.destroyTask(id).catch((e) => {
        process.stderr.write(`[destroyTask ${id}] teardown retry failed: ${e?.stack || e}\n`);
      });
    }
    return pending.length;
  }

  // Podman state and on-disk trees that no request claims any more. This is not
  // the interrupted teardown the sweep above retries, where a row still names
  // what was left behind. Three things produce it:
  //
  //   - **A process that died rather than quit.** A language server, Live
  //     Revision or demo container is detached and holds no process of ours, and
  //     every one of them is removed when the app shuts down cleanly
  //     (LspManager#closeAll, LiveRevisionManager#stopAll). Nothing in a new
  //     process reaches one that a previous process started, so a container of
  //     those kinds existing at boot is one that outlived a crash.
  //   - **A removal that failed under a request that then went away.**
  //     destroyTask reports a failed `podman rm` and carries on, and deleteTask
  //     removes the row afterwards either way, so the container is left with
  //     nothing naming it and nothing able to try again. A workspace clone and a
  //     materialized review tree are left the same way.
  //   - **The rebrand.** Container and volume names used to be built with an
  //     `adoption-` prefix. Runtime state under `~/.adoption` is still read
  //     (config.ts's resolveHomeDir), but no name this code derives carries that
  //     prefix any more, so anything still wearing one is unreachable by
  //     construction. This was recorded next to taskLspNames as a cleanup to do
  //     by hand once, which is to say it never happened: one install still held
  //     66 of the old cache volumes and eleven of the old images.
  //
  // What counts as ours is read conservatively, because this podman is the
  // human's own and holds their containers too. A container is identified by the
  // labels every one of ours is created with (containers.ts), and the only
  // containers matched by name instead are language-server ones, whose name no
  // other kind shares and whose entire content is a rebuildable index. Returns
  // what it removed, for the boot log.
  // Whether a name keyed by a task id — a language-server cache volume's suffix,
  // or a directory under either per-request root — belongs to a request this
  // install no longer holds. The Codebase tab's checkouts and caches and a pull
  // request review's are keyed by *project* rather than by request (`cb-<project
  // id>`, `pr-<project id>`), so the absence of a task row says nothing about
  // them. They are not swept here at all: there is one per project rather than
  // one per thing browsed, deleteProject is what removes them, and they are what
  // makes the first peek after a restart fast.
  _unclaimedByTask(id: string, taskIds: Set<string>) {
    if (id.startsWith('cb-') || id.startsWith('pr-')) return false;
    return !taskIds.has(id);
  }

  async reapUnclaimedState() {
    // Names are built from a task id, so the empty id yields exactly the prefix
    // each one starts with. Derived rather than written out again, so a change to
    // the naming scheme cannot leave this sweep matching the old one — which is
    // the mistake the rebrand made.
    const { containerName: LSP_CONTAINER, cacheVol: LSP_CACHE } = this.taskLspNames({ id: '' });
    const LEGACY = 'adoption-';
    // A container created after this process started belongs to this run: the
    // app answers commands while start() is still working, so a peek can launch
    // a language server before this sweep's listing comes back.
    const bootedAt = Date.now() - process.uptime() * 1000;

    const claimed = new Set(
      this.db
        .prepare<Pick<TaskRow, 'container'>>(`SELECT container FROM task WHERE container IS NOT NULL`)
        .all()
        .map((r) => r.container as string),
    );
    const taskIds = new Set(
      this.db.prepare<Pick<TaskRow, 'id'>>(`SELECT id FROM task`).all().map((r) => r.id),
    );
    const removed = { containers: 0, volumes: 0, trees: 0 };

    // Sequential throughout, for the reason finishInterruptedTeardowns gives:
    // podman serializes removals on its storage lock anyway, and running them
    // together only holds the boot's other podman calls behind all of them.
    for (const c of await listAllContainers().catch(() => [])) {
      if (c.createdAt == null || c.createdAt * 1000 >= bootedAt) continue;
      const kind = c.ref?.kind;
      const unclaimed =
        c.name.startsWith(LSP_CONTAINER) ||
        c.name.startsWith(`${LEGACY}lsp-`) ||
        (kind != null && kind !== 'agent') ||
        (kind === 'agent' && !claimed.has(c.name));
      if (!unclaimed) continue;
      // rm() also collects the image this container was the last thing holding,
      // which is how the images the rebrand orphaned finally go.
      await rm(c.name).catch((e) => {
        process.stderr.write(`[reap] podman rm ${c.name} failed: ${e?.message || e}\n`);
      });
      removed.containers += 1;
    }

    const { code, out } = await run(['volume', 'ls', '--format', '{{.Name}}']);
    for (const name of (code === 0 ? out.split('\n') : []).filter(Boolean)) {
      // A language-server index cache nothing can name again: one belonging to a
      // request this install no longer holds, or any volume still wearing the
      // pre-rebrand prefix.
      const suffix = name.startsWith(LSP_CACHE) ? name.slice(LSP_CACHE.length) : null;
      const unclaimed = name.startsWith(`${LEGACY}lsp-cache-`)
        || (suffix != null && this._unclaimedByTask(suffix, taskIds));
      if (!unclaimed) continue;
      // A volume a container still uses is one podman refuses to remove, which
      // is the right outcome and the reason there is no -f here.
      const { code: rmCode, err } = await run(['volume', 'rm', name]);
      if (rmCode !== 0) process.stderr.write(`[reap] podman volume rm ${name} failed: ${err.trim()}\n`);
      else removed.volumes += 1;
    }

    // The two per-request directories. A workspace clone is only created once
    // its row exists (ensureContainer), so a directory named by no row can never
    // gain a claim. A workspace goes through rmWorkspace, which re-enters the
    // user namespace the nested dockerd wrote its files in; a materialized
    // review tree is a plain read-only checkout owned by this user, removed the
    // way removeTaskRevision removes it. lspTreesRoot also holds the per-project
    // browsing checkouts, which _unclaimedByTask is what keeps out of this.
    // Nothing is removed from either root while the task table is empty. A
    // directory there is named by a task id and nothing else, so an empty table
    // would make every one of them unclaimed — which is the right reading for a
    // fresh install, where both roots are empty anyway, and the wrong one for a
    // database that failed to open or was pointed somewhere new while the
    // directories of a real install sat under it.
    for (const [root, viaPodman] of (taskIds.size ? [
      [this.config.tasksRoot, true],
      [this.config.lspTreesRoot, false],
    ] : []) as readonly (readonly [string, boolean])[]) {
      let entries: string[];
      try {
        entries = fs.readdirSync(root);
      } catch {
        continue; // nothing created one yet
      }
      for (const id of entries) {
        if (!this._unclaimedByTask(id, taskIds)) continue;
        const dir = path.join(root, id);
        try {
          if (viaPodman) {
            await removeContextStaging(dir);
            await rmWorkspace(dir);
          }
          else await fs.promises.rm(dir, { recursive: true, force: true });
          removed.trees += 1;
        } catch (e) {
          process.stderr.write(`[reap] removing ${dir} failed: ${errorMessage(e)}\n`);
        }
      }
    }

    if (removed.containers || removed.volumes || removed.trees) {
      process.stderr.write(
        `[reap] removed ${removed.containers} unclaimed container(s), ` +
        `${removed.volumes} cache volume(s), ${removed.trees} director(ies)\n`,
      );
    }
    return removed;
  }

  // Which files in the attachments store this request's own rows name. Read
  // before its rows are deleted — afterwards there is nothing left to ask.
  taskAttachmentNames(taskId: string) {
    const names = new Set<string>();
    for (const [table, column, scope] of ATTACHMENT_REF_COLUMNS) {
      if (!scope) continue; // not a request's own column (see the table)
      const rows = this.db
        .prepare<{ text: string | null }>(
          `SELECT ${column} AS text FROM ${table} WHERE (${scope}) AND ${column} LIKE '%attachment://%'`,
        )
        .all(taskId);
      for (const row of rows) for (const name of storedAttachmentNames(row.text ?? '')) names.add(name);
    }
    return names;
  }

  /** Whether any row still names this stored file — asked once the request's own rows are gone. */
  attachmentReferenced(name: string) {
    const needle = `/${name}`;
    return ATTACHMENT_REF_COLUMNS.some(
      ([table, column]) =>
        this.db.prepare<{ 1: number }>(`SELECT 1 FROM ${table} WHERE instr(${column}, ?) > 0 LIMIT 1`).get(needle) !=
        null,
    );
  }

  // Delete the store files something just stopped naming: a deleted request's
  // own attachments, a pending review comment thrown away before it was sent, a
  // draft edit that dropped one, or a compose box the human took one back off
  // of. An attachment outlives the message it was written in, but not the
  // install — and now that a paste lands in the store rather than in the row, a
  // store nothing ever reclaims from would grow with every screenshot anyone
  // ever pasted.
  //
  // A file is only unlinked once nothing else names it, so a caller can pass
  // whatever it saw without working out who else might hold it. Three things
  // share one file: the same picture pasted into two requests, which the
  // migration's content-addressing collapses onto one file; one request's
  // Markdown copied into another's by hand; and, for the moment between a
  // compose box dropping a chip and its own debounced save landing, the very row
  // that is about to stop naming it. The check covers all three, which is what
  // makes this incapable of blanking an image something still shows.
  //
  // Call it *after* the write that dropped the reference, never before.
  reclaimAttachments(names: Set<string>) {
    if (!names.size) return;
    const orphans = [...names].filter((name: string) => !this.attachmentReferenced(name));
    removeStoredAttachments(orphans, this.config.attachmentsDir);
  }

  // One stored attachment a compose box just removed from its strip
  // (app/src/renderer/src/attachments.tsx). The box with a row behind it is the
  // draft form, whose own autosave reclaims whatever its text drops
  // (`updateDraft`); this is for every other box, whose attachments exist
  // nowhere but on that strip until the message is sent.
  deleteAttachment(url: string) {
    this.reclaimAttachments(storedAttachmentNames(url));
    return true;
  }

  // Fully delete a task: resources AND all its DB rows (task/turn/signal/
  // thread/comment). Works from any state, including mid-turn (the running
  // turn's classify/finally are null-safe).
  async deleteTask(taskId: string) {
    const task = this.getTask(taskId);
    if (!task) return false;
    const attachmentNames = this.taskAttachmentNames(taskId);
    // Before the teardown, so a turn dying under it isn't reported as a failed
    // request in the moment between the process's death and the row's removal.
    this.deleting.add(taskId);
    try {
      await this.destroyTask(taskId);
    } catch (e) {
      this.deleting.delete(taskId);
      throw e;
    }
    // Suggestions this task was itself created from (another task's suggestion
    // whose created_task_id points here) are read before the delete, so their
    // requests can be told the suggestion changed: the delete sets their
    // created_task_id to NULL, and the originating comment or message then
    // offers its "Create request" button again rather than a link to a task
    // that no longer exists.
    const spunFrom = this.db.all(
      q.selectFrom('task_suggestion').select(['id', 'task_id', 'comment_id'])
        .where('created_task_id', '=', taskId),
    );
    // One statement: every row that belongs to the request (turns, signals,
    // threads and their comments, messages, side questions and their messages,
    // check runs, its own suggestions, its activity log) is deleted through the
    // foreign keys that 0006_declare_foreign_keys_and_value_checks declared.
    this.db.run(q.deleteFrom('task').where('id', '=', taskId));
    for (const s of spunFrom) {
      this.emit('task_suggestion:updated', { taskId: s.task_id, suggestion: this.getTaskSuggestion(s.id) });
      if (s.comment_id) this.emit('thread:updated', { taskId: s.task_id, threadId: s.comment_id });
    }
    this.reclaimAttachments(attachmentNames); // after the rows, so the check sees what survives
    this.bulkRevs.delete(taskId); // nothing left to withhold a column from
    this.deleting.delete(taskId); // the row is gone; getTask now guards on its own
    this.emit('task:deleted', { taskId });
    return true;
  }

  // ---- db helpers ----------------------------------------------------------

  // current_turn_* are this task's currently-running turn's own tokens/cost
  // (turn.tokens_used/cost_usd, not the task's lifetime cumulative total) —
  // what the live "agent is working" view should show, since that total
  // includes every earlier turn's usage too.
  getTask(id: string) {
    return this.db.get(
      q.selectFrom('task')
        .selectAll('task')
        .select((eb) =>
          // One correlated subquery per column, all against the same running
          // turn: SQLite has no LATERAL, and a join would need the same
          // ORDER BY/LIMIT anyway.
          RUNNING_TURN_COLUMNS.map((column) =>
            eb.selectFrom('turn').select(`turn.${column}`)
              .whereRef('turn.task_id', '=', 'task.id')
              .where('turn.status', '=', 'running')
              .orderBy('turn.started_at', 'desc')
              .limit(1)
              .as(`current_turn_${column}`),
          ),
        )
        .where('task.id', '=', id),
    );
  }

  // The task, or an error naming it. Nearly every caller in this file has
  // already established that the request exists — it arrived on a row, or a
  // guard a few lines up threw — and threading `TaskRow | undefined` through
  // each of those points states nothing except that the invariant is untyped.
  // This is where it is typed; `getTask` stays the one that admits absence, for
  // the callers that really are asking whether it is there.
  requireTask(id: string): TaskView {
    const task = this.getTask(id);
    if (!task) throw new Error(`no such task: ${id}`);
    return task;
  }

  listTasks() {
    return this.db.all(q.selectFrom('task').selectAll().orderBy('created_at', 'desc'));
  }

  // A task row as the *app* sees it, which is not the whole row. Two columns are
  // only meaningful for one lifecycle each (APP_ROW_LIFECYCLE above):
  // `request_text` and `pending_payload`. Past that lifecycle the same text is in
  // the conversation, the request as its first message and an agent's reply as
  // its submission message, which is what the request view renders. They are
  // also the largest values in the row, so at launch, where `listTasks` is one
  // reply holding every request in the install, sending them for every request
  // was most of the bytes the app waited for before it could paint its inbox.
  // Applied at the protocol boundary (bin/server.ts, and taskUpdatePayload for
  // the event stream); the orchestrator's own getTask/listTasks stay complete
  // rows, since the code in here does read these columns.
  appTaskRow(task: TaskRow) {
    if (!task) return task;
    const row: Partial<TaskRow> = { ...task };
    for (const [field, lifecycle] of Object.entries(APP_ROW_LIFECYCLE)) {
      if (row.lifecycle !== lifecycle) delete (row as Record<string, unknown>)[field];
    }
    return row as TaskRow;
  }

  // Same result as `listTasks().map(appTaskRow)`, without reading the bytes
  // appTaskRow throws away: `request_text` and `pending_payload` are selected
  // inside the same CASE a row's lifecycle would keep them for, so SQLite skips
  // the other rows' TEXT payloads instead of materialising and then discarding
  // them. The delete loop below is appTaskRow's own off-lifecycle check (not a
  // null check, since a conditional column can be legitimately null while still
  // on its lifecycle, for example a CLARIFYING row whose pending_payload hasn't
  // been written yet), so the two stay identical.
  listAppTaskRows() {
    const plain = TASK_COLUMNS.filter((c) => !(c in APP_ROW_LIFECYCLE));
    const rows = this.db.all(
      q.selectFrom('task')
        .select(plain)
        .select((eb) => [
          eb.case().when('lifecycle', '=', 'DRAFT').then(eb.ref('request_text')).end().as('request_text'),
          eb.case().when('lifecycle', '=', 'CLARIFYING').then(eb.ref('pending_payload')).end().as('pending_payload'),
        ])
        .orderBy('created_at', 'desc'),
    ) as TaskRow[];
    for (const row of rows) {
      for (const [field, lifecycle] of Object.entries(APP_ROW_LIFECYCLE)) {
        if (row.lifecycle !== lifecycle) delete (row as Record<string, unknown>)[field];
      }
    }
    return rows;
  }


  // Every `task:updated` goes out through here, and it is a **partial row**: the
  // whole row minus the BULK_TASK_FIELDS columns that haven't changed since the
  // last one we sent for this task. Consumers merge it into the row they already
  // hold instead of replacing it (app: `task-merge.ts`, and event-stream.ts
  // merges rather than substitutes when coalescing a congested burst).
  //
  // A row for a request composed with a couple of pasted screenshots is
  // megabytes; a genuine update is "head_commit moved" / "lifecycle moved" /
  // "mergeability recomputed", none of which touch those columns. So they go out
  // once, when they change, and after that the event is a few hundred bytes.
  //
  // Two things make that safe for a consumer that is not caught up:
  //   - the first `task:updated` for a task has nothing to withhold (no `sent`
  //     revs yet), so a brand-new task always arrives as complete as an app-facing
  //     row gets (appTaskRow) — which is how a consumer with no row for it ever
  //     gets one from the stream alone;
  //   - `bulk_rev` stamps every event with the write count of each withheld
  //     column, so a consumer whose copy came from an older rev can tell (its
  //     own stamp won't match) and refetch the row instead of merging into it.
  emitTask(taskOrId: string | TaskRow) {
    const task = typeof taskOrId === 'string' ? this.getTask(taskOrId) : taskOrId;
    if (!task) return;
    this.emit('task:updated', this.taskUpdatePayload(task));
  }

  taskUpdatePayload(task: TaskRow) {
    const row = this.appTaskRow(task);
    let st = this.bulkRevs.get(task.id);
    if (!st) {
      st = { rev: {}, sent: {} };
      for (const f of BULK_TASK_FIELDS) {
        st.rev[f] = 0;
        st.sent[f] = -1; // nothing sent yet: the first payload carries all of them
      }
      this.bulkRevs.set(task.id, st);
    }
    const out: Record<string, unknown> = {};
    const bag = row as unknown as Record<string, unknown>;
    for (const k of Object.keys(bag)) {
      if (!BULK_TASK_FIELDS.includes(k)) out[k] = bag[k];
    }
    for (const f of BULK_TASK_FIELDS) {
      if (!(f in bag)) continue; // not the app's to see at all (appTaskRow)
      if (st.sent[f] === st.rev[f]) continue; // unchanged since our last event
      out[f] = bag[f] ?? null;
      st.sent[f] = st.rev[f];
    }
    out.bulk_rev = { ...st.rev };
    return out;
  }

  // The live token/cost counters of a task, as their own small event, throttled
  // to USAGE_EVENT_INTERVAL_MS with a trailing emit (so the value that lands
  // last is always the current one, not whichever one the throttle swallowed).
  //
  // This is not a `task:updated` event because it is sent once per assistant
  // message. A task row has `request_text`, which stores the human's pasted
  // screenshots as inline `data:` URIs, and `pending_payload`, so a whole row
  // can be megabytes, sent hundreds of times a turn to report that a counter
  // increased. The renderer merges these counters into the row it already has
  // (App.tsx / RequestWindow.tsx). A missed event does no harm, because the
  // next one contains the whole current total.
  emitUsage(taskId: string) {
    let st = this.usageEmits.get(taskId);
    if (!st) {
      st = { last: 0, timer: null };
      this.usageEmits.set(taskId, st);
    }
    const emit = () => {
      if (st.timer) clearTimeout(st.timer);
      st.timer = null;
      st.last = now();
      const t = this.getTask(taskId);
      if (!t) {
        this.usageEmits.delete(taskId); // deleted task: stop tracking it
        return;
      }
      this.emit('task:usage', {
        taskId: t.id,
        tokens_used: t.tokens_used || 0,
        cache_read_tokens: t.cache_read_tokens || 0,
        input_tokens: t.input_tokens || 0,
        output_tokens: t.output_tokens || 0,
        cache_creation_tokens: t.cache_creation_tokens || 0,
        context_tokens: t.context_tokens || 0,
        cost_usd: t.cost_usd || 0,
        current_turn_tokens_used: t.current_turn_tokens_used,
        current_turn_cache_read_tokens: t.current_turn_cache_read_tokens,
        current_turn_input_tokens: t.current_turn_input_tokens,
        current_turn_output_tokens: t.current_turn_output_tokens,
        current_turn_cache_creation_tokens: t.current_turn_cache_creation_tokens,
        current_turn_cost_usd: t.current_turn_cost_usd,
      });
    };
    const since = now() - st.last;
    if (since >= USAGE_EVENT_INTERVAL_MS) return emit();
    if (!st.timer) st.timer = setTimeout(emit, USAGE_EVENT_INTERVAL_MS - since);
  }

  // One line of the `podman build` a task's next turn is waiting on
  // (ensureContainer's 'building_image' phase), appended to that build's tail and
  // pushed to the conversation as a `task:image_build` snapshot — the whole tail
  // each time, so a window that opens mid-build renders the same box as one that
  // watched it from the first line.
  //
  // The first line goes out at once, so the box appears as soon as the build has
  // anything to say; the flood that follows is coalesced into one event per
  // IMAGE_BUILD_EVENT_INTERVAL_MS.
  appendImageBuildLog(taskId: string, line: string) {
    this.imageBuildLogs.append(taskId, line);
  }

  // The tail of the build a task is waiting on right now, or '' when it isn't
  // waiting on one. Read by the app to seed its box (a window opened mid-build
  // has missed every event so far), and to recover if the event stream shed one.
  imageBuildLog(taskId: string) {
    return this.imageBuildLogs.text(taskId);
  }

  // Show the agent display of `container` in the app for the rest of this turn
  // (settings.agentDisplay, agent-display.ts). Each changed frame goes out as a
  // `task:display` event, and the last one is kept for displayFrame.
  startDisplayCapture(taskId: string, container: string, { desktop = false }: { desktop?: boolean } = {}) {
    this.stopDisplayCapture(taskId);
    const entry: DisplayCapture = {
      container,
      frame: null,
      video: null,
      stop: captureAgentDisplay(container, (frame) => {
        entry.frame = frame;
        this.emit('task:display', { taskId, frame });
      }, { desktop }),
    };
    this.displayCaptures.set(taskId, entry);
  }

  // Whether turns run on the GNOME desktop (settings.agentDesktop). It only
  // means anything with the agent display on, since the desktop is shown there.
  wantsDesktop() {
    const { agentDisplay, agentDesktop } = readSettings(this.config.settingsFile);
    return agentDisplay && agentDesktop;
  }

  stopDisplayCapture(taskId: string) {
    const entry = this.displayCaptures.get(taskId);
    if (!entry) return;
    this.stopDisplayVideo(entry);
    entry.stop();
    this.displayCaptures.delete(taskId);
    if (entry.frame) this.emit('task:display', { taskId, frame: null });
  }

  // The agent display's last frame for a task whose turn is running now, or null.
  // Read by the app to seed its tile: a window opened mid-turn has missed the
  // events so far, and a screen that stops changing sends no more of them.
  displayFrame(taskId: string) {
    return this.displayCaptures.get(taskId)?.frame ?? null;
  }

  // Someone is watching the agent display as video: record it, with its sound,
  // for at least DISPLAY_VIDEO_LEASE_MS more (captureDisplayVideo). The app
  // calls this when the display is enlarged and again every few seconds while
  // it stays enlarged, and the recording stops once nobody has called it for
  // that long, which also covers a window that closed without saying so. Each
  // media fragment goes out as a `task:display_video` event, numbered by `seq`
  // within this recording's `stream` and marked when it starts with a
  // keyframe, and the init segment and the fragments since the last keyframe
  // are kept for displayVideo. Returns false when no turn is running.
  watchDisplayVideo(taskId: string): boolean {
    const capture = this.displayCaptures.get(taskId);
    if (!capture) return false;
    if (!capture.video) {
      const video: DisplayVideo = {
        stream: ++this.displayStreams,
        header: null,
        fragments: [],
        seq: 0,
        watchedAt: now(),
        stop: () => {},
        timer: setInterval(() => {
          if (now() - video.watchedAt > DISPLAY_VIDEO_LEASE_MS) this.stopDisplayVideo(capture);
        }, DISPLAY_VIDEO_LEASE_MS / 2),
      };
      video.timer.unref();
      video.stop = captureDisplayVideo(
        capture.container,
        (header) => {
          video.header = header.toString('base64');
        },
        (data, keyframe) => {
          const fragment = { seq: ++video.seq, data: data.toString('base64') };
          // A player can only start at a keyframe, so what is kept starts at
          // the newest one. The cap only matters if keyframes stopped arriving,
          // and then a late player waits for the next one rather than this
          // growing.
          if (keyframe) video.fragments = [fragment];
          else if (video.fragments.length > 0 && video.fragments.length < MAX_DISPLAY_FRAGMENTS) video.fragments.push(fragment);
          else video.fragments = [];
          this.emit('task:display_video', { taskId, stream: video.stream, ...fragment, keyframe });
        },
      );
      capture.video = video;
    }
    capture.video.watchedAt = now();
    return true;
  }

  stopDisplayVideo(capture: DisplayCapture) {
    if (!capture.video) return;
    clearInterval(capture.video.timer);
    capture.video.stop();
    capture.video = null;
  }

  // What a player of the agent display's video needs to start: the
  // recording's `stream` number, its init segment, and the fragments since its
  // last keyframe. Read by the app when it starts watching, when a
  // `task:display_video` event names a stream it has not started, and after
  // the event stream shed events. Stream 0 means nothing is being recorded.
  displayVideo(taskId: string): DisplayVideoStream {
    const video = this.displayCaptures.get(taskId)?.video;
    if (!video?.header) return { stream: video?.stream ?? 0, header: null, fragments: [] };
    const { stream, header, fragments } = video;
    return { stream, header, fragments };
  }

  // Drop a build's tail once it's over (either way), and say so, so the box goes
  // away with the build it belonged to and the next build starts on an empty one.
  resetImageBuildLog(taskId: string) {
    if (!this.imageBuildLogs.text(taskId)) return;
    this.imageBuildLogs.reset(taskId);
    this.emit('task:image_build', { taskId, log: '' });
  }

  // Note: does NOT touch `updated_at` — that only advances on a turn-take
  // (human -> ai / ai -> human), not on every field write (token counters,
  // container bookkeeping, …). Callers that mark a turn-take
  // pass `updated_at: now()` explicitly alongside their other fields.
  updateTask(id: string, fields: Updateable<Database['task']>) {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    this.db.run(q.updateTable('task').set(fields).where('id', '=', id));
    // The single funnel for writes to a task row, so it's also where a fat
    // column earns its way back into the next `task:updated` (emitTask). A task
    // we've never emitted has no entry yet — its first payload is complete
    // regardless.
    const st = this.bulkRevs.get(id);
    if (st) for (const k of keys) if (k in st.rev) st.rev[k]++;
  }

  enqueueTurn(taskId: string, reason: TurnReason, prompt: string) {
    const id = randomUUID().slice(0, 8);
    this.db
      .run(
        q.insertInto('turn').values({
          id, task_id: taskId, reason, prompt, status: 'queued', enqueued_at: now(),
        }),
      );
    return id;
  }

  updateTurn(id: string, fields: Updateable<Database['turn']>) {
    if (!Object.keys(fields).length) return;
    this.db.run(q.updateTable('turn').set(fields).where('id', '=', id));
  }

  insertSignal(taskId: string, sig: Signal) {
    this.db.run(
      q.insertInto('signal').values({
        task_id: taskId, type: sig.type,
        payload: JSON.stringify(sig.payload ?? {}), created_at: now(),
      }),
    );
  }

  // ---- suggested follow-up requests (mcp-contract.md §4.3b) ----------------

  // Persist one suggest_task advert. `comment_id` is a thread id (same meaning
  // as everywhere else in the protocol) — only attached if it actually
  // resolves to one of this task's own threads, so a stale/foreign id just
  // falls back to a general (turn-linked) suggestion rather than erroring the
  // turn out.
  insertTaskSuggestion(taskId: string, p: SignalPayloads['suggest_task']) {
    if (!p || !String(p.title || '').trim() || !String(p.request_text || '').trim()) return undefined;
    const task = this.requireTask(taskId);
    let commentId = null;
    if (typeof p.comment_id === 'string' && p.comment_id) {
      const th = this.db.get(
        q.selectFrom('thread').select('id').where('id', '=', p.comment_id).where('task_id', '=', taskId),
      );
      if (th) commentId = th.id;
    }
    const id = randomUUID().slice(0, 8);
    this.db.run(
      q.insertInto('task_suggestion').values({
        id, task_id: taskId, turn_id: this.runningTurnId(taskId), comment_id: commentId,
        title: String(p.title).trim(), request_text: String(p.request_text),
        base_branch: p.base_branch || task.base_branch, created_at: now(),
      }),
    );
    const suggestion = this.getTaskSuggestion(id);
    this.emit('task_suggestion:added', { taskId, suggestion });
    // A comment-anchored suggestion renders inline in its thread (ThreadCard),
    // so it rides the same thread:updated invalidation ReviewView/RequestDetail
    // already reload on, rather than a bespoke listener.
    if (commentId) this.emit('thread:updated', { taskId, threadId: commentId });
    return id;
  }

  getTaskSuggestion(id: string) {
    return this.db.get(q.selectFrom('task_suggestion').selectAll().where('id', '=', id));
  }

  listTaskSuggestions(taskId: string) {
    return this.db.all(
      q.selectFrom('task_suggestion').selectAll().where('task_id', '=', taskId).orderBy('created_at'),
    );
  }

  // Human-triggered only (never the agent): turn a suggestion into a real
  // DRAFT task in the same project, pre-filled from the agent's suggested
  // fields — exactly what "New request" itself creates, so the human gets the
  // same edit/save-draft/submit compose form rather than anything created
  // directly. Idempotent re-click (the button becomes a link once
  // created_task_id is set, but a stale double-invoke shouldn't file a
  // second draft) as long as that draft hasn't since been deleted.
  createTaskFromSuggestion(suggestionId: string) {
    const sug = this.getTaskSuggestion(suggestionId);
    if (!sug) throw new Error('no such suggestion');
    if (sug.created_task_id && this.getTask(sug.created_task_id)) return sug.created_task_id;
    const source = this.getTask(sug.task_id);
    if (!source) throw new Error('the request this was suggested from no longer exists');
    const draftId = this.createDraft({ projectId: source.project_id });
    this.updateDraft(draftId, {
      title: sug.title,
      requestText: sug.request_text,
      baseBranch: sug.base_branch || source.base_branch,
    });
    this.db.run(
      q.updateTable('task_suggestion').set({ created_task_id: draftId }).where('id', '=', suggestionId),
    );
    const suggestion = this.getTaskSuggestion(suggestionId);
    this.emit('task_suggestion:updated', { taskId: sug.task_id, suggestion });
    if (sug.comment_id) this.emit('thread:updated', { taskId: sug.task_id, threadId: sug.comment_id });
    return draftId;
  }

  // Human-triggered only: decline a suggestion without filing it. Reversible
  // (setTaskSuggestionDismissed(id, false) un-dismisses it) — unlike
  // createTaskFromSuggestion this never touches another task, so there's
  // nothing else to undo.
  setTaskSuggestionDismissed(suggestionId: string, dismissed: boolean) {
    const sug = this.getTaskSuggestion(suggestionId);
    if (!sug) throw new Error('no such suggestion');
    this.db.run(
      q.updateTable('task_suggestion').set({ dismissed: dismissed ? 1 : 0 }).where('id', '=', suggestionId),
    );
    const suggestion = this.getTaskSuggestion(suggestionId);
    this.emit('task_suggestion:updated', { taskId: sug.task_id, suggestion });
    if (sug.comment_id) this.emit('thread:updated', { taskId: sug.task_id, threadId: sug.comment_id });
    return suggestion;
  }
}
