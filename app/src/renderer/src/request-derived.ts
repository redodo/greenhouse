// The rules RequestDetail derives from a task row (plus its review meta and
// conversation) to decide what the pane shows: whether there's a review at all,
// whether the diff tabs have anything in them, how many comments the badge
// counts, and whether the live activity box replaces the finished timeline.
//
// They live out here for the same reason `agentStatus` (agent-status.ts) does:
// each one is a plain function of its inputs, and the edge cases the comments
// below describe are only assertable if reaching them doesn't mean mounting the
// whole pane with `window.api` stubbed.
import type { ActivityItem, Message, Task, TaskSuggestion } from './env';
import type { ReviewMeta } from './ReviewView';

// The review is shown once the task has produced a reviewable head, and it
// stays shown while the agent re-works submitted comments.
export function hasReviewableHead(task: Task): boolean {
  return (
    task.lifecycle === 'AWAITING_REVIEW' ||
    task.lifecycle === 'ADOPTED' ||
    task.lifecycle === 'MERGED' ||
    (['WORKING', 'REBASING'].includes(task.lifecycle) && !!task.head_commit)
  );
}

// Commits/Checks/Files changed have nothing to show until there's a diff —
// disable them rather than let them open to an empty tab. Once the task has
// ever produced a reviewable head, `meta` keeps reflecting that diff (it
// doesn't reset just because the agent is back to WORKING for another round
// of comments), so this only fires for a genuinely empty diff, never for
// pre-existing changes mid re-work. A failed diff/commit-list computation
// (meta.diffError) also reports commits===0 && files===0, but that's not an
// empty diff — it's a bug the reviewer needs to see, so it must not be
// treated the same as "nothing to show" (which would hide the diffError
// banner behind a disabled tab).
export function hasNoDiff(task: Task, meta: ReviewMeta | null): boolean {
  return (
    !hasReviewableHead(task) ||
    (meta != null && meta.commits === 0 && meta.files === 0 && !meta.diffError)
  );
}

// Conversation tab badge: every top-level message except the initial
// request and lightweight timeline actions (rebases, integration events),
// plus every comment in every review thread (mirrors "Files changed"/"Commits"
// showing meta's counts once loaded). null while the conversation is still
// loading — the badge stays absent rather than briefly claiming 0.
export function countComments(
  messages: Message[],
  meta: ReviewMeta | null,
  conversationLoading: boolean,
): number | null {
  if (conversationLoading) return null;
  return (
    messages.filter((m) => m.kind !== 'request' && m.kind !== 'rebase' && m.kind !== 'integration')
      .length + (meta?.threads ?? []).reduce((sum, t) => sum + t.comments.length, 0)
  );
}

// Group activity under the turn that produced it: each agent message shows
// its own turn's activity. Only the newest turn's unclaimed activity (`loose`)
// feeds the live "agent is working" box; an older turn that never got a reply
// (e.g. it crashed and was retried under a fresh turn id) is dropped here
// instead of leaking into a later turn's live box. A turn is only "referenced"
// (done, gets a static card) once it has a message that ends a turn
// (questions/submission). A quick `reply` posted mid-turn doesn't end it, so the
// turn's later activity (the big change the reply preceded) keeps streaming
// into the live box instead of getting swept into a finished card ahead of when
// it actually happened. Shared by the request pane and the project overview's
// cards (ProjectOverview.tsx), so both show the same steps for a running turn.
export function splitTurnActivity(
  activity: ActivityItem[],
  messages: Message[],
): { byTurn: Map<string, ActivityItem[]>; loose: ActivityItem[]; referenced: Set<string> } {
  const referenced = new Set(
    messages.filter((m) => m.kind !== 'reply').flatMap((m) => (m.turn_id ? [m.turn_id] : [])),
  );
  const byTurn = new Map<string, ActivityItem[]>();
  const loose: ActivityItem[] = [];
  const latestTurn = activity.length ? activity[activity.length - 1].turn : undefined;
  for (const it of activity) {
    if (it.turn && referenced.has(it.turn)) {
      (byTurn.get(it.turn) ?? byTurn.set(it.turn, []).get(it.turn)!).push(it);
    } else if (!it.turn || it.turn === latestTurn) {
      loose.push(it);
    }
  }
  return { byTurn, loose, referenced };
}

// Whether the live activity box takes over from the finished timeline, given
// what the conversation/activity split (computed in the component, which owns
// the feed) found for the current turn:
//   alreadyReplied — the running turn's reply is already a message in the
//     conversation and it has no loose activity left of its own; run_state just
//     hasn't flipped back to idle yet because the CLI process is still exiting.
//     Without this check, that reply's message card and a redundant "still
//     working" box briefly show at the same time for the same turn.
//   looseCount — activity items not attached to any turn a message references.
//   referencedCount — how many turns the messages do reference; zero of those
//     with loose activity present means a legacy task with no turn-linked
//     messages at all, whose whole feed is shown live.
export function shouldShowLiveActivity(
  task: Task,
  turn: { alreadyReplied: boolean; looseCount: number; referencedCount: number },
): boolean {
  return (
    (task.run_state === 'running' && !turn.alreadyReplied) ||
    !!task.paused ||
    task.run_state === 'blocked' ||
    task.lifecycle === 'FAILED' ||
    (turn.looseCount > 0 && turn.referencedCount === 0)
  );
}

// The general (non-comment) suggestions one message carries. A suggested
// follow-up is only ever shown as part of a comment: hanging it off the message
// its turn ended with, the same way that turn's previews and widgets hang off
// it, is what keeps the card in a place the human has the reply to read it
// with. suggest_task lands the moment the agent calls it, minutes ahead of the
// reply, so this is also what makes it wait for that reply instead of appearing
// beneath a live "agent is working" box on its own.
//
// A suggestion whose turn ended without ever posting a message (it crashed
// mid-turn) therefore stays out of the conversation, where it used to take a
// trailing spot of its own. That is the deliberate trade: a card the human can
// act on belongs with the reply that motivates it, and the row keeps sitting in
// the database for whatever wants to read it.
export function suggestionsFor(msg: Message, suggestions: TaskSuggestion[]): TaskSuggestion[] {
  if (!msg.turn_id) return [];
  return suggestions.filter((s) => !s.comment_id && s.turn_id === msg.turn_id);
}
