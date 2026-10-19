# MCP Contract — `greenhouse-agent`

The MCP server through which a sandboxed Claude Code agent signals the desktop
orchestrator. It is the agent's **only** channel for changing task state or
communicating with the human. Ordinary agent output is treated as
work-in-progress narration and ignored for control flow.

> This document is the reference for the agent↔orchestrator protocol. For the
> surrounding product model (worktrees vs. clones, Adopt, isolation), see the
> companion design notes.

---

## 1. Context & guarantees

- **One task = one long-lived Claude Code session** (`--session-id <task-uuid>`),
  and — where possible — one long-lived `claude` *process* driven turn-by-turn
  over stdin (`--input-format stream-json`), kept alive and frozen (`podman
  pause`) between turns rather than re-`--resume`d each turn. Clarify → work →
  review-reply → rebase are all phases of the same session. See §2.
- **Full clone per task, in a container.** The host's repo `.git` is mounted
  **read-only** as the clone's remote named `host` (not `origin` — see
  [`container-sandbox.md`](./container-sandbox.md) §4 for why). The agent clones/fetches/rebases from it
  and writes only to its own clone volume. Writes to the host repo are
  kernel-rejected (`:ro`), so the isolation guarantee is enforced by the OS,
  not by policy.
- **One-directional data flow.** The host repo is only ever *read* by the agent.
  The only write back into the host repo is **Adopt** (host-side pull from the
  clone), which is explicit, human-triggered, and conflict-gated.
- **No network, local-only.** The agent cannot push anywhere.
- **Own commit identity.** `GIT_AUTHOR_*` / `GIT_COMMITTER_*` are forced in the
  container; a `pre-commit` hook rejects commits to `master`/`main` and rejects
  human-authored commits. Blast radius is nil regardless (throwaway clone).

---

## 2. Turn model (persistent session)

Each task runs **one long-lived `claude` process**, driven turn-by-turn: the
orchestrator (`ClaudeSession` in `orchestrator/src/orchestrator.ts`) spawns
`claude -p --input-format stream-json --output-format stream-json` once, then
each turn writes a single stream-json user message to its stdin and reads until
that turn's `result` event. Two things write a *second* message into a turn
already running: the nudge a turn that stopped short gets, and a message the
human sends while the agent works, which Claude Code delivers at the agent's
next tool call ([`intermediate-messages.md`](./intermediate-messages.md)).
The process **stays alive between turns** — frozen
in place with `podman pause` (not `podman stop`) while a task waits — so the
next turn reuses the warm prompt cache instead of paying `claude --resume`'s
full-cache-rebuild (a per-resume regression from Claude Code v2.1.69+ that
strips the session's `deferred_tools_delta` records, re-announces every tool,
and shifts the whole prompt prefix from `cache_read` into `cache_creation`).
`--resume` is used only to (re)establish the on-disk session when a *fresh*
process must be spawned: the first-ever turn creates it (`--session-id`), and
the first turn after an orchestrator/app restart resumes it (`--resume`, one
unavoidable rebuild — the in-memory process is a child of the orchestrator and
dies with it).

Tools split into two kinds:

- **Terminal** — the agent calls it, then ends its turn. A well-behaved agent
  stops right after the call (`orchestrator/src/prompts.ts` instructs it to), so
  the turn's `result` arrives on its own, the concurrency slot frees, and the
  container freezes with the process still warm. If the agent keeps going, after
  a short grace (`TERMINAL_SIGNAL_GRACE_MS`, `applySignal` → `endTurnSoon`) the
  orchestrator ends just the *turn* via the control-protocol interrupt
  (capability `interrupt_receipt_v1`) — keeping the long-lived process alive for
  the next turn's cache — with a SIGKILL backstop if that's ignored (which drops
  the session, so the next turn falls back to `--resume`). No container parks
  idle holding a slot for more than that grace period.
- **Non-terminal** — returns immediately; the agent keeps working in the same
  turn.

| Tool                    | Kind         |
|-------------------------|--------------|
| `ask_human`             | terminal     |
| `submit_for_review`     | terminal     |
| `answer_side_question`  | terminal     |
| `suggest_task`          | non-terminal |
| `reply_to_comment`      | non-terminal |
| `dispute_comment`       | non-terminal |
| `add_comment`           | non-terminal |
| `find_requests`         | non-terminal |

The resume tradeoff: answers/inputs from the human arrive as the **next turn's
prompt text**, not as a tool return value.

---

## 3. Server & signal channel

- **Server name:** `greenhouse-agent`
- **Transport:** stdio MCP server, registered via the container's `.mcp.json` (or
  `--mcp-config`). Its sources (`mcp-server/`) are **not** baked into the image —
  the orchestrator bind-mounts them read-only over `/opt/greenhouse-agent` at
  container-create time, so an edited `server.js`/`mcp.json` reaches the next
  container with no image rebuild and no image-cache to invalidate. (Baking it in
  meant reaching a task with a *fresh* contract rode a two-level content-hash
  cache — base image `srchash` → per-project derived image — that repeatedly
  failed to invalidate and shipped agents a stale contract; the mount removes
  that class of bug.) The mount source is a **snapshot of `config.imageDir`'s
  `mcp-server/` taken once per orchestrator-process lifetime**
  (`Orchestrator#mcpServerDir`), not that directory read live — this repo is
  self-hosting, so `config.imageDir` sits inside the very working tree a task's
  own Merge-to-base/Adopt just advanced. Mounting it live would let a task
  created after such a merge (but before the next app restart) run against a
  newer contract than the still-running `orchestrator.ts`'s signal handling
  expects — silently dropping whatever the contract change added/removed (this
  actually happened: a task created right after a merge that dropped
  `submit_for_review`'s `head_commit`/`commits` args, without an app restart,
  got the new schema in-container while the stale process still read those
  payload fields as `undefined`). A restart re-snapshots, picking up the new
  contract and the new `orchestrator.ts` together.
- **Signal channel:** every tool appends one JSON line to
  `/workspace/.agent/signals.jsonl` on the clone volume. The host orchestrator
  tails this file. File-based (not stdout) so it survives container restarts and
  doubles as the audit log.
- **Envelope:** every signal line carries:
  ```jsonc
  {
    "task_id": "string",
    "session_id": "string",
    "seq": 0,          // monotonic per task
    "ts": null,        // stamped by the HOST on read (agent does not stamp time)
    "type": "string",  // tool name
    "payload": { ... }
  }
  ```
- Every terminal tool's result includes `"end_turn": true` so behavior does not
  rely on the system prompt alone.
- **Request channel:** `<repo>/.agent/requests.json`, written by the orchestrator
  (`writeRequestIndex`) beside the signal channel before each turn: this project's
  *other* requests, which `find_requests` (§4.7) searches in-container. The signal
  channel only goes one way, so a tool cannot ask the host anything — but
  `/workspace` is a host bind mount, so the answer can be waiting there. Absent
  when the project has the lookup switched off, which is what the tool reports as
  "not enabled".
- **Turn channel:** `<repo>/.agent/turn.json`, written by the orchestrator
  (`writeTurnMode`) beside the signal channel before each turn:
  `{"turn_id": "…", "reason": "initial|clarify_answers|review_batch|rebase|human_message|side_question"}`.
  The server is spawned once with the long-lived `claude` process and driven
  across every turn, so its env can't say which turn is current; it re-reads
  this per tool call. It exists because **which terminal tool may end a turn
  depends on the turn**: a `side_question` turn (§4.6) explains a piece of code
  and must not be able to submit the branch or park the task on a
  clarification, and no other kind of turn has an open question to answer. A
  mismatched call is refused with a tool error naming the right tool, so the
  agent corrects itself inside the same turn rather than the host silently
  dropping the signal. The host applies the same table when signals land
  (`applySignal`) — that, not this, is the guarantee; the file is missing
  gates nothing, which keeps an older orchestrator's behaviour unchanged.
