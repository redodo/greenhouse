import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  Account,
  ActivityItem,
  Message,
  Project,
  Task,
  TaskSuggestion,
  Thread,
} from './env';
import ReviewView, { ThreadCard, ThreadLocation, type ReviewTab, type ReviewMeta } from './ReviewView';
import ErrorBoundary from './ErrorBoundary';
import {
  useActivity,
  useImageBuildLog,
  useThinking,
  useDisplayFrame,
  ActivityPeek,
  ActivitySheet,
  TurnActivity,
  WorkedLabel,
  fmtTokens,
} from './ActivityPane';
import { LIFECYCLE_COLORS } from './lifecycle';
import { HeaderChip, type HeaderChipRow } from './HeaderChip';
import { DiffStat } from './diff-stat';
import { agentStatus, buildingImage } from './agent-status';
import {
  countComments,
  hasNoDiff,
  hasReviewableHead,
  shouldShowLiveActivity,
  splitTurnActivity,
  suggestionsFor,
} from './request-derived';
import { TaskSuggestionStrip } from './TaskSuggestion';
import { Markdown } from './markdown';
import { LiveRevisionButton } from './LiveRevision';
import { BranchIcon, CommitIcon, IntegratedIcon } from './icons';
import { splitAttachments, useAttachments } from './attachments';
import { useStickyHead } from './sticky-head';
import { TabBody } from './tab-body';
import { clampScrollerToContent } from './overlay-scrollbars';
import { DrawingSinkProvider } from './drawing';
import { ThreadSnippet, type ThreadCode } from './thread-code';
import { SplitButton } from './split-button';
import { playActionSound } from './sounds';
import { loadComposerDraft, saveComposerDraft } from './composer-draft';
import ConversationComposer from './ConversationComposer';
import ConfirmDialog from './confirm-dialog';
import { overlayHoldsKeyboard } from './overlay-escape';
import { useActionError, type ActionError } from './action-error';
import { defaultAccount, hasAccountChoice, isLoginExpired } from './accounts';
import { useHoverTip } from './hover-tip';
import { useStatusControls } from './titlebar-status';

// The task's linear conversation: backfills from getConversation, then appends
// 'message:added' events and applies 'message:updated' ones in place (e.g. a
// questions/submission message's cost getting filled in once the turn's own
// total_cost_usd is actually known — see finalizeTurnCost in the orchestrator).
// Also read by the project overview's cards (ProjectOverview.tsx).
export function useConversation(taskId: string): {
  messages: Message[];
  suggestions: TaskSuggestion[];
  loading: boolean;
} {
  const [messages, setMessages] = useState<Message[]>([]);
  const [suggestions, setSuggestions] = useState<TaskSuggestion[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setMessages([]);
    setSuggestions([]);
    setLoading(true);
    window.api.getConversation(taskId).then((r) => {
      if (!alive) return;
      setMessages(r.messages);
      setSuggestions(r.suggestions ?? []);
      setLoading(false);
    });
    const off = window.api.onEvent(({ name, data }) => {
      if (name === 'message:added' && data.taskId === taskId) {
        setMessages((prev) => [...prev, data.message as Message]);
      } else if (name === 'message:updated' && data.taskId === taskId) {
        const updated = data.message as Message;
        setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      } else if (name === 'task_suggestion:added' && data.taskId === taskId) {
        setSuggestions((prev) => [...prev, data.suggestion as TaskSuggestion]);
      } else if (name === 'task_suggestion:updated' && data.taskId === taskId) {
        const updated = data.suggestion as TaskSuggestion;
        setSuggestions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      }
    });
    return () => {
      alive = false;
      off();
    };
  }, [taskId]);
  return { messages, suggestions, loading };
}

// Which of `keys` just arrived live and are worth animating in. Suppresses the
// initial populate (empty → loaded) and the empty → loaded step after a
// task/tab switch — those aren't live arrivals, so replaying a mount keyframe
// across the whole timeline would just be a cascade of noise (same reason the
// request list skips its entrance on a project switch). Once the list has been
// non-empty at least once, any key absent from the previous render counts as a
// live arrival. Reads its ref during render and advances it after commit, so a
// StrictMode double-invoke stays consistent.
export function useFreshEntries(keys: string[]): Set<string> {
  const prev = useRef<Set<string>>(new Set());
  const fresh = new Set<string>();
  if (prev.current.size > 0) {
    for (const k of keys) if (!prev.current.has(k)) fresh.add(k);
  }
  useEffect(() => {
    prev.current = new Set(keys);
  });
  return fresh;
}

// Tab order for the GitHub-PR-style nav, shared with the h/l shortcut below.
const REVIEW_TABS: ReviewTab[] = ['conversation', 'commits', 'checks', 'files'];

// Scroll offset of each tab of each request, so coming back to a tab puts it
// where it was left. Each tab scrolls in a box of its own (TabBody), mounted
// when the tab is shown, so an offset belongs to one tab: the conversation
// stays where it was read to while the diff is scrolled, and either comes back
// to its own place, after a switch to another tab and after a switch to another
// request. Module-level rather than component state: it's write-heavy (every
// scroll tick) and read only when a tab mounts, so it doesn't need to trigger
// re-renders.
// Stored as an absolute offset from the *top* — deliberately not "distance
// from the bottom": that alternative keeps a view pinned to the bottom as
// content below it grows, but also means anything expanding (an activity box,
// a conversation still loading in) shifts a view that isn't at the bottom,
// which reads as the page jumping around for no reason. Top-anchored trades
// that away for a scroll position that only ever moves when the user
// actually scrolls it.
// In-session cache only; a tab not yet visited this session falls back to the
// offset stored for it on the task row (see the restore below), with no
// separate hydration step, so there's nothing to race against the task's own
// load.
const scrollMemory = new Map<string, number>();
const scrollKey = (taskId: string, tab: ReviewTab): string => `${taskId}:${tab}`;
// The task-row column the tab's offset is stored on, one per tab (db.ts).
const storedScroll = (task: Task, tab: ReviewTab): number | null => task[`${tab}_scroll_top`];

// How long after a send the conversation keeps itself at the foot of the pane,
// so the message rendering a moment later is scrolled to as well. See
// scrollToLatest below.
const FOLLOW_BOTTOM_MS = 1200;

/** The offset at which a scroller shows the end of its content. */
const bottomOf = (el: HTMLElement): number => Math.max(0, el.scrollHeight - el.clientHeight);

const fmtStamp = (ts: number): string =>
  new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

const KIND_LABEL: Record<Message['kind'], string> = {
  request: 'requested',
  answer: 'answered',
  review: 'reviewed',
  rebase: 'triggered a rebase',
  questions: 'needs clarification',
  reply: 'replied',
  submission: 'submitted for review',
  commits: 'committed', // rendered by CommitsAction, not MessageCard; here for type completeness
  integration: 'integrated', // rendered by TimelineAction, not MessageCard; here for type completeness
};

function parsePayload(msg?: Message): any {
  if (!msg) return {};
  try {
    return JSON.parse(msg.payload || '{}');
  } catch {
    return {};
  }
}