- **Argument checking:** every call is checked against its tool's declared
  `required` arguments before a signal is written, and a missing one (most often
  a field named slightly off, e.g. `reply` where §4.5 says `text`) comes back as
  a tool error naming the field, what was passed and what the tool takes. The
  host reads payload fields tolerantly, so an unchecked call would land as a
  signal with the text missing — a review thread whose agent reply has an empty
  body. Refusing at the door keeps the correction inside the turn.

---

## 4. Tools

### 4.1 `ask_human` — terminal

Ask the human for clarification and stop, rather than guessing when
under-specified.

```jsonc
// input
{
  "questions": [
    {
      "id": "string",                 // agent-assigned, echoed back in answers
      "text": "string",
      "kind": "free" | "choice",
      "options": ["string"],          // required iff kind == "choice"
      "multi": false                  // choice only: allow multiple selections
    }
  ],
  "context": "string?"                // optional: why the agent is blocked
}
// result
{ "status": "parked", "end_turn": true }
```

**Orchestrator:** task → `needs-clarification`; render questions in the inbox;
end the turn (slot freed) but keep the `claude` process alive, frozen via
`podman pause`. When the human answers, thaw (`podman unpause`) and drive the
next turn by writing `<answers formatted as text>` as a stream-json user message
to the still-open stdin (see §2, §7) — no `--resume`, so the cache stays warm.
Only if that process has since died (e.g. an app restart) does the next turn
respawn and `--resume`.

---

### 4.3b `suggest_task` — non-terminal

Propose filing a **separate follow-up request** for work intentionally left out
of scope — the "this seems too big to fix right now" case, whether that's the
agent's own call mid-implementation or something a review comment asked for
that doesn't belong in this task. This tool creates **nothing**: it only
records a suggestion the human can turn into a real task, exactly mirroring
the "human decides" boundary Adopt/Merge already enforce for code.

```jsonc
// input
{
  "title": "string",          // short title for the follow-up request
  "request_text": "string",   // pre-fills the follow-up's description — write it
                              //   as if filing the request yourself
  "base_branch": "string?",   // defaults to this task's own base branch
  "comment_id": "string?"     // if this follows up on a specific review comment,
                              //   its comment_id (§4.4) — renders inline in that
                              //   thread instead of the general conversation
}
// result
{ "ok": true }
```

No image attachments (unlike every other free-text field, §7) — `request_text`
is only ever a starting draft for a compose form, never shown as a message
as-is, so there is nothing for a screenshot reference to attach to.

**Orchestrator:** persist a `task_suggestion` row (`comment_id` validated against
this task's own threads; an unresolved/foreign id just falls back to a
general, turn-linked suggestion instead of erroring the call out). The human
sees it as a button — pre-filled title/description/base-branch — either inline
in the review comment thread it answers, or attached to the turn's own message
in the conversation. Clicking it (`createTaskFromSuggestion`, human-triggered
only) creates a normal **DRAFT** task in the same project (§2a) — the same
compose form "New request" itself produces, so the human can edit, "Save
draft", or "Submit request" exactly as they would their own — and the
suggestion's card flips from a button to a link to it. Deleting that task
un-links it (the card reverts to the button) rather than leaving a dead link.
Alternatively the human can decline it (`setTaskSuggestionDismissed`,
human-triggered only, sets `task_suggestion.dismissed`): the card collapses to
a one-line "Dismissed follow-up → <title>" row — same layout/arrow as the
filed link above, just its own label — and clicking that row un-dismisses it
back to the original button/body, since declining never created anything that
needs undoing.

---

### 4.3 `submit_for_review` — terminal

The single hand-off tool for all three cases: first submission, after addressing
comments, and after a rebase.

```jsonc
// input
{
  "reply": "string?",               // short conversational reply to the human,
                                    // posted as the agent's comment in the
                                    // request conversation with the turn's
                                    // activity attached. Each turn's prompt says
                                    // what the reply's job is (open the review,
                                    // say what moved, report the rebase); none
                                    // of them is restating the diff. May carry a
                                    // screenshot/gif, and may link a Markdown
                                    // doc the human opens rendered in a side
                                    // sheet (both §7)
  "base_branch": "string",          // base this was built on
  "reason": "initial" | "addressed_comments" | "rebased"
}
// result
{ "status": "submitted", "end_turn": true }
```

The agent does **not** report the head commit or a commit list. The orchestrator
resolves the branch tip itself from the clone (the source of truth) and derives a
GitHub-style **commit changelog** by comparing the new tip against the previously
recorded head: a fast-forward becomes a "committed N commits" timeline item, a
rewritten history (amend / rebase / squash) becomes a "force-pushed from X to Y"
item. Each is a standalone entry on the conversation timeline, listing the
commits that moved. A submission whose listing comes out empty appends no
item at all, rather than one reading "pushed 0 commits": the branch tip moved
without leaving any commit of the task's own above base, either because the
agent committed nothing or because a rewrite dropped everything it had. Commits a rewrite superseded are shown (crossed-out, behind
the "N commits" toggle) but only stay **clickable** while the task's clone is
alive — git keeps the orphaned objects around during review, but Adopt/Merge pull
only the final chain into the host repo and then destroy the clone, so afterward
those commits are gone. Rather than preserve dead objects in the user's repo, the
review view simply renders them as plain, non-clickable text once the task is
integrated (live commits stay clickable — they survive in the host repo).

**Orchestrator:** `WORKING`/`REBASING` → `AWAITING_REVIEW`; resolve the new
`head_commit` from the clone; recompute **mergeability** against the current base
tip; freeze the container; update the Adoption Request view; append the derived
commit changelog and the agent's `reply` to the task conversation as time-stamped
messages.

---

### 4.4 Review-reply tools — non-terminal

On **Submit Review**, the orchestrator thaws the container and resumes the
session with the comment batch + referenced hunks. The agent walks the comments,
calling one tool per comment **at its own discretion**, then ends the round with
`submit_for_review`.

> The agent is **not** required to act on every comment. It decides per comment
> whether to change code, reply, dispute, or leave it — just like a human author
> handling a review. No coverage validation, no re-prompting for stragglers.
> `text`/`reasoning` are expected to be short (a sentence or two), like a human
> author's inline reply — not a report.

```jsonc
// reply_to_comment — threads a reply, whether or not the agent changed code
// for it. There is no "mark as addressed" tool: only the human resolves a
// thread (review-view.md §3), and the commits that addressed a comment surface
// as the timeline's commit changelog on the next submit_for_review (§4.3).
{ "comment_id": "string", "text": "string" }

// dispute_comment — pushes back, no code change
{ "comment_id": "string", "reasoning": "string" }

// all return: { "ok": true }
```

Both append a comment to the thread in SQLite and push to the UI live — neither
touches thread status. Only a human resolving/reopening a thread
(`setThreadStatus`) does that.

### 4.6 `answer_side_question` — terminal

The one tool that ends a turn without the task's state moving anywhere. A
reviewer selected a span of code in a peek snippet and asked about it
([`review-view.md`](./review-view.md) §7); the orchestrator hands the agent a
`side_question` turn carrying that snippet, the chat so far, and the
`question_id` to answer.

```jsonc
{
  "question_id": "string",   // as given in the prompt that asked
  "answer": "string"         // short Markdown, may embed a screenshot (§7)
}
// returns: { "status": "answered", "end_turn": true, "note": "..." }
```

The prompt is explicit that this is a **question, not a work request**: read
whatever is needed, then answer — no edits, no builds, no commits. The answer
lands in that question's own chat, the task keeps whatever lifecycle it had,
and the container re-freezes with the session still warm.

"Not part of the review round" is enforced, not just asked for:
`submit_for_review` and `ask_human` are **refused** on a side-question turn (§3),
so a question the human asked in passing can't move a request they're in the
middle of reviewing. The refusal happens in-container, before a signal is
written, so the agent sees a tool error pointing it at `answer_side_question`
and recovers within the turn; `applySignal` drops either signal anyway if one
arrives. The reverse holds too — `answer_side_question` can't end a work turn.

---

### 4.7 `find_requests` — non-terminal

Search the **other requests filed against this project** — what was asked for
before, what came of it, and which commits it landed as. The agent gets the
context a human reviewer has: that a thing was tried, that it was dropped, that
this file looks the way it does because of a request from three weeks ago.

Before this existed, the only way to give an agent that context was to mount
Greenhouse's own runtime directory as an extra context dir (`context_dirs`) and
let it read the SQLite file — which is how this repo developed itself, and is
neither a contract nor something to ask another project to do.

```jsonc
// input — any combination (ANDed), or none at all
{
  "query": "string?",   // words in the title / request text / agent's submission reply;
                        //   case-insensitive substring, every word must appear, a title
                        //   hit ranks higher. NOT semantic.
  "id": "string?",      // a request id or its start; a single hit comes back with much
                        //   more of its text than a list does
  "commit": "string?",  // a sha (4+ chars) → the request that produced it
  "limit": 10           // default 10, max 50
}
// result
{
  "total": 2,           // matches before `limit`
  "searched": 219,      // requests in scope at all
  "requests": [
    {
      "id": "b2c2cea2",
      "title": "string",
      "status": "MERGED",          // lifecycle
      "base": "main",
      "branch": "main",            // where it was integrated, or null
      "created": "2026-07-29",
      "updated": "2026-07-30",
      "commits": ["<40-char sha>"],// what it landed in the repo (newest first)
      "request": "string",         // the ask, screenshots stripped
      "summary": "string"          // its last submission reply
    }
  ],
  "note": "string?"     // what was dropped / why nothing matched
}
```

**Out of scope, deliberately:** the agent's **own** request (finding it would read
as prior art), unsent **drafts** (no agent has seen them, and their text is
mid-sentence as often as not), and every **other project** — nothing here reaches
outside the project the task belongs to. Requests that were abandoned or failed
*are* included: "we tried that and dropped it" is context, and `status` says so.

**`commits`** are the shas in the *host repo*, so they're shas the agent can
actually `git show` through its read-only `host` remote. A request integrated by
**Merge to base** reports the whole range its fast-forward covered — which is
what makes an arbitrary commit off `git log`/`git blame` resolvable, not just the
one commit a request ended at. One integrated as a real merge commit (Adopt, then
a merge by hand) reports only its recorded tip, and a request still in flight
reports none: its commits live in its own clone, unreachable from the host repo
and rewritten by every force-push.

**Orchestrator:** nothing. This is the one tool that *answers* rather than
signals. The signal channel is one-way (§3), so instead of a request/response
path that doesn't exist, the host writes the whole searchable set to
`<repo>/.agent/requests.json` before each turn (`writeRequestIndex` →
`src/request-index.ts`), the same way it drops `turn.json`, and the in-container
server searches that. A lookup therefore costs no round-trip and works while the
host is busy. The snapshot is per-turn, so it is as fresh as the turn: a request
filed while this turn runs isn't in it. The tool call still appends its usual
audit line to `signals.jsonl`; `applySignal` has nothing to apply.

**Per project, on by default** (`project.request_query_enabled`, Project settings
→ *Request lookup*). Off means **no snapshot file at all** — a stale one would
keep answering after the human switched it off — and the tool then reports that
it isn't enabled rather than that nothing matched. The turn prompt only mentions
the tool when it's on.

![How one find_requests call is answered without a host round-trip: the orchestrator writes the project's other requests to a file on the container's bind mount before each turn, the in-container MCP server searches that file and answers the agent directly, and the only thing that travels back to the host is the usual audit line](./request-lookup-flow.svg)

### 4.8 `add_comment` — non-terminal

The agent's own note **on its diff**, for what a reviewer needs to know at a
place in the code rather than in the submission reply: "this whole file is
generated, review the generator instead", "this commit is the mechanical half of
the rename". A line-anchored comment is the wrong shape for that, so this is
where the coarse anchors of [`review-view.md`](./review-view.md) §2 are reached
from — the anchor coarsens by *omitting* fields:

```jsonc
{
  "body":   "string",   // required; short Markdown, images per §7
  "file":   "string",   // optional, repo-relative — omit to comment on a whole commit
  "line":   0,          // optional, 1-based, needs `file` — omit for the whole file
  "commit": "string"    // optional sha (abbreviated fine); defaults to the branch tip
}
// returns: { "ok": true }
```

A malformed anchor is **refused in-container** (an absolute `file`, one outside
the repo, a `line` without a `file`, a non-positive `line`, an empty `body`) so
the agent fixes the call inside the turn, rather than the host silently
coarsening what it meant.

**Orchestrator:** `insertAgentNote` → the same thread `addComment` makes for a
human, with two differences that follow from it being a note rather than a review
comment:

- **`submitted = 1`.** `submitReview` batches `submitted = 0`, so the agent is
  never handed its own note back as a comment to act on, and the pending badge
  doesn't count it as one of the human's unsent drafts.
- **anchored at the branch tip**, not `task.head_commit` — that only advances on
  `submit_for_review`, so at `add_comment` time it doesn't yet name the commits
  the note is about. `commit` overrides it (resolved in the clone).

Otherwise it is an ordinary thread and looks like one: the human replies to it,
and **resolving it is how they dismiss it**. `deleteThread` already refuses a
thread carrying an agent comment, so the note can't be thrown away silently.

---

## 5. State machine

```
QUEUED → CLARIFYING ⇄[ask_human] → WORKING → AWAITING_REVIEW ⇄[human comments / agent replies]
                                                   │
                                    mergeability: CLEAN │ CONFLICTS
                                                   │        │
                                          [Adopt]  │        └─[Rebase with agent]→ REBASING → recompute
                                                   ▼
                          ADOPTED (rebase+ff base branch) → destroy container + clone   (terminal)

  any phase → BLOCKED (rate limit) → auto-requeue → prior state
  terminal: ADOPTED | ABANDONED (manual prune)
```

Notes:
- Agent **self-rebases freely during `WORKING`**; during `AWAITING_REVIEW` a
  rebase happens only on the explicit "Rebase with agent" trigger, so review
  state (diff + comment anchors) stays stable under the reviewer.
- **Mergeability** is host-computed and human-gated. `CLEAN` = task branch
  rebases onto current base tip with zero conflicts (Adopt enabled; host does the
  rebase+ff mechanically). `CONFLICTS` = Adopt blocked; offer "Rebase with agent".
- **Adopt** is the only consumer of a task: rebase+fast-forward onto the base
  branch, then **destroy the container and the clone**. (`ABANDONED` uses manual
  prune.)