// One time-stamped comment in the conversation. The activity that prepared an
// agent's reply is its own standalone card in the timeline (see the 'activity'
// branch in the render loop below), not nested in here; review messages still
// carry their code threads — each with the code it was left on.
export function MessageCard({
  msg,
  threads,
  threadCode,
  suggestions,
  taskId,
  projectId,
  readOnly,
  onOpenFiles,
  entering,
}: {
  msg: Message;
  threads: Thread[];
  // Each thread's commented lines, keyed by thread id (ReviewMeta.threadCode).
  threadCode?: Record<string, ThreadCode>;
  suggestions: TaskSuggestion[];
  taskId: string;
  projectId?: string;
  readOnly: boolean;
  onOpenFiles: () => void;
  entering?: boolean;
}): React.ReactElement {
  const payload = parsePayload(msg);
  // A submission records the commit it was made at, which is where a doc link in
  // it that was stored without being rewritten resolves (Markdown's `docBase`).
  const head: unknown = payload.head_commit;
  const docBase =
    projectId && typeof head === 'string' && head
      ? { projectId, revision: head, dir: '' }
      : undefined;
  const questions: { id: string; text: string }[] = payload.questions || [];
  const commits: { sha?: string; subject?: string }[] = payload.commits || [];
  const msgThreads = threads.filter((t) => (payload.threadIds || []).includes(t.id));
  return (
    <div className={`msg-card ${msg.author} ${entering ? 'entering' : ''}`}>
      <div className="msg-card-head">
        <span className={`msg-card-who ${msg.author}`}>{msg.author === 'human' ? 'You' : 'Agent'}</span>
        <span className="msg-card-kind">{KIND_LABEL[msg.kind] ?? msg.kind}</span>
        <span className="msg-card-time" title={new Date(msg.created_at).toLocaleString()}>
          {fmtStamp(msg.created_at)}
        </span>
      </div>
      {msg.body?.trim() ? (
        <div className="msg-card-body msg-md">
          <Markdown source={msg.body} docBase={docBase} />
        </div>
      ) : msgThreads.length === 0 && questions.length === 0 ? (
        <div className="msg-card-body empty">
          {msg.kind === 'review' ? 'Submitted review comments.' : '—'}
        </div>
      ) : null}
      {questions.length > 0 && (
        <ul className="msg-card-questions">
          {questions.map((q) => (
            <li key={q.id}>{q.text}</li>
          ))}
        </ul>
      )}
      {/* @deprecated 2026-08-20 — the one commit list in the conversation that is
          not a foldable CommitsAction box, and the only one that can't be: it has
          no changelog header to hang a count toggle off. It renders for messages
          recorded before f8d3f35, when submit_for_review/reply_to_comment still
          self-reported their commits in the message payload; every commit listing
          since is its own `kind: 'commits'` timeline item. Safe to remove once no
          install has conversations from before that. */}
      {commits.length > 0 && (
        <div className="msg-card-commits">
          {commits.map((c, i) => (
            <span key={c.sha ?? i}>
              <code>{(c.sha || '').slice(0, 7)}</code> {c.subject}
            </span>
          ))}
        </div>
      )}
      <TaskSuggestionStrip suggestions={suggestions} />
      {msgThreads.length > 0 && (
        <div className="msg-card-threads">
          {msgThreads.map((t) => (
            <ConvoThread
              key={t.id}
              thread={t}
              code={threadCode?.[t.id]}
              taskId={taskId}
              readOnly={readOnly}
              onOpenFiles={onOpenFiles}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// One review thread in the conversation: where it is, the code it's on, then the
// discussion — a single block, fused by the shared borders in `.convo-item`.
// Resolved threads collapse to their summary bar, and the snippet collapses with
// them (a closed conversation shouldn't spend the timeline's height on code);
// expanding the card brings it back, so ThreadCard reports its collapsed-ness
// here rather than this deciding it a second time.
function ConvoThread({
  thread,
  code,
  taskId,
  readOnly,
  onOpenFiles,
}: {
  thread: Thread;
  code: ThreadCode | undefined;
  taskId: string;
  readOnly: boolean;
  onOpenFiles: () => void;
}): React.ReactElement {
  // Seeded from the thread's own status so a resolved thread never renders its
  // snippet for a frame before the card reports back.
  const [collapsed, setCollapsed] = useState(thread.status === 'resolved');
  return (
    <div className="convo-item">
      {/* A coarser anchor has less to say about where it is: a file-level
          thread names only the file, a commit-level one only the commit
          (review-view.md §2). Shared with the submit form's pending-comment
          list, which says where a comment is the same way. */}
      <button className="convo-loc" onClick={onOpenFiles} title="Open in Files changed">
        <ThreadLocation thread={thread} />
      </button>
      {!collapsed && <ThreadSnippet taskId={taskId} thread={thread} code={code} />}
      {/* refreshes ride the thread:updated events ReviewView already handles */}
      <ThreadCard
        thread={thread}
        taskId={taskId}
        onReload={() => {}}
        readOnly={readOnly}
        code={code}
        onCollapsedChange={setCollapsed}
      />
    </div>
  );
}

// Render a short one-line action string with `backtick` spans turned into
// inline <code>, without pulling in the full block Markdown renderer — a
// timeline action is a single inline sentence, not a comment body.
function inlineCode(text: string): React.ReactNode {
  return text
    .split('`')
    .map((seg, i) => (i % 2 === 1 ? <code key={i}>{seg}</code> : <React.Fragment key={i}>{seg}</React.Fragment>));
}

// A base-branch / rebase event, rendered as a compact GitHub-style timeline
// action — a branch-icon node on the conversation's rail plus one muted line +
// time — sitting between the comment cards rather than as a full card of its
// own. New messages carry a structured payload ({event, from, to}); older ones
// fall back to their sentence body.
function TimelineAction({ msg, entering }: { msg: Message; entering?: boolean }): React.ReactElement {
  const payload = parsePayload(msg);
  const who = msg.author === 'human' ? 'You' : 'Agent';
  // The "adopted / merged" events are the work landing back in the human's repo —
  // a distinct, terminal moment, so they get a success-tinted check node rather
  // than the branch-icon rail the base/rebase actions share.
  const integration = payload.event === 'adopted' || payload.event === 'merged';
  let text: React.ReactNode;
  if (payload.event === 'base-change') {
    text = (
      <>
        changed the base branch from <code>{payload.from}</code> to <code>{payload.to}</code>
      </>
    );
  } else if (payload.event === 'base-moved') {
    text = (
      <>
        triggered rebase onto <code>{payload.to}</code>
      </>
    );
  } else if (payload.event === 'merged') {
    text = (
      <>
        merged this into <code>{payload.branch}</code>
      </>
    );
  } else if (payload.event === 'adopted') {
    text = (
      <>
        adopted this as branch <code>{payload.branch}</code>
      </>
    );
  } else {
    // Legacy message with no structured payload: lowercase the sentence's first
    // letter so it reads on from "You …", keeping its `code` spans.
    const body = (msg.body || 'triggered a rebase').replace(/^./, (c) => c.toLowerCase());
    text = inlineCode(body);
  }
  return (
    <div className={`timeline-action${entering ? ' entering' : ''}`}>
      <span
        className={`timeline-action-icon${integration ? ' integration' : ''}`}
        aria-hidden="true"
      >
        {integration ? <IntegratedIcon /> : <BranchIcon />}
      </span>
      <span className="timeline-action-text">
        <span className="timeline-action-who">{who}</span> {text}
      </span>
      <span className="timeline-action-time" title={new Date(msg.created_at).toLocaleString()}>
        {fmtStamp(msg.created_at)}
      </span>
    </div>
  );
}

// The orchestrator-derived commit changelog, rendered as a GitHub-style timeline
// item: a commit node on the rail, a header line ("Agent pushed 2 commits" /
// "Agent force-pushed 2 commits from `abc1234` to `def5678`"), and the commit
// list beneath, which folds away behind that count in every one of the three
// listings (see `showBox`).
// The commits are computed host-side from the branch — the agent no longer
// self-reports them — so this always reflects what actually landed.
//
// Each push lists only the commits it introduced (the orchestrator scopes a
// force-push's list to the commits after the point history diverged, and every
// listing to the ones above base — a rebase onto a moved base moves the branch
// over commits that are base's own work, not the task's), so a given
// commit appears in exactly one listing. A commit later superseded by a rewrite
// stays in the listing that first pushed it, rendered struck through in place
// rather than hidden — that's how a dropped commit remains visible. Each commit
// row opens that commit's diff in Files changed, exactly like the Commits tab.
//
// A superseded commit's diff can only be shown while the task's clone is alive —
// git keeps the orphaned objects around during review, but Adopt/Merge fetch only
// the final chain into the host repo and then destroy the clone, so afterward
// those commits are genuinely gone. Rather than preserve them (dead-object refs in
// the user's repo = noise + complexity), we just stop linking them once the task
// is integrated: `orphansAvailable` is false then, and superseded rows render as
// plain, non-clickable text. Live commits stay clickable regardless (they survive
// in the host repo).
//
// The `auto-rebased` action is the special case a Merge triggers when the base
// moved out from under the task: the system rebases the work onto the base tip,
// so its commits get brand-new hashes and land in the merge as-is. It reads
// "Auto-rebased N commits upon `base`" (no actor — the system did it), and is the
// one listing whose box does not start open: it does so only when these commits
// are the ones in the final merge (see `inFinalMerge`).
export function CommitsAction({
  msg,
  liveShas,
  orphansAvailable,
  onOpenCommit,
  entering,
}: {
  msg: Message;
  liveShas: Set<string> | null;
  orphansAvailable: boolean;
  onOpenCommit: (sha: string) => void;
  entering?: boolean;
}): React.ReactElement {
  const payload = parsePayload(msg);
  const who = msg.author === 'human' ? 'You' : 'Agent';
  const autoRebased = payload.action === 'auto-rebased';
  const commits: { sha?: string; shortSha?: string; subject?: string }[] = payload.commits || [];
  const n = commits.length;
  // Until we know the current chain (meta still loading), assume every commit is
  // live rather than flashing them all as hidden.
  const isOrphan = (sha?: string): boolean => !!liveShas && !!sha && !liveShas.has(sha);
  // A row is clickable only if its diff can still be resolved: live commits always,
  // superseded ones only while the clone exists (i.e. before Adopt/Merge).
  const linkable = (sha?: string): boolean => !!sha && (orphansAvailable || !isOrphan(sha));
  // Are these commits the ones the final merge landed? (an auto-rebase's are.)
  const inFinalMerge = !liveShas || commits.some((c) => c.sha && liveShas.has(c.sha));
  // Every listing's box folds away behind its underlined count. What differs is
  // only where it starts: a push/force-push opens showing every commit it
  // introduced — including any later superseded by a rewrite, struck through in
  // place, since each commit appears in exactly the push that added it and
  // hiding it there would lose it — while an auto-rebase opens only when its
  // commits are the ones in the final merge. `expanded` is null until the human
  // clicks, and an explicit boolean after; that's also the flag the collapse
  // animation is gated on, so a default that changes under us (liveShas arriving
  // with the review meta) still snaps rather than playing a fold nobody asked for.
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const showBox = expanded ?? (autoRebased ? inFinalMerge : true);

  const count = n === 1 ? '1 commit' : `${n} commits`;
  const countEl = n > 0 ? (
    <button
      type="button"
      className="timeline-commits-toggle"
      aria-expanded={showBox}
      onClick={() => setExpanded(!showBox)}
      title={showBox ? 'Hide these commits' : 'Show these commits'}
    >
      {count}
    </button>
  ) : (
    count
  );
  const header: React.ReactNode = autoRebased ? (
    <>
      Auto-rebased {countEl}
      {payload.base ? (
        <>
          {' '}
          upon <code>{payload.base}</code>
        </>
      ) : null}
    </>
  ) : payload.action === 'force-pushed' ? (
    <>
      force-pushed {countEl}
      {payload.fromShort && payload.toShort ? (
        <>
          {' '}
          from <code>{payload.fromShort}</code> to <code>{payload.toShort}</code>
        </>
      ) : null}
    </>
  ) : (
    <>pushed {countEl}</>
  );
  return (
    <div className={`timeline-commits${entering ? ' entering' : ''}`}>
      <div className="timeline-action">
        <span className="timeline-action-icon" aria-hidden="true">
          {autoRebased ? <BranchIcon /> : <CommitIcon />}
        </span>
        <span className="timeline-action-text">
          {autoRebased ? header : <><span className="timeline-action-who">{who}</span> {header}</>}
        </span>
        <span className="timeline-action-time" title={new Date(msg.created_at).toLocaleString()}>
          {fmtStamp(msg.created_at)}
        </span>
      </div>
      {/* The box stays mounted whichever way the toggle is set, so folding it is
          a height/padding/border collapse CSS can animate (and reverse mid-flight)
          rather than an unmount with nothing left to transition — see the
          `.timeline-commits-list` rules. `no-anim` until the first click is what
          keeps a late-arriving default snapping rather than folding. */}
      {n > 0 && (
        <ul
          className={`timeline-commits-list${showBox ? '' : ' collapsed'}${
            expanded === null ? ' no-anim' : ''
          }`}
        >
          {commits.map((c, i) => {
            const orphan = isOrphan(c.sha);
            const inner = (
              <>
                <code>{c.shortSha || (c.sha || '').slice(0, 7)}</code>
                <span className="timeline-commit-subject">{c.subject}</span>
              </>
            );
            return (
              <li key={c.sha ?? i}>
                {linkable(c.sha) ? (
                  <button
                    type="button"
                    className={`timeline-commit${orphan ? ' superseded' : ''}`}
                    onClick={() => c.sha && onOpenCommit(c.sha)}
                    title="View this commit's changes"
                  >
                    {inner}
                  </button>
                ) : (
                  <span
                    className="timeline-commit superseded gone"
                    title="Superseded by a later force-push — no longer available now that the task has been integrated"
                  >
                    {inner}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const CONTEXT_POPOVER_CLOSE_MS = 100;

// The subhead's `model:` badge. Its text is the alias the human picked
// ('opus', 'fable'), which says nothing about the version that actually ran, so
// hovering it shows the exact model id Claude Code reported for this session
// (`resolved_model`, recorded by Orchestrator#recordModelInfo). A request whose
// agent process has never started has no resolved id yet; the badge then
// renders plain, with nothing to hover.
// Joined to the top of the reply box while no agent is signed in, since replying
// is what cannot run without one. It reads App's publication rather than a
// prop: a popout has no App, so it shows nothing there, as it did when App
// drew it across the top of the detail pane.
function NoAgentNotice(): React.ReactElement | null {
  const controls = useStatusControls();
  if (!controls || controls.tokenOk) return null;
  return (
    <div className="banner composer-notice" onClick={controls.openConfig}>
      No agent signed in. Tasks can’t run. Click to add an account.
    </div>
  );
}

function ModelBadge({ task }: { task: Task }): React.ReactElement {
  const resolved = task.resolved_model;
  const tip = useHoverTip<HTMLSpanElement>(`exact model: ${resolved ?? ''}`, {
    placement: 'below',
    align: 'center',
  });
  if (!resolved) return <span className="base">model: {task.model}</span>;
  return (
    <span className="base model-badge" {...tip.triggerProps}>
      model: {task.model}
      {tip.tip}
    </span>
  );
}

// Hover popover for the header's "context: N dir(s)" badge, listing the
// actual dirs. Portaled to <body> and positioned from the trigger's live
// bounding rect rather than nested in the DOM: on scroll the subhead is
// absolutely repositioned (the FLIP beside the title) inside the sticky
// header, which a nested popover would ride along with / get clipped by.
// Anchored to the trigger's right edge (it sits near the header's right
// side) so it grows leftward with its content instead of guessing a width.
function ContextDirsBadge({ dirs }: { dirs: string[] }): React.ReactElement {
  const triggerRef = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>();

  const show = (): void => {
    clearTimeout(closeTimer.current);
    setClosing(false);
    const r = triggerRef.current?.getBoundingClientRect();
    if (!r) return;
    setPos({ top: r.bottom + 6, right: Math.max(12, window.innerWidth - r.right) });
  };
  const hide = (): void => {
    setClosing(true);
    closeTimer.current = setTimeout(() => {
      setPos(null);
      setClosing(false);
    }, CONTEXT_POPOVER_CLOSE_MS);
  };
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  return (
    <span className="base context-badge" ref={triggerRef} onMouseEnter={show} onMouseLeave={hide}>
      context: {dirs.length} dir(s)
      {pos &&
        createPortal(
          <div
            className={`context-popover ${closing ? 'closing' : ''}`}
            style={{ top: pos.top, right: pos.right }}
            role="tooltip"
            onMouseEnter={show}
            onMouseLeave={hide}
          >
            <ul>
              {dirs.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          </div>,
          document.body,
        )}
    </span>
  );
}

// Inline base-branch editor for the subhead: click the `base:` badge to swap it
// for this branch-autocomplete input (same widget as the compose forms). Commit
// on Enter / choosing a suggestion / blur; Escape cancels. A single-shot
// `committed` guard keeps the trailing blur from re-firing after Enter/choose.
// The lifecycles that still have a container behind them, i.e. what the Terminal
// action needs (Orchestrator's LIVE_CONTAINER_LIFECYCLES). An integrated request
// has none left.
const HAS_CONTAINER = ['WORKING', 'AWAITING_REVIEW', 'REBASING'];

export function hasLiveContainer(task: Task): boolean {
  return !!task.container && HAS_CONTAINER.includes(task.lifecycle);
}

// Icon-only header action, left of Abandon: opens a shell in this request's
// container, in the *human's own* terminal emulator (Configuration → Code review
// → Terminal emulator). The reviewer's way to just run something themselves —
// the container has the clone and the project's whole toolchain — instead of
// spending a review comment and an agent turn on it.
//
// The container is `podman pause`d between turns, so the orchestrator thaws it
// and holds it thawed for as long as the launched shell lives (beginTerminal /
// endTerminal). Everything the shell does is the human's business: it inherits
// the container's forced commit identity, so a commit made from it looks like
// the agent's — fine on a throwaway clone whose only route into the host repo is
// still Adopt/Merge.
export function TerminalButton({
  task,
  // Where a failure goes. These are header buttons with no room for a message
  // of their own, so they hand it to the pane, which has one place for it
  // (action-error.tsx) — a native alert is what this replaces.
  onError,
}: {
  task: Task;
  onError?: ActionError['report'];
}): React.ReactElement | null {
  const [busy, setBusy] = useState(false);
  if (!hasLiveContainer(task)) return null;
  const open = async (): Promise<void> => {
    setBusy(true);
    try {
      await window.api.openTerminal(task.id);
    } catch (e) {
      onError?.('Opening the terminal', e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      className="terminal-btn"
      disabled={busy}
      aria-label="Terminal"
      title="Open a terminal in this request's container, at /workspace/repo"
      onClick={open}
    >
      <span aria-hidden="true">❯_</span>
    </button>
  );
}

// The request header's far-right control: Abandon as the default action, with
// Delete tucked behind the caret. Abandon is the one you almost always want —
// it gives up on the request without destroying anything (the container is
// stopped, but the workspace, the branch and the whole conversation stay) and
// the same button unabandons it again, so neither direction asks for confirmation the way
// Delete's dialog does. An already-integrated request has nothing left to
// abandon, so it keeps the plain Delete button it always had — same for a draft,
// which is discarded rather than abandoned (and is DraftDetail's pane anyway).
export function AbandonMenu({
  task,
  onDelete,
  onError,
}: {
  task: Task;
  onDelete: () => void;
  /** See TerminalButton's, above. */
  onError?: ActionError['report'];
}): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const abandoned = task.lifecycle === 'ABANDONED';
  const del = {
    title: 'Delete request…',
    desc: 'Erase the task, its container and its review — permanent',
    danger: true,
    onClick: onDelete,
  };
  if (['ADOPTED', 'MERGED', 'DRAFT'].includes(task.lifecycle)) {
    return (
      <button className="delete-btn" onClick={onDelete}>
        Delete
      </button>
    );
  }
  const toggle = async (): Promise<void> => {
    setBusy(true);
    try {
      // The 'task:updated' event this triggers re-renders the pane in its new
      // lifecycle — there's no local state to flip.
      if (abandoned) await window.api.unabandonTask(task.id);
      else await window.api.abandonTask(task.id);
    } catch (e) {
      onError?.(abandoned ? 'Unabandon' : 'Abandon', e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SplitButton
      className="abandon-menu"
      buttonClassName="abandon-btn"
      label={abandoned ? 'Unabandon' : 'Abandon'}
      title={
        abandoned
          ? 'Put this request back where Abandon found it — the next turn starts its container again'
          : 'Give up on this request — reversible, and nothing is deleted'
      }
      disabled={busy}
      onClick={toggle}
      caretTitle="More request options"
      items={[del]}
    />
  );
}

function BaseBranchEditor({
  initial,
  hostGitDir,
  onCommit,
  onCancel,
}: {
  initial: string;
  hostGitDir: string;
  onCommit: (v: string) => void;
  onCancel: () => void;
}): React.ReactElement {
  const [value, setValue] = useState(initial);
  const [branches, setBranches] = useState<string[]>([]);
  const [open, setOpen] = useState(true);
  const [highlight, setHighlight] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const committed = useRef(false);

  useEffect(() => {
    if (!hostGitDir.trim()) return;
    let cancelled = false;
    window.api.listBranches(hostGitDir).then((b) => {
      if (!cancelled) setBranches(b);
    });
    return () => {
      cancelled = true;
    };
  }, [hostGitDir]);

  const filtered = value
    ? branches.filter((b) => b.toLowerCase().includes(value.toLowerCase()))
    : branches;

  // The suggestion list is portaled to <body> and fixed-positioned under the
  // input: the subhead it lives in is itself absolutely repositioned during the
  // sticky-header FLIP, which a normal absolutely-positioned dropdown would ride
  // along with; portaling pins it to the input's live rect instead.
  useLayoutEffect(() => {
    if (!open || !filtered.length) {
      setPos(null);
      return;
    }
    const r = inputRef.current?.getBoundingClientRect();
    if (r) setPos({ left: r.left, top: r.bottom + 2, width: r.width });
  }, [open, filtered.length, value]);

  const commit = (v: string): void => {
    if (committed.current) return;
    committed.current = true;
    onCommit(v);
  };
  const cancel = (): void => {
    committed.current = true; // suppress the trailing blur-commit
    onCancel();
  };

  return (
    <div className="path-field base-edit">
      <input
        ref={inputRef}
        className="base-edit-input"
        autoFocus
        placeholder="Base branch"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setOpen(true);
          setHighlight(0);
        }}
        onBlur={() => setTimeout(() => commit(value), 120)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && filtered.length) {
            e.preventDefault();
            setHighlight((h) => Math.min(h + 1, filtered.length - 1));
          } else if (e.key === 'ArrowUp' && filtered.length) {
            e.preventDefault();
            setHighlight((h) => Math.max(h - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            commit(open && filtered[highlight] ? filtered[highlight] : value);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            cancel();
          }
        }}
      />
      {pos &&
        createPortal(
          <ul
            className="path-suggestions base-edit-suggestions"
            style={{ left: pos.left, top: pos.top, width: pos.width }}
          >
            {filtered.map((b, i) => (
              <li
                key={b}
                className={i === highlight ? 'active' : ''}
                onMouseDown={(e) => {
                  e.preventDefault();
                  commit(b);
                }}
              >
                {b}
              </li>
            ))}
          </ul>,
          document.body,
        )}
    </div>
  );
}

// Right-pane detail for the selected task, organized in GitHub-PR-style tabs:
// Conversation (the linear time-stamped exchange with the agent), Commits,
// Checks, and Files changed (the review diff).
export default function RequestDetail({
  task,
  standalone = false,
}: {
  task: Task;
  // True in the popout window (RequestWindow, opened via ctrl/⌘-click or
  // middle-click on a sidebar request), which — unlike the main window — has
  // no sidebar of its own to show which project the request belongs to.
  // Gates fetching the project and showing its badge next to the title.
  standalone?: boolean;
}): React.ReactElement {
  // The reply text itself lives in ConversationComposer, not here: it changes
  // on every keystroke, and this pane is not what a keystroke should re-render.
  // Its attachment strip stays here, because the drawing sink below needs it.
  // The strip starts from the attachments saved in that composer's draft.
  const answerAttach = useAttachments(() => splitAttachments(loadComposerDraft(task.id)).attachments);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // The branch a base change is waiting to be confirmed for, or null. Held here
  // rather than answered inline, because the question is asked in the app's own
  // dialog now (confirm-dialog.tsx) instead of a native `window.confirm`; the
  // header's failures land in one banner for the same reason (action-error.tsx).
  const [confirmingBase, setConfirmingBase] = useState<string | null>(null);
  const failure = useActionError();
  // Which activity box the side sheet is showing, as a *key* rather than a
  // click-time copy of its steps: 'live' for the in-progress turn, or a
  // finished turn's entry key, or null when closed. The actual steps are
  // re-derived from the live sources every render (see sheetItems below), so
  // an open live sheet keeps streaming new actions instead of freezing on the
  // snapshot it had when clicked — while each box still shows only its own steps.
  const [sheetKey, setSheetKey] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(task.title);
  const [editingBase, setEditingBase] = useState(false);
  const [tab, setTab] = useState<ReviewTab>('conversation');
  // The review this request's own work is.
  // Memoized so ReviewView's data-fetch effects — and the sheet sources it hands
  // down — don't re-trigger on every unrelated re-render of this header.
  const reviewSource = useMemo(() => ({ kind: 'task' as const, taskId: task.id }), [task.id]);
  // Same triple, for the header's Live Revision button. Its own memo because that
  // union is a different one (it reaches the Codebase tab, which is no review) and
  // because re-identifying it would re-run the availability check. What that check
  // *should* run again for is the request reaching a new commit, which is why the
  // button is also given `task.head_commit`.
  const liveRevisionSource = useMemo(() => ({ kind: 'task' as const, taskId: task.id }), [task.id]);
  const [commitView, setCommitView] = useState('ALL'); // 'ALL' | commit sha
  const [meta, setMeta] = useState<ReviewMeta | null>(null); // tab badges
  // The commits still on the branch's final chain — used to hide commits a later
  // force-push superseded from the timeline's changelog rows. Null until loaded.
  const liveShas = meta ? new Set(meta.commitShas) : null;
  // Open a commit's diff in Files changed (same path the Commits tab uses).
  const openCommit = (sha: string): void => {
    setCommitView(sha);
    setTab('files');
  };
  // Every other way of landing on a tab. Files changed means the whole diff, so
  // arriving there by any route other than picking a commit resets the scope:
  // once the human has navigated away and come back, a commit they opened
  // earlier would silently keep the diff narrowed to it. `openCommit` above is
  // the one path that deliberately narrows it.
  const showTab = (id: ReviewTab): void => {
    if (id === 'files') setCommitView('ALL');
    setTab(id);
  };
  const { items: activity, ready: activityReady } = useActivity(task.id);
  // Empty unless this turn is waiting on a container image build, in which case
  // it's that build's output so far (shown under the live row below).
  const building = buildingImage(task);
  const buildLog = useImageBuildLog(task.id, building);
  // The reasoning phase the running turn is in, for the live box's tail row.
  const thinking = useThinking(task.id, task.run_state === 'running');
  // The agent display's newest frame, for the live box's row of pictures.
  const display = useDisplayFrame(task.id, task.run_state === 'running');
  const { messages, suggestions, loading: conversationLoading } = useConversation(task.id);
  // Fetched once for the "account: X" badge below — same config the compose
  // form (DraftDetail) uses to resolve account_id to a label,
  // and the same rule for when the account is worth naming at all.
  const [accounts, setAccounts] = useState<Account[]>([]);
  useEffect(() => {
    window.api.getConfig().then((c) => setAccounts(c.accounts));
  }, []);
  const accountLabel = hasAccountChoice(accounts)
    ? (accounts.find((a) => a.id === task.account_id) ?? defaultAccount(accounts))?.label
    : null;

  // Fetched for the base-branch editor's branch autocomplete (it needs the
  // project's repo path) and, only in the standalone popout, the project-name
  // badge next to the title (the main window shows it in the sidebar header).
  const [project, setProject] = useState<Project | null>(null);
  useEffect(() => {
    window.api.getProject(task.project_id).then((p) => setProject(p ?? null));
  }, [task.project_id]);

  // GitHub-style header: the title + tabs sit above the tab that is showing
  // and shrink continuously with that tab's scroll position; sticky-head.ts
  // owns that morph (shared with the pull-request view). What stays here is
  // the part that is about *this task*: the offset each of its tabs was left
  // at. A tab's box mounts with the tab, so all of the below runs per tab.
  //
  // onScroll (below) can't tell a real user scroll apart from a 'scroll'
  // event that's merely a side effect of *this* mount settling in: our own
  // restore write below, necessarily clamped to whatever tiny range exists
  // before the tab's content has even loaded, and because 'scroll' events
  // dispatch asynchronously, its event arrives after the listener below is
  // attached. It lands within the "settle" window right after mount, so
  // rather than guess a pixel/time threshold for "trustworthy", don't trust
  // scrollMemory writes at all until one animation frame has passed, by which
  // time every already-queued 'scroll' event from this transition has fired
  // (dispatching before rAF callbacks run), so anything reaching onScroll
  // afterward is a genuine, live scroll.
  const trusted = useRef(false);
  // Past that window our own restore writes keep coming: the re-chase below
  // re-applies the remembered offset on every content resize, and one the
  // scroller has no room for yet lands clamped, dispatching a 'scroll' event
  // that reports the clamped position. Recording that as a human scroll
  // replaces the offset still being chased with the one reachable so far, and
  // the re-chase from then on re-applies *that*, so the pane settles wherever
  // the half-filled conversation happened to end: a request left near the
  // bottom comes back short by however much its screenshots had left to
  // measure, and the 500ms save below writes the short value onto the row, so
  // it comes back short after a restart too. (Measured on a seeded 26-message
  // conversation: left at 3893, reopened at 3267, and scroll_top on the row
  // rewritten to 3267 with the wheel untouched.) So each restore records where
  // it actually landed, and the one 'scroll' event reporting exactly that is
  // read as its echo. The reading is cleared as it is consumed, so a human
  // scroll that later lands on the same pixel is recorded normally.
  const echo = useRef<number | null>(null);
  const restore = useCallback((scroller: HTMLElement, top: number): void => {
    scroller.scrollTop = top;
    echo.current = scroller.scrollTop; // post-clamp: what the 'scroll' event will report
  }, []);

  // Restore the tab's remembered scroll offset before the header's first
  // measure/apply, which is why useStickyHead runs this rather than it being
  // an effect of our own, so the header's shrink amount matches immediately
  // instead of snapping once the next scroll event fires. It runs for the tab
  // that is showing, whose box has just mounted: on opening the request, and
  // on every switch to another of its tabs.
  // Prefer this session's own in-memory value (kept warm across task and tab
  // switches); fall back to the value stored for the tab on the task's own
  // row, e.g. right after an app restart, before this tab has been visited
  // this session.
  const restoreScroll = useCallback(
    (scroller: HTMLElement) => {
      trusted.current = false;
      requestAnimationFrame(() => {
        trusted.current = true;
      });
      echo.current = null;
      const key = scrollKey(task.id, tab);
      const mem0 = scrollMemory.get(key) ?? storedScroll(task, tab) ?? null;
      if (mem0 == null) return;
      restore(scroller, mem0);
      // Seed the in-session cache too: not just applied here, but read again
      // by the ResizeObserver re-chase below whenever the tab's content (still
      // loading at this point) grows.
      scrollMemory.set(key, mem0);
    },
    [task, tab],
  );
  const { paneRef, stickyRef } = useStickyHead(scrollKey(task.id, tab), restoreScroll);

  // Sending a message puts the conversation at its foot, so the reply the
  // human just wrote, and the agent's answer to it, are what they are looking
  // at, instead of whatever part of the history they had scrolled back to.
  //
  // One assignment is not enough for that: the message is not in the DOM yet
  // when the send resolves. It arrives with the conversation reload the
  // orchestrator's event triggers, which grows the pane afterwards, so the
  // bottom is re-applied for a short window (the ResizeObserver below) rather
  // than computed once. The writes go through `restore`, which records each one
  // as its own echo, so onScroll does not read them as the human scrolling.
  const followBottom = useRef(false);
  const followTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const taskId = task.id;
  const scrollToLatest = useCallback(() => {
    // The conversation's own box: a send happens on that tab.
    const scroller = paneRef.current?.querySelector<HTMLElement>('.tab-body') ?? null;
    if (!scroller) return;
    followBottom.current = true;
    if (followTimer.current) clearTimeout(followTimer.current);
    // Long enough to cover the round trip that renders the sent message, short
    // enough that the pane stops following before the agent's own activity
    // starts arriving. Live output pinning the scroller is a different
    // behaviour from the one this request asked for.
    followTimer.current = setTimeout(() => {
      followBottom.current = false;
      // Where the scroller ended up is now this task's position: record it, the
      // way onScroll records a scroll of the human's own, so neither the
      // re-application nor a later restart puts the pane back above the message
      // they just sent.
      scrollMemory.set(scrollKey(taskId, 'conversation'), scroller.scrollTop);
      window.api.saveTaskScroll(taskId, 'conversation', scroller.scrollTop);
    }, FOLLOW_BOTTOM_MS);
    restore(scroller, bottomOf(scroller));
  }, [paneRef, restore, taskId]);
  useEffect(
    () => () => {
      if (followTimer.current) clearTimeout(followTimer.current);
    },
    [],
  );

  useLayoutEffect(() => {
    const pane = paneRef.current;
    // The tab that is showing scrolls in a box of its own (TabBody), mounted
    // with the tab, so the listener and the observer below are that box's.
    const scroller = pane?.querySelector<HTMLElement>('.tab-body') ?? null;
    const content = scroller?.querySelector<HTMLElement>(':scope > .tab-content') ?? null;
    if (!pane || !scroller || !content) return;
    const key = scrollKey(task.id, tab);
    // Debounced so a scroll tick (well above 60Hz on a touchpad) doesn't
    // hammer the DB with a write per pixel — only needs to be right-ish by
    // the time the app quits.
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const onScroll = () => {
      const ours = scroller.scrollTop === echo.current;
      echo.current = null;
      if (!trusted.current || ours) return;
      // A scroll of the human's own ends the follow-to-bottom window early:
      // they have said where they want to be looking.
      followBottom.current = false;
      scrollMemory.set(key, scroller.scrollTop);
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => window.api.saveTaskScroll(task.id, tab, scroller.scrollTop), 500);
      // Scrolling the conversation down to its most recent message is as
      // much "reading" the request as reopening it — mark it read rather
      // than requiring the user to leave and come back. markTaskRead is a
      // no-op once already read, so no need to gate this on task.unread.
      const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
      if (tab === 'conversation' && atBottom) window.api.markTaskRead(task.id);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    // The restore above can lose the race with anything that grows the tab's
    // content after mount: the conversation fetch resolving, the diff arriving,
    // or (further down the same race) a message's embedded screenshot finishing
    // decode after the conversation itself has already rendered. Assigning
    // scrollTop while scrollHeight is still short clamps it, and that clamp
    // doesn't retroactively fix itself once more room appears. Keep re-applying
    // the same remembered offset every time the content's size changes, not
    // just once; a no-op once it actually sticks. The content is observed
    // rather than the box, since the box keeps its size while the content
    // fills it.
    const contentRo = new ResizeObserver(() => {
      // Content getting *shorter* is the other side of that race, and this
      // observer is what notices it: the box's overlay scrollbars hold its
      // scrollHeight at the offset it is already at, so it does not clamp
      // itself the way a natively scrolled box does (clampScrollerToContent,
      // overlay-scrollbars.ts). Asked for before either branch below, since
      // both measure against scrollHeight.
      clampScrollerToContent(scroller);
      // Just after a send, the pane growing means the sent message has
      // rendered: go to the new end of the content rather than back to the
      // offset remembered from before it. The remembered offset is moved along
      // with it, so the re-application has nothing left to undo once the
      // window ends.
      if (followBottom.current) {
        const end = bottomOf(scroller);
        scrollMemory.set(key, end);
        if (scroller.scrollTop !== end) restore(scroller, end);
        return;
      }
      const mem = scrollMemory.get(key);
      if (mem != null && scroller.scrollTop !== mem) restore(scroller, mem);
    });
    contentRo.observe(content);
    return () => {
      contentRo.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      if (saveTimer) clearTimeout(saveTimer);
    };
  }, [task.id, tab]);

  // reset transient state when switching tasks. The composer's attachment strip
  // is not transient: it holds that request's saved draft, loaded at mount.
  useEffect(() => {
    setConfirmingDelete(false);
    setSheetKey(null);
    setEditingTitle(false);
    setTab('conversation');
    setCommitView('ALL');
    setMeta(null);
  }, [task.id]);
  // Only mark read on opening this task (task.id changing remounts this
  // component, since it's keyed by id in App.tsx). Depending on task.unread
  // too would re-fire the instant a *live* update flips it to unread while
  // already open — e.g. the agent calling ask_human/submit_for_review while
  // you're watching this exact task — clearing it again before the sidebar's
  // bold state is ever visible.
  useEffect(() => {
    if (task.unread) window.api.markTaskRead(task.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id]);
  // Looking at the commits or the files changed is just as much "reading"
  // the request as opening it — mark it read the moment the user switches to
  // either tab. Same reasoning as above for depending only on `tab`, not
  // task.unread: a live update flipping it unread while already parked on
  // Commits/Files shouldn't get silently cleared again.
  useEffect(() => {
    if ((tab === 'commits' || tab === 'files') && task.unread) window.api.markTaskRead(task.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);
  // keep the rename draft in sync without resetting the tab on rename
  useEffect(() => {
    setEditingTitle(false);
    setTitleDraft(task.title);
  }, [task.id, task.title]);

  const running = task.run_state === 'running';

  // Current agent status, shown as the activity box title.
  const status = agentStatus(task);

  const inReview = hasReviewableHead(task);
  const noDiff = hasNoDiff(task, meta);
  const commentCount = countComments(messages, meta, conversationLoading);
  // Whether the adopt/merge outcome is already in the timeline (as an integration
  // event); if not — an older task integrated before that existed — fall back to
  // the static banner below.
  const hasIntegrationMsg = messages.some((m) => m.kind === 'integration');
  // if the diff empties out from under an open Commits/Checks/Files tab, fall
  // back to Conversation rather than leave a disabled tab showing as active
  useEffect(() => {
    if (noDiff && tab !== 'conversation') setTab('conversation');
  }, [noDiff]);

  // h/l (unprefixed), or Ctrl/⌘+←/→ (plain ←/→ is left alone so it doesn't
  // fight cursor movement in text fields elsewhere in the view), step to the
  // previous/next tab (vim-style), skipping disabled ones. Stops at the
  // first/last tab rather than wrapping around.
  // Ignored while typing in a comment/note field or with a modifier held
  // (also covers arrow keys moving the cursor/selection in that field), and
  // while an overlay holds the keyboard, since stepping the tabs would change
  // the page behind an open sheet stack, lightbox or confirm.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isArrow = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
      if (e.key !== 'h' && e.key !== 'l' && !isArrow) return;
      if (e.altKey || e.shiftKey) return;
      const mod = e.ctrlKey || e.metaKey;
      if (isArrow ? !mod : mod) return;
      if (overlayHoldsKeyboard()) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
      const enabled = REVIEW_TABS.filter((id) => id === 'conversation' || !noDiff);
      const idx = enabled.indexOf(tab);
      if (idx < 0) return;
      const dir = e.key === 'l' || e.key === 'ArrowRight' ? 1 : -1;
      const next = idx + dir;
      if (next < 0 || next >= enabled.length) return;
      showTab(enabled[next]);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab, noDiff]);

  const doDelete = async () => {
    setDeleting(true);
    try {
      await window.api.deleteTask(task.id);
      saveComposerDraft(task.id, '');
      // Nothing but that draft named the files on the composer's strip.
      for (const a of answerAttach.attachments) void window.api.deleteAttachment(a.url).catch(() => {});
      // the 'task:deleted' event clears selection in App
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }
  };

  // Legacy fallback: tasks that went CLARIFYING before the conversation
  // existed have their questions only in pending_payload, not as a message.
  let legacyQuestions: { id: string; text: string }[] = [];
  let legacyContext: string | undefined;
  if (
    task.lifecycle === 'CLARIFYING' &&
    task.pending_payload &&
    !messages.some((m) => m.kind === 'questions')
  ) {
    try {
      const p = JSON.parse(task.pending_payload);
      legacyQuestions = p.questions || [];
      legacyContext = p.context;
    } catch {
      /* ignore */
    }
  }

  const { byTurn: activityByTurn, loose: looseActivity, referenced: referencedTurns } = splitTurnActivity(
    activity,
    messages,
  );
  const latestMessage = messages[messages.length - 1];
  const showLive = shouldShowLiveActivity(task, {
    alreadyReplied:
      latestMessage?.author === 'agent' && !!latestMessage.turn_id && looseActivity.length === 0,
    looseCount: looseActivity.length,
    referencedCount: referencedTurns.size,
  });

  // The finished timeline, merged from two independent sources (messages and
  // per-turn activity) and sorted by when each entry was actually created —
  // an activity card sorts at the time its turn *started* (its first item's
  // ts), so the reply that turn produced (created later) always lands right
  // after it, not folded inside it. A turn that posted one or more quick
  // `reply` messages before its terminal one splits its activity around them
  // instead: the steps up to a reply's timestamp become their own card right
  // before it, so a reply sent ahead of a big change still reads as coming
  // first, with that change's activity landing after it.
  const messageByTurn = new Map<string, Message>();
  const replyMessagesByTurn = new Map<string, Message[]>();
  for (const m of messages) {
    if (!m.turn_id) continue;
    if (m.kind === 'reply') {
      (replyMessagesByTurn.get(m.turn_id) ?? replyMessagesByTurn.set(m.turn_id, []).get(m.turn_id)!).push(m);
    } else {
      messageByTurn.set(m.turn_id, m);
    }
  }
  const convoEntries: (
    | { type: 'message'; ts: number; msg: Message }
    | {
        type: 'activity';
        ts: number;
        turn: string;
        items: ActivityItem[];
        tokens: number;
        cached: number;
        input: number;
        output: number;
        cacheCreation: number;
        cost: number;
        durationMs: number;
      }
  )[] = [
    ...messages.map((m) => ({ type: 'message' as const, ts: m.created_at, msg: m })),
    ...Array.from(activityByTurn.entries())
      .filter(([, items]) => items.length > 0)
      .flatMap(([turn, items]) => {
        const relatedMsg = messageByTurn.get(turn);
        const payload = parsePayload(relatedMsg);
        const replies = (replyMessagesByTurn.get(turn) ?? [])
          .slice()
          .sort((a, b) => a.created_at - b.created_at);
        const segments: ActivityItem[][] = [];
        let cursor = 0;
        for (const r of replies) {
          let end = cursor;
          while (end < items.length && (items[end].ts ?? 0) <= r.created_at) end++;
          if (end > cursor) segments.push(items.slice(cursor, end));
          cursor = end;
        }
        if (cursor < items.length) segments.push(items.slice(cursor));
        return segments.map((seg, i) => ({
          type: 'activity' as const,
          ts: seg[0]?.ts ?? relatedMsg?.created_at ?? 0,
          turn: segments.length > 1 ? `${turn}#${i}` : turn,
          items: seg,
          tokens: i === segments.length - 1 ? (payload.tokens_used ?? 0) : 0,
          cached: i === segments.length - 1 ? (payload.cache_read_tokens ?? 0) : 0,
          input: i === segments.length - 1 ? (payload.input_tokens ?? 0) : 0,
          output: i === segments.length - 1 ? (payload.output_tokens ?? 0) : 0,
          cacheCreation: i === segments.length - 1 ? (payload.cache_creation_tokens ?? 0) : 0,
          cost: i === segments.length - 1 ? (payload.cost_usd ?? 0) : 0,
          durationMs: i === segments.length - 1 ? (payload.duration_ms ?? 0) : 0,
        }));
      }),
  ].sort((a, b) => a.ts - b.ts);

  // Which timeline entries just arrived live (agent posted, human replied, a
  // commit push landed) so only those ease in — not the whole track on initial
  // load or when switching back to this tab/task. Keys mirror the map below.
  const freshEntries = useFreshEntries(
    convoEntries.map((e) => (e.type === 'message' ? e.msg.id : `activity-${e.turn}`)),
  );

  // The steps the activity side sheet shows, re-derived from the live sources
  // on every render so an open sheet tracks its box rather than a frozen
  // click-time copy. 'live' follows the in-progress turn's loose steps (so new
  // actions keep streaming in); a finished turn's key pins to just that turn's
  // steps. Deriving here (never via a setState effect fed by looseActivity,
  // which is a fresh array each render — that loops until React tears the app
  // down) keeps it crash-safe: a key that no longer resolves — a finished
  // turn that re-split around a new reply, or 'live' once the turn ended and
  // its steps moved into a finished card — coalesces to null, closing the
  // sheet instead of rendering undefined.
  const openEntry =
    sheetKey && sheetKey !== 'live'
      ? convoEntries.find((e) => e.type === 'activity' && e.turn === sheetKey)
      : undefined;
  const sheetItems: ActivityItem[] | null =
    sheetKey === null
      ? null
      : sheetKey === 'live'
        ? looseActivity.length > 0 || thinking
          ? looseActivity
          : null
        : openEntry && openEntry.type === 'activity'
          ? openEntry.items
          : null;
  // The sheet's head mirrors whichever collapsed row it expanded from —
  // ActivityPeek's live status, or TurnActivity's static label — so opening
  // it reads as that row's content relocated (see ActivitySheet).
  const sheetHead: {
    label: React.ReactNode;
    tokens: number;
    cached: number;
    input: number;
    output: number;
    cacheCreation: number;
    cost: number;
  } | null =
    sheetKey === null
      ? null
      : sheetKey === 'live'
        ? {
            label: status.label,
            tokens: task.current_turn_tokens_used ?? 0,
            cached: task.current_turn_cache_read_tokens ?? 0,
            input: task.current_turn_input_tokens ?? 0,
            output: task.current_turn_output_tokens ?? 0,
            cacheCreation: task.current_turn_cache_creation_tokens ?? 0,
            cost: task.current_turn_cost_usd ?? 0,
          }
        : openEntry && openEntry.type === 'activity'
          ? {
              label: <WorkedLabel durationMs={openEntry.durationMs} />,
              tokens: openEntry.tokens,
              cached: openEntry.cached,
              input: openEntry.input,
              output: openEntry.output,
              cacheCreation: openEntry.cacheCreation,
              cost: openEntry.cost,
            }
          : null;

  // The conversation composer: replying hands the turn to the agent. While
  // CLARIFYING the reply answers the questions; while AWAITING_REVIEW it goes
  // out as a review (overall note + any pending code comments); while the
  // agent is busy (QUEUED/WORKING/REBASING, including paused or rate-limited,
  // which are the same lifecycles) it stays available as an 'update': sent for
  // when the running turn ends, or delivered now by interrupting it.
  const pendingComments = meta?.pending ?? 0;
  const composerMode: 'answer' | 'review' | 'update' | null =
    task.lifecycle === 'CLARIFYING'
      ? 'answer'
      : task.lifecycle === 'AWAITING_REVIEW'
        ? 'review'
        : ['QUEUED', 'WORKING', 'REBASING'].includes(task.lifecycle)
          ? 'update'
          : null;
  // Where a drawing edited in this pane goes when the human hits "Copy to
  // message" — this composer's own attachment strip (drawing.tsx). Null when
  // there is no compose box on screen (an integrated or failed request): the
  // editor still opens on an old drawing, it just says there's nowhere to copy
  // to rather than dropping the copy into a strip nobody can see.
  const answerSink = useMemo(
    () => (composerMode ? { put: answerAttach.put } : null),
    [composerMode, answerAttach.put],
  );

  const saveTitle = async () => {
    const t = titleDraft.trim();
    if (t && t !== task.title) await window.api.renameTask(task.id, t);
    setEditingTitle(false);
  };

  // A finished task reads its diff from a frozen base sha, so its base can't
  // change; everything else in flight can be retargeted.
  const canEditBase = !['ADOPTED', 'MERGED', 'ABANDONED'].includes(task.lifecycle);
  const applyBase = async (b: string): Promise<void> => {
    setConfirmingBase(null);
    try {
      await window.api.changeBaseBranch(task.id, b);
    } catch (e) {
      failure.report('Change base', e);
    }
  };
  const saveBase = async (next: string): Promise<void> => {
    setEditingBase(false);
    const b = next.trim();
    if (!b || b === task.base_branch) return;
    // Retargeting already-reviewed work re-runs the agent to rebase onto the new
    // base, so confirm before spending a turn. With nothing submitted yet there's
    // no branch to move, so it just updates the target silently. The branch has
    // to be carried to the dialog, since the field it was typed in is gone by
    // the time the answer comes back.
    if (task.head_commit) setConfirmingBase(b);
    else await applyBase(b);
  };

  // The composer's folder button. The orchestrator mounts the directory into
  // the running container, so the agent can read it during the turn it is in,
  // and the header's context badge lists it once the request row updates.
  const addContextDir = async (): Promise<void> => {
    const dir = await window.api.pickDirectory();
    if (!dir) return;
    try {
      await window.api.addContextDir(task.id, dir);
    } catch (e) {
      failure.report('Add context directory', e);
    }
  };

  const contextDirs: string[] = (() => {
    try {
      return JSON.parse(task.context_dirs || '[]');
    } catch {
      return [];
    }
  })();

  // The title's tooltip names the whole title, since the compact header cuts
  // it to one line, and keeps the rename hint under it.
  // What the compact header's chip says for the property badges it replaces:
  // the three a request nearly always has, then a count of the ones only some
  // requests have (a fork point, an advisor, a second account, context
  // directories), and every one of them for its hover list. The list's model
  // row also names the exact model, the way the model badge's own tip does.
  const chipSummary = [task.base_branch, task.model, task.effort].filter(Boolean).join(' · ');
  const chipMore = [task.tip, task.advisor, accountLabel, contextDirs.length > 0].filter(Boolean).length;
  const chipRows: HeaderChipRow[] = [
    { label: 'id', value: task.id },
    { label: 'base', value: task.base_branch },
    ...(task.tip ? [{ label: 'tip', value: task.tip }] : []),
    ...(task.model
      ? [{ label: 'model', value: task.resolved_model ? `${task.model} (${task.resolved_model})` : task.model }]
      : []),
    ...(task.effort ? [{ label: 'effort', value: task.effort }] : []),
    ...(task.advisor ? [{ label: 'advisor', value: task.advisor }] : []),
    ...(accountLabel ? [{ label: 'account', value: accountLabel }] : []),
    ...(contextDirs.length > 0
      ? [
          {
            label: 'context',
            value: (
              <>
                {contextDirs.map((d) => (
                  <div key={d}>{d}</div>
                ))}
              </>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="detail-pane" ref={paneRef}>
      <div className="detail-sticky" ref={stickyRef}>
      <div className="detail-head">
        <div className="title-with-badge">
          {standalone && project && <span className="project-badge">{project.name}</span>}
          {editingTitle ? (
            <input
              className="title-edit"
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={saveTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveTitle();
                if (e.key === 'Escape') {
                  setTitleDraft(task.title);
                  setEditingTitle(false);
                }
              }}
            />
          ) : (
            <h2 className="detail-title" title={`${task.title}\nClick to rename`} onClick={() => setEditingTitle(true)}>
              {task.title}
            </h2>
          )}
        </div>

        <div className="detail-subhead">
          {/* The row's left half: the state, the properties and, once the
              header is compact, the chip that stands in for them. It wraps whole
              badges at rest and gives way to the chip as the header shrinks
              (styles.css .subhead-props); the actions to its right never wrap. */}
          <div className="subhead-props">
            {!['ADOPTED', 'MERGED', 'ABANDONED'].includes(task.lifecycle) &&
              (task.paused ? (
                <button
                  className="pause-btn"
                  title="Resume the agent"
                  onClick={() => window.api.resumeTask(task.id)}
                >
                  <span aria-hidden="true">▶</span>
                  <span className="btn-label">Resume</span>
                </button>
              ) : running ? (
                <button
                  className="pause-btn"
                  title="Pause the agent (freezes it; resume continues)"
                  onClick={() => window.api.pauseTask(task.id)}
                >
                  <span aria-hidden="true">⏸</span>
                  <span className="btn-label">Pause</span>
                </button>
              ) : (
                <button className="pause-btn" disabled title="The agent isn't running right now">
                  Idle
                </button>
              ))}
            <span className="badge" style={{ background: LIFECYCLE_COLORS[task.lifecycle] ?? '#888' }}>
              {task.lifecycle}
            </span>
            <code className="id">{task.id}</code>
            {editingBase && canEditBase ? (
              <BaseBranchEditor
                initial={task.base_branch}
                hostGitDir={project?.host_gitdir ?? ''}
                onCommit={saveBase}
                onCancel={() => setEditingBase(false)}
              />
            ) : (
              <span
                className={`base${canEditBase ? ' editable' : ''}`}
                title={canEditBase ? 'Click to change the base branch' : undefined}
                onClick={canEditBase ? () => setEditingBase(true) : undefined}
              >
                base: {task.base_branch}
              </span>
            )}
            {task.tip && (
              <span className="base" title="Fork point: the existing branch this request reworks">
                tip: {task.tip}
              </span>
            )}
            {task.model && <ModelBadge task={task} />}
            {task.effort && <span className="base">effort: {task.effort}</span>}
            {task.advisor && (
              <span className="base" title="The model the agent can consult through Claude Code's advisor tool">
                advisor: {task.advisor}
              </span>
            )}
            {accountLabel && <span className="base">account: {accountLabel}</span>}
            {contextDirs.length > 0 && <ContextDirsBadge dirs={contextDirs} />}
            <HeaderChip summary={chipSummary} more={chipMore} rows={chipRows} />
          </div>
          {/* The two container actions, grouped so `.terminal-btn`'s
              margin-left:auto belongs to the group rather than to whichever of
              them happens to render first (a Live Revision button stays visible
              and disabled where the Terminal one returns null). */}
          <span className="header-actions">
            <TerminalButton task={task} onError={failure.report} />
            <LiveRevisionButton
              source={liveRevisionSource}
              label={task.title || task.id}
              revision={task.head_commit}
            />
          </span>
          <AbandonMenu
            task={task}
            onDelete={() => setConfirmingDelete(true)}
            onError={failure.report}
          />
        </div>
      </div>

      {/* GitHub-PR-style tabs */}
      <nav className="req-tabs">
        {(
          [
            ['conversation', 'Conversation', commentCount, false],
            ['commits', 'Commits', meta?.commits ?? null, noDiff],
            ['checks', 'Checks', null, noDiff],
            ['files', 'Files changed', meta?.files ?? null, noDiff],
          ] as [ReviewTab, string, number | null, boolean][]
        ).map(([id, label, count, disabled]) => (
          <button
            key={id}
            className={`req-tab ${tab === id ? 'active' : ''}`}
            onClick={() => showTab(id)}
            disabled={disabled}
            title={disabled ? 'No diff yet' : undefined}
          >
            {label}
            {count != null && count !== 0 && <span className="tab-count">{count}</span>}
          </button>
        ))}
        {!noDiff && meta && (meta.additions > 0 || meta.deletions > 0) && (
          <DiffStat additions={meta.additions} deletions={meta.deletions} />
        )}
      </nav>
      </div>
      {failure.node}

      {confirmingBase !== null && (
        <ConfirmDialog
          tone="primary"
          title={`Change base to ${confirmingBase}?`}
          confirmLabel="Change base"
          onConfirm={() => applyBase(confirmingBase)}
          onCancel={() => setConfirmingBase(null)}
        >
          <p>
            This work has already been submitted, so the agent takes a turn to rebase it onto{' '}
            <code>{confirmingBase}</code>.
          </p>
        </ConfirmDialog>
      )}

      {sheetItems && sheetKey && sheetHead && (
        <ActivitySheet
          items={sheetItems}
          activityKey={sheetKey}
          head={sheetHead}
          thinking={sheetKey === 'live' ? thinking : null}
          onClose={() => setSheetKey(null)}
        />
      )}

      {confirmingDelete && (
        <ConfirmDialog
          title="Delete this request?"
          confirmLabel="Delete request"
          busy={deleting}
          busyLabel="Deleting…"
          onConfirm={doDelete}
          onCancel={() => setConfirmingDelete(false)}
        >
          <p>
            This permanently removes the task <code>{task.id}</code>, its container, its workspace
            clone, and all review comments. The host repo is not affected. This cannot be undone.
          </p>
        </ConfirmDialog>
      )}

      <div className="detail-body">
        {tab === 'conversation' && (
          // The tab's own scroller (TabBody), around its own boundary: a message
          // the renderer can't handle (a malformed attachment, a bad Markdown
          // node) shouldn't cost the reviewer the header and the diff as well.
          <TabBody>
          <ErrorBoundary label="conversation" resetKey={task.id}>
            {/* A drawing the agent attached opens from anywhere in the
                timeline, and "Copy to message" in that editor lands on this
                pane's own compose box (drawing.tsx). */}
            <DrawingSinkProvider value={answerSink}>
            <div className="convo-timeline">
              {conversationLoading && (
                <section className="status-line convo-loading">
                  <span className="spinner" /> Loading conversation…
                </section>
              )}

              {(convoEntries.length > 0 || showLive) && (
                <div className="tl-track">
                  {convoEntries.map((entry) =>
                    entry.type === 'message' ? (
                      entry.msg.kind === 'rebase' || entry.msg.kind === 'integration' ? (
                        <TimelineAction key={entry.msg.id} msg={entry.msg} entering={freshEntries.has(entry.msg.id)} />
                      ) : entry.msg.kind === 'commits' ? (
                        <CommitsAction
                          key={entry.msg.id}
                          msg={entry.msg}
                          liveShas={liveShas}
                          orphansAvailable={!['ADOPTED', 'MERGED'].includes(task.lifecycle)}
                          onOpenCommit={openCommit}
                          entering={freshEntries.has(entry.msg.id)}
                        />
                      ) : (
                        <MessageCard
                          key={entry.msg.id}
                          msg={entry.msg}
                          threads={meta?.threads ?? []}
                          threadCode={meta?.threadCode}
                          suggestions={suggestionsFor(entry.msg, suggestions)}
                          taskId={task.id}
                          projectId={task.project_id}
                          readOnly={task.lifecycle === 'ADOPTED' || task.lifecycle === 'MERGED'}
                          onOpenFiles={() => showTab('files')}
                          entering={freshEntries.has(entry.msg.id)}
                        />
                      )
                    ) : (
                      <div
                        className={`msg-card agent activity ${freshEntries.has(`activity-${entry.turn}`) ? 'entering' : ''}`}
                        key={`activity-${entry.turn}`}
                      >
                        <TurnActivity
                          items={entry.items}
                          durationMs={entry.durationMs}
                          tokens={entry.tokens}
                          cached={entry.cached}
                          input={entry.input}
                          output={entry.output}
                          cacheCreation={entry.cacheCreation}
                          cost={entry.cost}
                          activityKey={entry.turn}
                          onOpen={() => setSheetKey(entry.turn)}
                        />
                      </div>
                    )
                  )}

                  {/* the agent's in-progress comment: its activity so far, live */}
                  {!conversationLoading && showLive && (
                    <div className="msg-card agent live">
                      <ActivityPeek
                        items={looseActivity}
                        status={status.label}
                        spin={status.spin}
                        thinking={thinking}
                        taskId={task.id}
                        display={display.frame}
                        displaySeeded={display.seeded}
                        building={building}
                        buildLog={buildLog}
                        tokens={task.current_turn_tokens_used ?? 0}
                        cached={task.current_turn_cache_read_tokens ?? 0}
                        input={task.current_turn_input_tokens ?? 0}
                        output={task.current_turn_output_tokens ?? 0}
                        cacheCreation={task.current_turn_cache_creation_tokens ?? 0}
                        cost={task.current_turn_cost_usd ?? 0}
                        settled={activityReady}
                        activityKey="live"
                        onOpen={() => setSheetKey('live')}
                      />
                    </div>
                  )}
                </div>
              )}

              {task.error && (
                <section className="status-line">
                  {running && !task.paused && <span className="spinner" />}
                  <span className="err">{task.error}</span>
                  {/* Retrying cannot help while the account's refresh token is
                      dead, and the error says to sign in again without saying
                      where: Configuration's Accounts section, whose row for this
                      account replaces its credentials in place, so this request
                      still names a working account afterwards. Opened as the
                      popout window rather than the main window's modal, because
                      this pane is also rendered standalone (RequestWindow). */}
                  {isLoginExpired(task.error) && (
                    <button onClick={() => window.api.openConfigWindow()}>Open Accounts</button>
                  )}
                  {task.lifecycle === 'FAILED' && (
                    <button onClick={() => window.api.retryTask(task.id)}>Retry</button>
                  )}
                </section>
              )}

              {legacyQuestions.length > 0 && (
                <section className="clarify">
                  <h3>The agent needs clarification</h3>
                  {legacyContext && <p className="ctx">{legacyContext}</p>}
                  <ul>
                    {legacyQuestions.map((q) => (
                      <li key={q.id}>{q.text}</li>
                    ))}
                  </ul>
                </section>
              )}

              {/* The adopt/merge outcome now lands as a timeline event (see
                  TimelineAction's integration events). These banners are the
                  fallback for tasks integrated before that existed, so their
                  conversation still shows the outcome. */}
              {task.lifecycle === 'ADOPTED' && !conversationLoading && !hasIntegrationMsg && (
                <section className="adopted">
                  ✓ Adopted as branch <code>{task.adopted_branch}</code> in your repo (the diff in
                  Files changed is read-only).
                </section>
              )}

              {task.lifecycle === 'MERGED' && !conversationLoading && !hasIntegrationMsg && (
                <section className="adopted">
                  ✓ Merged into <code>{task.adopted_branch}</code> in your repo (the diff in Files
                  changed is read-only).
                </section>
              )}

              {/* replying hands the turn back to the agent */}
              {!conversationLoading && composerMode && (
                <>
                {/* Takes whatever height the conversation leaves over, so the
                    reply box below it ends at the foot of the pane instead of
                    at the end of a short timeline (styles.css, .convo-fill). */}
                <div className="convo-fill" aria-hidden />
                <ConversationComposer
                  key={task.id}
                  taskId={task.id}
                  mode={composerMode}
                  attach={answerAttach}
                  pendingComments={pendingComments}
                  contextTokens={task.context_tokens}
                  paused={!!task.paused}
                  canInterrupt={running}
                  onSent={scrollToLatest}
                  onAddContextDir={addContextDir}
                  notice={<NoAgentNotice />}
                />
                </>
              )}
            </div>
            </DrawingSinkProvider>
          </ErrorBoundary>
          </TabBody>
        )}

        {tab !== 'conversation' && !inReview && (
          <TabBody>
            <p className="empty tab-empty">
              Nothing here yet — the agent hasn’t submitted work for review.
            </p>
          </TabBody>
        )}

        {/* The review stays mounted across tab switches (it renders nothing on
            Conversation, and each other tab in a TabBody of its own) so the data
            and tab badges stay fresh. It shows once
            the task has a reviewable head — including during re-work — and
            after Adopt (read-only, diff from the host repo). */}
        {inReview && (
          // Its own boundary, not the pane's: the diff is where the migration and
          // parsing live, and a review that can't render should still leave the
          // header, the tabs and the conversation reachable. Reset on the head it
          // was rendering, so the agent's next commit gets it back.
          <ErrorBoundary label="review" resetKey={task.head_commit}>
            <ReviewView
              source={reviewSource}
              tab={tab}
              view={commitView}
              setView={setCommitView}
              onOpenCommit={openCommit}
              onOpenCommitList={() => showTab('commits')}
              onMeta={setMeta}
            />
          </ErrorBoundary>
        )}
      </div>
    </div>
  );
}