- Containers **freeze** on entering `AWAITING_REVIEW` / terminal states and
  **thaw** for review-reply and rebase rounds — with a live session that's
  `podman pause` (freezing the warm `claude` process in place), otherwise
  `podman stop`. The clone + on-disk session are all that is *needed* to resume,
  so the container is disposable: a lost warm process just costs one `--resume`
  cache rebuild, not the work.

---

## 6. Lifecycle trace (one full round)

```
resume(prompt = task + clarification answers) → agent works
  ↳ submit_for_review(reason="initial")            [TERMINAL] → AWAITING_REVIEW, freeze, slot freed

human reviews, submits 3 comments
resume(prompt = comment batch) → thaw
  ↳ reply_to_comment(c1, "fixed — see the commit")  [non-terminal]
  ↳ dispute_comment(c2, reasoning=…)               [non-terminal]
  ↳ reply_to_comment(c3, "handled in c1's fix")    [non-terminal]
  ↳ (c4 left untouched — agent's call)
  ↳ submit_for_review(reason="addressed_comments") [TERMINAL] → recompute mergeability, freeze

human clicks Adopt (mergeability CLEAN)
  → host rebase+ff onto base → destroy container + clone → ADOPTED
```

---

## 7. Screenshots & attachments

The agent attaches an image by **saving it to a file and referencing it with a
plain Markdown image** in any free-text field of §4 (`ask_human.context`,
`submit_for_review.reply`, `reply_to_comment.text`, `dispute_comment.reasoning`):

```
![state](/workspace/repo/.agent/state.png)   # an absolute path to an image in the container
![state](/tmp/state.png)                      # anywhere works — /tmp included
![flow](/workspace/repo/design/flow.svg)      # an SVG goes in as-is — never rasterize one
```

The same fields also take a **Markdown doc reference** — a plain Markdown *link*
to a `.md` file in the container, which the human opens rendered in a side sheet
("Markdown doc references" below):

```
See [Design notes](/workspace/repo/design/notes.md) for the plan.
```

The same mechanism also covers **diagrams**: `orchestrator/src/prompts.ts`'s guardrails nudge
the agent to attach one when a change reshapes the architecture, a data flow, or an interaction
between components — but to first pick the diagram vocabulary that fits the one question it
needs to answer (a C4-style context/container/component diagram, a sequence diagram, a
domain/ER diagram, a state/event diagram, …) rather than default to one all-purpose "here's the
architecture" diagram. The nudge asks for a **hand-laid-out plain SVG**, attached as the `.svg`
file itself — `orchestrator/sandbox/Containerfile` installs *no* diagramming tool, so there is
nothing to steer agents at (installing one on demand is still fine for a task that genuinely
needs it, same "most tasks never need this" call already made for gopls/rust-analyzer); don't
write nudges naming Mermaid/PlantUML/Structurizr, which aren't there.

What the base image *does* install is the one **rasterizer** an SVG-authoring turn needs for
itself: `rsvg-convert` (librsvg2-bin). "Never rasterize" is about what gets attached, but an
agent still has to see what it drew, and the Read tool takes raster images only — so the turn
converts either way. Left uninstalled it probes for one, finds nothing, and falls back to
scripting Playwright's chromium (~220ms a render against rsvg-convert's ~95ms, and a naive
`fullPage` screenshot of a `file://` SVG hangs to Playwright's 30s timeout — the script, not the
milliseconds, is what that costs). The prompt guardrail names the command so the probing stops.
This one is base-image rather than per-project, unlike the language servers, because the diagram
nudge itself is handed to every project's agent.

Because the raster path is the one that's habitual, both the guardrails
(`orchestrator/src/prompts.ts`) and the attachment mechanics in `mcp-server/server.js` (one
shared `IMAGE_ATTACH_NOTE`) say explicitly that `svg` is a supported type and that an SVG must
**not** be rasterized to PNG: it renders directly in the review and stays sharp when the human
zooms in (`ImageModal`). Prior wording only ever showed `.png` examples, and agents duly
rendered SVGs they already had through a browser to screenshot them.

**Where that note is stated matters, because the two CLIs each shorten a different part of a
tool.** It is stated once, on `submit_for_review`, and every free-text field points there rather
than repeating it. Codex runs MCP tools in code mode, rendering each one as a TypeScript
declaration for its `exec` sandbox with every property description as a `//` comment, and it
drops the comments from a declaration that comes out too large: measured against codex-cli
0.153.4, about 4,900 characters of property text is over that limit, and this note is longer.
Codex never truncates a tool description. Claude Code does the opposite: it cuts every MCP tool
description at 2,048 characters and appends "… [truncated]" (measured on 2.1.220 through 2.1.287),
and passes property descriptions through unchanged.

So the server reads the `clientInfo.name` of the `initialize` request and places the note where
that CLI delivers it whole: on the **tool description** by default, which is what Codex
(`codex-mcp-client`) gets, and on the **`reply` property** for Claude Code (`claude-code`).
The note was first on `reply` for both, which left Codex tasks with no description of how to
attach anything; it was then moved to the tool description for both, which left Claude tasks
reading it only as far as terminal recordings, so they linked widget bundles as plain files and
built them without knowing the frame's size. `test/mcp-server.test.ts` holds each shape to its
CLI's limit: every other tool description stays under 2,048 characters, and every property
description under half the Codex cutoff.

Whatever is attached is looked at in **the human's own light or dark mode**, which the agent
otherwise has no way to know — so the guardrails name it: `Orchestrator#turnPrompt` reads
`settings.mode` (Configuration → Fonts and theme) live per turn, the same way it reads the
standing instructions, and `buildPrompt` renders one sentence asking for artifacts that suit it.
Deliberately just that — *which* mode, and that the artifact lands in the middle of it: how a
screenshot, a diagram or a widget should then look is the agent's own conclusion to draw, and
spelling it out ("dark background, light strokes") only ever gets one class of artifact right.
It is a *nudge*, not a rule: showing the other mode is explicitly
right when the mode itself is the point (a light/dark bug, a side-by-side). Widgets already got
the same value at frame time as `?theme=light|dark` ("Widget demos" below) — this closes the
other half, the artifacts authored before that URL exists.

There is a **single** attachment mechanism: an **absolute** path to a file in
the container. The agent no longer inlines `data:` base64, and there's no
`sandbox-file:` prefix — it just writes the file wherever is convenient,
including `/tmp`, and points at its absolute path (a non-absolute path is
rejected in-container, so "relative to what?" never arises). Supported image
types are `png`, `jpeg`, `gif` (animated GIFs play), `webp`, and `svg+xml` (SVG
is safe because it only ever reaches the DOM as an `<img>` `src`, never inlined,
so scripts in it don't run and the CSP blocks external fetches); the same
mechanism carries **audio and video** (`webm`, `mp3`, `wav` — "Audio & video"
below).

Which kind a reference is, is decided by the **extension** — `.cast` is a
recording, `.webm` a clip, `.excalidraw` a drawing, `.md` a doc. There are two
exceptions, and they are the two kinds that are *run* rather than displayed: a
**widget bundle** (`widget:`) and a **live demo** (`demo:`) each prefix the path
with a scheme, because `.html` and `.tar.gz` alone do not say what to do with the
file ("Widget bundles" and "Live demos" below).

**Copy-out, host-side, at signal time.** In `applySignal`, before the payload is
stored, `orchestrator/src/attachments.ts`'s `extractAttachments` (and
a live demo's poster out of its archive) rewrites every such Markdown image: it
copies the referenced file **out of the container** with `podman cp` into the
attachments store (`config.attachmentsDir`, `~/.greenhouse/attachments/` — or
`~/.adoption/attachments/` for a home dir that hasn't migrated, see
`orchestrator/src/config.ts`'s `resolveHomeDir`) as
`{uuid}.{ext}`, and swaps the src for an `attachment://img/{uuid}.{ext}` URL. The
store is global (not per-task) so attachments outlive the task workspace that
Adopt/Merge destroy — the conversation that references them persists. The
renderer serves those URLs through a privileged `attachment:` protocol
registered in the Electron main process (`app/src/main/index.ts`, matched by the
`img-src 'self' data: attachment:` CSP), reading the file straight from the
store — no base64 is ever stored in the DB or inlined in a message.

**Why copy out of the container rather than read the bind mount.** Reading via
`podman cp` stays inside the container's mount namespace, so (a) any path works,
including `/tmp` and other non-bind-mounted dirs, removing the "save it under the
checkout" friction; and (b) nothing on the host is reachable — a symlink the
agent plants (`evil.png -> /etc/passwd`) resolves to the *container's*
`/etc/passwd`, never the host's. The sandbox boundary is structural, not a
path-prefix check the orchestrator has to get right.

**In-container pre-validation.** Because the copy-out runs host-side after the
signal is written — too late to retry a terminal call in the same turn — the
in-container MCP server (`orchestrator/sandbox/mcp-server/server.js`) checks
every referenced image *before* writing the signal: the path is absolute,
supported extension, the file exists (`/tmp` included), size ≤ 15 MB. A missing
file, a non-absolute path, or a reserved-scheme reference
(`data:`/`sandbox-file:`/`attachment:`, each rejected with a targeted hint)
comes back as an ordinary MCP tool error, so the agent fixes it and retries
within the turn, including for `ask_human`/`submit_for_review` (no signal means
the turn never ended). `http(s)` image links are left untouched (the review UI
never fetches them — matches §1's local-only guarantee) and remain literal
links; an `attachment:` URL is *not* passed through — an agent must never
reference an already-stored attachment (it could point at another
conversation's), so that's rejected too.

**The human's own attachments.** A screenshot the human pastes into the review
UI has no container to copy from, so the renderer downscales and re-encodes it
and hands the bytes to the main process, which writes them into the same
attachments store (`config.attachmentsDir`) the agent copy-out uses — via the
`save-attachment` IPC — and answers with an `attachment://img/<uuid>.<ext>` URL.
That URL alone rides in the message text, so the picture stays out of the row,
out of the `task:updated` that row rides on, and out of every payload that
carries it. The human can also attach a **regular (non-image) file** (drop or
paste it into any compose box) — for extra context, or as input to the program
the agent is building for verification. It takes the same route into the store,
into the `file/` bucket instead, and it has no preview: it rides as a Markdown
*link* (`[name.ext](attachment://file/…)`, distinct from the `![alt](…)` image
form) and the renderer shows it as a filename chip. Which bucket a paste lands
in is read off the extension, and it is what the human→agent leg tells the two
apart by.

A screenshot pasted before the store held them is an inline
`data:image/...;base64,…` URI in the stored text instead. A one-time migration
(`db.ts`'s `migrateInlineScreenshots`) moves those into the store on the next
launch, over every column a compose box can reach; the renderer goes on
rendering `data:image/*` images, so a picture the migration could not read is
still shown rather than lost.

The mirror-image `mountEmbeddedAttachments` (`attachments.ts`) handles the
human→agent leg for all three: right before a turn runs it materializes each
attachment in that turn's prompt as a real file under
`.agent/review-attachments/<turn-id>-<n>…` in the workspace and swaps the
reference for that path — a screenshot copied out of the store (or decoded from
its inline base64) to a keyed image path, a regular file copied out to a path
that keeps its original filename — so the model reads the attachment as a file
instead of being handed a dead `attachment://` URL it can't open (or paying tens
of thousands of tokens to read base64). It never changes what's
*stored* (the DB keeps the human's original reference); the rewrite is recomputed
from workspace files each turn, so it's safe on retries, and a write failure
leaves the original reference in place.

**When a stored attachment is reclaimed.** An attachment outlives the message it
was written in, but not the install. Four moments unlink one, all of them through
`Orchestrator#reclaimAttachments`, which removes a file once no row in
`ATTACHMENT_REF_COLUMNS` still names it:

- **Deleting a request** takes its own rows' attachments with it, a draft
  included (`deleteTask`).
- **Editing a draft** takes whatever its text stopped naming (`updateDraft`), so
  a chip removed from the compose form releases its file on the next autosave.
- **A compose box with no row behind it** — the conversation reply, the review
  composer, a side question — asks for the release itself when a chip is removed
  (`deleteAttachment`, reached from `useAttachments`'s `remove`).
- **Deleting an unsent review comment** takes what that comment attached
  (`deleteThread`).

The reference check is what lets each of those pass whatever it saw: a file two
requests share, or one the very row being rewritten still names for the moment
between a chip going and its save landing, stays until the last reference goes.
It covers everything in the store — the human's screenshots and files, the
agent's screenshots, drawings, clips, recordings and widget bundles — and it is
the only thing that removes from the store, so a column that can hold an
`attachment://` reference and is missing from that table means a leaked file.
The one attachment kept elsewhere is a **visual image read**'s picture, which
lives in the request's own workspace and goes with it (`storeActivityImage`).

**Drawings (Excalidraw).** The third thing a Markdown *link* in a free-text
field can point at, and the one meant to come **back**: a `.excalidraw` scene
the agent saved in its container, linked by its absolute container path —

```
Sketched the shape: [system.excalidraw](/tmp/system.excalidraw)
```

It travels like a *screenshot*, not like a doc: `extractLinkRefs` copies it out
of the container with `podman cp` into the attachments store, as
`attachment://file/{uuid}.excalidraw` — the **same bucket a human's own file
attachment uses**, because the human is going to replace it. There is nothing to
pin to a revision (the next version of the drawing is the reviewer's, and it is
never a commit), so it isn't a `repo-file://` reference and the file doesn't have
to be committed; `/tmp` is fine. Pre-validated in-container the way an image is
(absolute path, real file, ≤ 15 MB).

What makes it more than an opaque attachment is entirely renderer-side: the chip
for a `.excalidraw` attachment shows a **thumbnail of the scene** (rendered in
the browser by Excalidraw's own `exportToSvg` — nothing is rasterized host-side
or in the container) and is a **button** rather than the inert filename chip,
opening a real Excalidraw editor over the app
(`app/src/renderer/src/drawing.tsx`). "Copy to message" there writes the edited
scene back into the store and drops it on whatever compose box is in scope, where
it stays re-openable until the message is sent (re-opened from *there*, the same
button reads "Save" — it updates that attachment rather than adding another); on send, the existing
`mountEmbeddedAttachments` leg materializes it in the clone and the agent reads
the reviewer's version as an ordinary file. The human can also start one
themselves (the drawing button on every compose box's format toolbar), so a `.excalidraw` attachment
can arrive on a turn's prompt — including the very first one — without the agent
having sent anything. The whole point of the format is that
neither end needs a library to read it — it is documented JSON. See
[`excalidraw-spike.md`](./excalidraw-spike.md), including what the embedded
editor costs and which part of this was a contract decision rather than a use of
one.

**Audio & video.** The fourth thing a free-text field can carry, for what a
still frame can't show: a clip the agent saved in its container, referenced
either as a Markdown **image** (the screenshot form) or as a plain Markdown
**link** (the drawing form) — the extension is what says it's media, so both
work and an agent doesn't have to guess which one this tool wanted:

```
Here's the narration voice, spoken: ![clip](/tmp/narration.wav)
The whole flow, recorded: [demo.webm](/tmp/demo.webm)
```

Supported types are `webm` (video), `mp3` and `wav` (audio) — the three the
review's Chromium plays without a codec question, and enough that `ffmpeg` (in
*this* repo's `.greenhouse/Containerfile`, already there for demo GIFs) can
produce one from anything. It travels exactly like a screenshot: copied out of
the container at signal time by `extractAttachments`/`extractLinkRefs`, so it may
sit anywhere (`/tmp` included), needs no commit, and is pre-validated
in-container (absolute path, real file, ≤ 15 MB) like every other copy-out. The
one thing that differs is the bucket — `attachment://media/{uuid}.{ext}` rather
than `img`/`file` — so a glance at a stored message says which kind a URL is.

Renderer-side it is a **player**, not a chip: `markdown.tsx`'s `mediaHtml` emits
a `<video controls preload="metadata">` or `<audio controls preload="metadata">`
(by extension) on the URL, so the human presses play in the conversation and
nothing is downloaded, decoded in JS, or handed to an external app. `preload`
being `metadata` is what keeps a message with several clips in it costing their
durations rather than their bytes on render. The bytes come off disk through the
same `attachment:` protocol an image does — matched by that scheme's own CSP
directive (`media-src 'self' attachment:`, `app/src/renderer/index.html`), and
served with the right `Content-Type` from `ATTACHMENT_MIME`
(`app/src/main/attachment-store.ts`), which is what a media element reads the
container format off. The scheme is deliberately *not* registered with Electron's
`stream` privilege: with it off, `<video>`/`<audio>` buffer the whole response
(which the handler returns in one piece) instead of expecting range requests it
doesn't implement — fine at a 15 MB ceiling, and seeking works once buffered.

A **human's** own audio/video attachment gets the same player for free: dropped
into a compose box it goes to the store like any other regular file
(`attachment://file/<uuid>.mp3`, the `save-attachment` IPC) and the renderer keys
on the *extension*, not the bucket. The same `mountEmbeddedAttachments` leg then
materializes it in the clone as a real file, so the agent can play it back with
whatever it likes.

**Terminal recordings.** What a clip is for a GUI, an **asciicast** is for a
terminal program: the agent records the session it wants to show with
`asciinema rec` (installed in the sandbox image, `orchestrator/sandbox/Containerfile`)
and attaches the `.cast` file, in either of the two forms a clip takes:

```
The whole run: ![the demo](/tmp/demo.cast)
Before the fix: [before.cast](/tmp/before.cast)
```

It records headlessly, which is what makes it usable from a turn that has no
terminal of its own:

```
asciinema rec /tmp/demo.cast -c "<command>"
```

The file travels exactly like a clip — copied out at signal time, `/tmp` fine, no
commit, pre-validated in-container — into its own `attachment://cast/{uuid}.cast`
bucket. Its ceiling is **2 MB** rather than 15 MB, for the same reason a widget
bundle's is: the review parses and replays the whole file rather than streaming
it on demand.

Renderer-side it is a **replay**, and that is the whole reason it is a kind of its
own rather than a video of a terminal. The file holds the session's *own output*
— the bytes the program wrote, escape sequences and all — so the review runs them
through a terminal emulator and draws the result as text in the app's mono font:
sharp at any zoom, selectable, and a fraction of the bytes the equivalent gif
would cost.

**asciinema-player** does that (`app/src/renderer/src/CastPlayer.tsx`), which is
the same project as the recorder on the other end: it owns the format (both
versions, the per-event timings, the header's `idle_time_limit`), the transport
and the poster, so the component hands it the bytes and the look. Its VT is
compiled to WebAssembly, which Chromium refuses to instantiate under a CSP naming
`script-src` unless `'wasm-unsafe-eval'` is in it, so that allowance is in the
renderer's CSP (`app/src/renderer/index.html`) and in `WIDGET_CSP`
(`app/src/main/attachment-store.ts`). It permits WASM compilation and nothing
else: a JS `eval` stays refused, and the bytes still have to come from code the
app ships.

A recording's box drawing and block elements come from whatever font the OS
offers for them, since the app's mono is Plex Mono's latin subset: those glyphs
land at that font's metrics rather than the terminal's cell, which shows as seams
through a TUI's logo or a progress bar. Picking the font a replay draws with is
the human's, the way it is in a terminal.

**Recording an interactive program.** A turn has no terminal of its own, so
driving a full-screen TUI takes a pty driver around the recorder — `expect`, or
`uv run --with pexpect` — that spawns the program, types into it and echoes what
it draws to stdout, with `asciinema rec` wrapped around *that*. Two things are
worth knowing before recording one:

* **Stop while the screen you want is up.** A TUI restores the terminal it took
  over when it quits, so a recording that ends with `/exit` ends on a blank
  screen — and the player's idle frame is the last frame. Killing the pty with
  the result still on it gives the message a poster worth looking at.
* **Give it the size you want to show.** `--window-size 92x16` fixes the
  geometry, and the review scales that to the conversation column; a program that
  resizes mid-session is replayed at the size the header declares.

**Widget bundles.** The fifth thing the copy-out carries, and the first of the two
that are *executed* rather than displayed (the other is a live demo, below): a
single self-contained `.html` file, framed as a live demo inside the comment. It is written as a Markdown **image**, like
every other artifact, and it is the one kind whose **scheme the agent writes**:

```
Try it: ![Sound palette](widget:/tmp/widget.html) and note the third row.
Taller, for a demo that needs the room: ![Palette](widget:/tmp/widget.html?height=380)
```

One slash after the scheme, and no authority: that is a complete URI (RFC 3986's
`path-absolute`, the shape of the minimal `file:/etc/passwd` form), and it is the
reading that makes sense for a path inside a container, which has no host to name.
`widget:///tmp/x.html` is the same path written with an empty authority and works
too; `widget://tmp/x.html` really means the *host* `tmp`, so it is refused
in-container with the fix spelled out rather than guessed at.

Being a reference in the message rather than a card under it is the whole point:
a widget can be introduced, shown and then talked about without breaking the
paragraph. It was a `serve_widget` tool call and a `widget` row until
[`widget-attachment-spike.md`](./widget-attachment-spike.md); both are gone, and
a pre-existing row is carried into the body of the message it was rendering under
on the next launch (`db.ts`'s `migrateWidgetRowsIntoMessages`).

**Why a scheme here and nowhere else.** Every other kind is told apart by its
extension, and `.html` is a general type in a way `.excalidraw` and `.cast` are
not: more than one future thing could take an HTML file as input, so the
reference has to say which one this is. The word is the same one the bucket uses,
so what the agent writes and what Greenhouse stores name the same kind, and the
host stays free to split or version the bucket without changing what agents type.
An `.html` written *without* the scheme is refused in-container with that
sentence rather than with the list of image types, and a widget written as a
*link* is refused too, since it would otherwise pass every check and reach the
human as literal Markdown source. So is a plain link to an `.html` file, which
would reach the human as a link that opens nothing.

**`?height=`** is the one dimension a widget chooses (180-420, default 300; the
width is the conversation column and is not negotiable). It rides in the query
because that is the only channel it has: a widget has no row to carry a number,
and the frame cannot measure its own content — a sandboxed opaque-origin document
exposes no size to its embedder, and its one channel out, `postMessage`, is
deliberately not listened for. It is clamped host-side at rewrite time, so the
renderer reads the stored URL at face value.

Otherwise it travels exactly like a screenshot — copied
out by absolute container path at signal time, `/tmp` fine, no commit — into its
own `attachment://widget/{uuid}.html?height={n}` bucket, with a **2 MB** ceiling rather than
15 MB (a bundle is parsed and run on render, not streamed on demand) and the same
in-container pre-validation as everything else, plus the two mistakes this one
invites: a directory, and a bare `.js` bundle.

Renderer-side it is a **frame**, and like a terminal recording it can be neither
an image nor an element built from a URL — so it takes the same shape: `markdown.tsx`
emits an empty placeholder where the reference was written and the `Markdown`
component portals a real `WidgetCard` into it (`useWidgetMounts`). The alt text
becomes the card's label, beside the strip that says "widget"; the frame is
mounted lazily, 400 px before it scrolls into view, so a conversation carrying
ten widgets does not start ten of them at once.

The bucket is separate because the renderer serves it over a **separate scheme**:
`widget://{uuid}/index.html` (`app/src/main/index.ts`, `widgetFile` +
`WIDGET_CSP`), never `attachment:`. That is not decoration. A self-contained
bundle is inline script, and inline script only runs in a document with a policy
that permits it — which means a real origin: `srcdoc`, `data:` and `blob:`
documents all **inherit the embedder's CSP**, so under the renderer's
`script-src 'self'` such a frame stays silently blank
([`widget-demos-spike.md`](./widget-demos-spike.md) §2 measures all four). The
handler stamps each bundle with `default-src 'none'; script-src 'unsafe-inline';
… connect-src 'none'` — no network of any kind, not even the loopback ports a
live preview publishes, and no reading of other attachments — and the frame adds
`sandbox="allow-scripts"` (opaque origin, no parent access, no top navigation, no
storage) and `allow=""` (no autoplay, camera, mic, clipboard). An opaque origin
makes `localStorage` and `sessionStorage` *throw* on access rather than be
absent, which kills a bundle that reads one as it starts up, so the handler also
serves a prelude ahead of every bundle (`widgetDocument`) that gives each an
in-memory stand-in — a widget still persists nothing, and it now says so at the
foot of its own frame when any uncaught error stops it. The uuid is the
URL's *hostname*, so two widgets are two origins and there is no path to
traverse. `frame-src widget:` in `app/src/renderer/index.html` is what lets the
frame exist at all; `?theme=light|dark` on the URL is a hint the bundle may read,
since it inherits none of the app's styling.

**Live demos.** The sixth thing the copy-out carries, and the widget's bigger
sibling: a **tar archive** holding its own Containerfile and whatever that copies
in, which Greenhouse builds and runs on one loopback port when the human presses
Launch. It is the other kind whose **scheme the agent writes**, for the same
reason a widget's is written — `.tar.gz` says how the bytes are packed, never what
to do with them:

```
Here's the new inbox: ![The new inbox](demo:/tmp/demo.tar.gz) — try the filter.
Opening somewhere else: ![Settings](demo:/tmp/demo.tar.gz?path=/settings)
```

The archive is identified by its **magic bytes**, not its name, so `.tar.gz`,
`.tgz` and a name with no extension all work; a `.zip` is refused with the reason
(the image builder can take a tarball as a build context and cannot take a zip). One slash
after the scheme and no authority, exactly as a widget reference is parsed, and
`demo://tmp/x.tar.gz` is refused as naming the host `tmp`.

Two things are required of the archive and one is optional. A **`Containerfile`
in its root**, standalone (its own `FROM`, its own `CMD`) the way a Live
Revision's is; its `CMD` must serve **`$DEMO_PORT`** bound to `0.0.0.0`, since a
localhost bind is unreachable through the publish. Optionally a
**`poster.png`** (or `.jpg`/`.jpeg`/`.webp`/`.gif`/`.svg`) in the root, which
becomes the picture on the card before the first build and after a failed one.
There is deliberately **no port and no command**: the port is handed to the
container, which removes the two ways a demo used to fail after its turn had
ended.

`tar` is in the sandbox image and `zip` deliberately is not:
`tar czf /tmp/demo.tar.gz Containerfile index.html server.js`.

It travels like a screenshot — copied out by absolute container path at signal
time, `/tmp` fine, no commit — into its own bucket, with the ordinary **15 MB**
ceiling (an archive is built on demand, not parsed on every render, so a widget's
2 MB does not apply) and the same in-container pre-validation as everything else
plus the two questions a launch will ask: is it really a tar, and is there a
Containerfile in it. Both are checked *before* the signal is written, because the
launch happens after the turn has ended and a bad archive would otherwise be a
dead button the agent is no longer there to fix.

The stored form carries what the card needs:
`attachment://demo/{uuid}.tgz?poster=attachment://img/{uuid}.png&path=/inbox`.
Note the **single** stored extension (`.tgz`, never `.tar.gz`): every pattern that
reads a stored name allows exactly one, so a two-part extension would be
unservable and unreclaimable. The poster is named as a whole `attachment://` URL
rather than a bare filename so the store's reclamation scan finds it and it goes
when the demo does.

Renderer-side it is a **card portalled where the reference was written**
(`markdown.tsx` → `DemoCard.tsx`), like a widget: the poster with a launch
overlay, opening the same fullscreen frame a Live Revision opens. Because a first
launch is a real image build rather than a thaw, the loader shows the build log.
Host-side the launch is `LiveRevisionManager`, shared with Live Revisions — see
[`live-preview.md`](./live-preview.md) for what the two share and the three places
they differ, and why a demo attached this way still runs after the request has
been adopted, which the `serve_preview` tool it replaced could not do.

**Markdown doc references.** For the case where the reply itself is the wrong
place for the detail (a design write-up, a migration plan, a table of benchmark
numbers), an agent links a whole *document* instead. Unlike an image (which may
sit anywhere in the container, `/tmp` included), a doc must be **a file in the
repo** — normally one the agent just **committed on the branch** — so the human
can open the very same file in the diff. It is referenced with a plain Markdown
**link** rather than an image, by its repo-relative path (the equivalent
absolute path under `/workspace/repo` is accepted too):

```
See [Design notes](design/notes.md) for the migration plan.
```

A link may also name one of the doc's headings by its GitHub-style slug,
`[Results](design/notes.md#what-was-built)`. The fragment is not part of the path:
it stays after the encoded path in the rewritten URL, and the side sheet opens
scrolled to that heading.

Only a link whose target *looks like* a Markdown path (`.md`/`.markdown`) is
treated this way; a `.excalidraw` link is a **drawing** (below), and an `http(s)`
link, or a link to any other kind of file, is left exactly as written. Unlike a
screenshot, the file is never copied out —
`extractLinkRefs` (`attachments.ts`, run from `extractAttachments` after the image
pass) resolves the clone's current tip commit and rewrites the link to

```
[Design notes](repo-file://{projectId}/{commit}/design%2Fnotes.md)
```

keyed by (project, commit, repo-relative path) rather than a `{uuid}` snapshot —
so the human's side sheet can read the file **live**, and offer a revision
selector, instead of being stuck with whatever it looked like at signal time. A
path that resolves outside the checkout, or one that isn't actually committed at
that commit, is an error, not a silent rewrite. Pre-validated in-container
(inside the repo, real file, ≤ 2 MB — a doc is rendered, not downloaded) so a bad
reference comes back as a tool error the agent can still fix inside the turn —
though only the working-tree half of that check runs in-container; a reference to
a file that exists but isn't yet committed still comes back as a doc reference
error once `extractLinkRefs` looks for it at the resolved commit. The commit
itself is pulled into the host repo under a namespaced ref
(`refs/greenhouse/tasks/{taskId}`, `preserveTaskRevision` in `git.ts`) the first
time it's actually referenced — invisible to `git branch`, but enough to keep the
commit (and everything it can reach) from being garbage-collected, so the
reference — and the revision selector — keeps working long after the task's own
clone is gone (abandoned, or adopted/merged and torn down).

The renderer (`markdown.tsx`'s `docRef`) renders such a link as an ordinary inline
link with a doc icon in front of it (a `<button>` under the hood — it opens a
sheet rather than navigating), and clicking it opens the doc **rendered** in a
docked-right side sheet (`DocSheet.tsx`), headed by that repo path in mono, with
a revision selector next to it (reusing the Codebase tab's own
`CodebaseRevisionPicker`) — the reply stays short and the detail is one click
away, in the same window. The sheet reads the file through the same
`readCodebaseFile` IPC the Codebase tab uses, keyed by (project, path, revision),
so switching revisions is just a re-fetch; a non-Markdown file (the popout isn't
Markdown-only) falls back to the shared `CodeView` instead of the Markdown
renderer. A doc's own body may link a *sibling* doc — a plain relative link,
never rewritten (only the top-level reply/comment text passes through
`extractLinkRefs`) — which resolves against that doc’s own (project, revision,
directory) and **pushes a deeper sheet onto the same stack**, at the same
revision, exactly like the LSP peek's own stack of sheets
(`lsp-peek.tsx`'s `LspSheet`); a link to a non-Markdown sibling works the same
way. A `.md` file the *human* attached (`attachment://file/<uuid>.md`, still a
`{uuid}` snapshot — a human attachment has no repo path or commit to key a live
read by) opens the same way instead of sitting there as an inert filename chip;
`attachment://doc/<uuid>.md` (this mechanism's pre-revision form) is still read
the same way too, for messages stored before this changed.

A doc's own body may also **embed an image** — `![the flow](./flow.svg)` next to
the prose it illustrates, which is how every design doc in this repo carries its
diagram. That is raw committed content, so nothing ever rewrote it (only the
reply/comment text passes through `extractAttachments`) and there is nothing to
copy out of a container: like a sibling link it resolves against the doc's own
(project, revision, directory) and is read **live**, through
`readCodebaseImage` — the image sibling of `readCodebaseFile`, which returns the
blob as a `data:` URI (the renderer's `img-src` CSP allows no third form) for the
same extensions an attachment may use, capped at 4 MB. `markdown.tsx`'s
`docImage`/`useDocImages` then render it as a real `<img>`, enlargeable like any
other image in the app; a file that can't be read leaves a short notice in its
place rather than the raw `![…](…)` syntax. Only a doc *from a repo* has a
context to resolve against, so an image path in ordinary reply text — where a
host-side rewrite was supposed to have happened — still stays inert text.

The same two reads back an image **file opened directly** — in the Codebase tab
or in a file sheet — which shows the picture rather than "Binary file — not
shown"; a task's clone (what a diff's file header opens) is read by
`readSourceImage`, `readSourceFile`'s image sibling, since that one utf8-decodes.

![One doc reference's path: agent commits the .md in the repo, the in-container MCP server validates it, the orchestrator resolves and pins the commit in the host repo, and the app reads the file back live — at that commit or any other — when the human clicks the link](./doc-reference-flow.svg)

**Request references.** An agent that can look other requests up (§4.7) cites
them, and there is deliberately **no syntax for it**: it writes the request id or
an integrated commit sha as it would anyway — bare, or inside backticks, as
`` `218f64a` ``. Nothing in the message marks it, and nothing is rewritten at
signal time (unlike an attachment or a doc reference). The *renderer* asks which
of a message's hex-looking tokens are really requests
(`resolveRequestRefs` → `request-ref.tsx`) and links the ones that are; a token
that resolves to nothing stays the plain text it was, because prose is full of hex
that isn't a request.

Doing it at render time rather than on the wire buys two things: an agent has
nothing to learn or get wrong, and **every message already stored** gets its
references too — including the replies that cited a commit long before this
existed. A reference renders as the same token it was, now accented and
underlined with a branch glyph; hovering it opens a peek (GitHub's PR hovercard,
for a request: lifecycle, id, date, title, the ask, and `base ← task/<id>`) and
clicking it opens that request in its own window.

A token resolves three ways, cheapest first: a **request id** by prefix; a
request's own recorded **tip** (its integrated sha, or its branch head); or **any
other commit** on a base branch, by finding the request whose merged range covers
it — so a sha pasted out of `git log` resolves, not just the one commit a request
happened to end at. Resolution is install-wide rather than project-scoped (both
kinds of token are unique across it), cached per token for the window's lifetime,
and batched per message.

---

## 8. Open items

- **Comment `defer` state (optional):** since the agent may leave a comment
  untouched, the UI may want to distinguish "agent explicitly left this open"
  from "not yet processed". Currently modeled implicitly (no reply = untouched).
- **`ts` stamping:** confirmed host-side; agent never stamps time.
- **Ending a turn without killing the session (persistent-session model):**
  the process is now long-lived across turns (§2), so a terminal signal ends the
  *turn*, not the *process*. `runTurn` ends a turn when it reads the turn's
  `result` stream event; a well-behaved agent stops right after its terminal
  tool call, so that arrives on its own. If it doesn't, `applySignal` →
  `endTurnSoon` (after `TERMINAL_SIGNAL_GRACE_MS`) sends the **control-protocol
  interrupt** (`{type:"control_request",request:{subtype:"interrupt"}}` on
  stdin; capability `interrupt_receipt_v1`), which ends the current turn while
  leaving the process alive and warm — a SIGKILL of the process after `2×` that
  grace is the last-resort backstop (it drops the session, so the next turn
  `--resume`s). This replaces the earlier model, where every turn was a one-shot
  process and the turn was ended by killing it (originally SIGTERM, then SIGINT
  so the trailing `result` — the sole source of `total_cost_usd` — still
  flushed). `runTurn`'s classification is lifecycle-based (`sawTerminal`), not
  result-subtype-based, so whatever subtype an interrupted turn's `result`
  carries isn't misread as failure.
- **Per-turn cost accounting (cumulative → delta):** `result.total_cost_usd` (and
  `result.usage`) are **cumulative across the whole session**, not per-turn. The
  old one-shot-per-turn model never saw this — each process reported only its own
  run — so `runTurn` could add `total_cost_usd` directly. With one process
  serving many turns, `runTurn` now charges only the **delta** since the previous
  turn's result (`ClaudeSession.lastCost`); adding the running total would balloon
  both the per-turn and cumulative figures. Token counts still come from
  per-`assistant`-message `usage` (deduped by message id), which is already
  per-turn. As before, the `questions`/`submission` message is created without
  `tokens_used`/`cost_usd` at signal time and patched by `finalizeTurnCost` once
  the turn's `result` has been accounted, and the live "still working" view reads
  `current_turn_*` off `getTask` rather than the lifetime-cumulative totals.
- **Verification debt:** the control-protocol interrupt shape and the
  cumulative-cost semantics are implemented from the Agent SDK docs and confirmed
  against the `claude` CLI's stream-json behavior out-of-band; the end-to-end
  cache win (turns after the first reading cache instead of rebuilding) and the
  interrupt path are still worth confirming against a real container via
  `orchestrator/sandbox/`'s real-turn script, watching `cache_read_tokens` vs
  `cache_creation_tokens` per turn.
- **Signal file rotation/GC:** `signals.jsonl` is destroyed with the clone on
  Adopt; for `ABANDONED` it lives until manual prune (acceptable as audit log).
