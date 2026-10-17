# Orchestrator + Task Schema

The spine of the tool: the Electron **main-process** component that owns tasks,
schedules agent turns under a fixed concurrency cap, drives each task's container,
and maps the `signals.jsonl` stream onto state transitions. Every entity in the
other docs (`adoption_request`, `thread`, `comment`) hangs off the `task` table
defined here.

> Companion to [`mcp-contract.md`](./mcp-contract.md), [`review-view.md`](./review-view.md), [`container-sandbox.md`](./container-sandbox.md).

---

## 1. Process architecture

```
Electron main process
  ├── Orchestrator (this doc)         — task lifecycle, scheduler, git ops
  │     ├── Scheduler                 — semaphore + turn queue
  │     ├── TaskRunner (per running)  — podman exec + signal tail
  │     ├── SignalWatcher             — tails <task>/repo/.agent/signals.jsonl
  │     └── GitHost                   — mergeability / rebase / adopt (host-side)
  ├── SQLite (better-sqlite3)         — source of truth for task + review state
  └── IPC bridge  ───────────────────► Renderer (inbox, clarify chat, review view)
```

- Renderer never touches git, podman, or the DB directly — everything goes
  through IPC to the orchestrator. That keeps the sandbox boundary enforceable in
  one place.
- **Bind-mount, not named volume.** `/workspace` is a bind mount from a host dir
  (`~/.greenhouse/tasks/<id>/`, or `~/.adoption/tasks/<id>/` for a home dir
  that hasn't migrated — `orchestrator/src/config.ts`'s `resolveHomeDir`),
  superseding the named-volume example in
  [`container-sandbox.md`](./container-sandbox.md) §4. Reasons: the orchestrator must (a) tail
  `signals.jsonl` directly and (b) run host-side git against the clone for
  mergeability and Adopt — both need the clone visible on the host. With rootless
  Podman `--userns keep-id`, files are owned by the host user, so this just works.

---

## 2. Task schema (SQLite)

```sql
CREATE TABLE task (
  id             TEXT PRIMARY KEY,
  title          TEXT NOT NULL,
  request_text   TEXT NOT NULL,          -- the human's feature request
  base_branch    TEXT NOT NULL,          -- merge target: diff base, mergeability, rebase target
  tip            TEXT,                    -- optional fork point (existing work to rework); null = fork off base_branch
  base_tip_clone TEXT,                   -- base sha captured at clone time
  session_id     TEXT NOT NULL,          -- Claude Code --session-id (== id)
  container      TEXT,                    -- podman container name (null before first run)
  workspace_dir  TEXT NOT NULL,          -- host path bind-mounted to /workspace

  lifecycle      TEXT NOT NULL,          -- see §3 states
  run_state      TEXT NOT NULL,          -- 'idle' | 'running' | 'blocked'
  is_waiting_on_user INTEGER NOT NULL DEFAULT 0, -- 1 while an ask_human question waits for the human's answer
  mergeability   TEXT NOT NULL DEFAULT 'UNKNOWN',  -- 'CLEAN' | 'CONFLICTS' | 'UNKNOWN'

  blocked_until  INTEGER,                 -- rate-limit backoff wake time (host clock)
  error          TEXT,                    -- last failure detail, if any
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL          -- bumped only on a turn-take (human->ai / ai->human), not on every field write
);

-- The pending/running unit of agent work (§3). At most one live row per task.
CREATE TABLE turn (
  id           TEXT PRIMARY KEY,
  task_id      TEXT NOT NULL,
  reason       TEXT NOT NULL,   -- 'initial'|'clarify_answers'|'review_batch'|'rebase'|'human_message'|'side_question'
  prompt       TEXT NOT NULL,   -- the text handed to `claude -r`
  status       TEXT NOT NULL,   -- 'queued'|'running'|'done'|'failed'
  enqueued_at  INTEGER NOT NULL,
  started_at   INTEGER,
  ended_at     INTEGER,
  FOREIGN KEY (task_id) REFERENCES task(id)
);

CREATE INDEX idx_turn_queue ON turn(status, enqueued_at);
```

`lifecycle` values (mirrors [`mcp-contract.md`](./mcp-contract.md) §5):
`QUEUED → CLARIFYING → WORKING → AWAITING_REVIEW → REBASING → ADOPTED | ABANDONED | FAILED`.

`ABANDONED` is the one of those that is **not** terminal: unlike Adopt/Merge it
destroys nothing (the workspace clone, the review and the conversation all
stay — only the container is stopped, giving its memory back; the on-disk Claude
session survives on the bind mount, so picking the request back up costs one
`--resume`), the scheduler simply never picks the task up while it's there, and **Unabandon** puts it back in the
lifecycle Abandon interrupted — recorded on the row as `abandoned_from`
(`abandonTask`/`unabandonTask`). Erasing a request is still Delete's job.

Two orthogonal axes on purpose:
- **`lifecycle`** = where the task is in the product flow.
- **`run_state`** = whether an agent process is currently consuming a slot
  (`running`), idle (waiting on the human or a free slot), or `blocked`
  (rate-limited, awaiting `blocked_until`).

A **concurrency slot is held iff `run_state = 'running'`.** Idle/blocked tasks
hold no slot — this is what makes fire-and-forget + a fixed cap work: a task
parked on `ask_human` frees its slot immediately (resume model).

---

## 2a. Projects

Every task belongs to a **project**, which groups requests under one git
repository so the new-request form doesn't have to ask for a repo path every
time — it inherits the project's:

```sql
CREATE TABLE project (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  host_gitdir    TEXT NOT NULL,          -- absolute path to the repo (worktree, its .git, or bare)
  context_dirs   TEXT,                   -- JSON array of default extra context dirs new requests inherit
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
```

`task.project_id` references it; `task.host_gitdir` is still populated (copied
from the project at task-creation time) rather than joined on every read,
since so much of the git-ops path (`ensureContainer`, `hostRepoDir`,
`refreshUpstream`, Adopt/Merge) already keys off `task.host_gitdir` directly.

The nav rail shows projects the way Discord shows servers — one icon per
project, with an always-present "add project" action below the list — and the
request sidebar shows whichever project is currently selected. Its title is
also a dropdown, the way Discord's server name is: clicking it opens a menu of
what can be done to that project (Configure…, Open folder, Open in terminal),
three of the items the rail's own right-click menu offers. Configure… opens a
**project settings** modal (`updateProject`) that renames the project and
manages `context_dirs` — default extra context directories every new request
in the project inherits (`createDraft` seeds the draft with them; the compose
form can still drop any per-request) — plus the two capabilities that are the
project's to grant rather than the request's: `memories_enabled` (Claude Code's
persistent auto-memory, **on** by default — see [`configuration.md`](./configuration.md) §5
and [`memory-nudge.md`](./memory-nudge.md) for what an empty store costs) and
`request_query_enabled` (its agents may look up its *other* requests,
**on** by default — see [`mcp-contract.md`](./mcp-contract.md) §4.7). The repository path is shown
there but not editable — moving a project's repo isn't supported yet.
Otherwise kept minimal: per-project toolchain layering lives in the repo itself
(`.greenhouse/Containerfile`, see [`container-sandbox.md`](./container-sandbox.md)'s "Per-project
Containerfile extension"), not on the project row.

The rail's order is `project.sort_order` (an integer, defaulting to
append-at-end for new projects), not `created_at` — it can be manually
reordered two ways, both landing in `reorderProject(id, index)`, which drops a
project at an absolute position and renumbers the ranking to 0..n-1, announcing
only the rows that actually moved. The selected project moves one slot at a time
with Ctrl-Shift-K/J (up/down) or Ctrl-PageUp/PageDown (`moveProject(id,
direction)`, a no-op at either end); any project can also be **dragged** there
with the mouse (`app/src/renderer/src/project-drag.ts` — see
[`animations.md`](./animations.md) §4.3 for how the drag hands off to the
reorder coming back).

**Renderer UI state.** So relaunching the app resumes where the user left
off, "where the user left off" is split by whose data it is, not lumped into
one blob:
- Scroll positions and "which request was last open" belong to a specific
  task/project, so they're columns on that row: `task.conversation_scroll_top`,
  `task.commits_scroll_top`, `task.checks_scroll_top` and `task.files_scroll_top`
  (the review pane's four tabs, each a scroller of its own with an offset of its
  own; absolute top-anchored offsets rather than distance-from-bottom, which
  would keep shifting an already-scrolled view whenever content anywhere in
  the pane expands), `project.list_scroll` (request list),
  `project.last_selected_task_id` (per `last_used_branch`'s precedent),
  `project.last_selected_page` (which of the project's pages — Requests /
  GitHub PRs / Codebase — its tab strip was last on; null = never visited,
  which reads as Requests). The
  Codebase tab's own "where you left off" — expanded directories in the tree,
  the active file, and its scroll offset — follows the same rule, also on the
  project row: `project.codebase_expanded_dirs` (JSON array of expanded dir
  paths), `project.codebase_active_file`, `project.codebase_scroll_top`
  (reset to 0 whenever the active file changes). They
  arrive for free the next time that row is fetched (`getTask`/`listTasks`,
  `getProject`/`listProjects`), so there's no separate read to race against
  the row's own load.
- Which *project* is currently open isn't any one row's data, so it stays in
  `settings.ts`'s JSON file (`lastProjectId`) alongside the other app-level
  preferences (`diffLayout` etc.). The page *within* a project is that
  project's own data, hence the column above rather than a second setting
  here: one global page carried the previous project's page across on every
  switch.

Scroll writes are debounced client-side (a tick fires well above 60Hz); the
rest are plain writes on the discrete user action that changes them.

---

## 3. Turns — the unit of scheduling

Everything the agent does is a **turn**: one stream-json user message written to
the task's long-lived `claude` process (`ClaudeSession`; the process is spawned
once and kept alive across turns — see mcp-contract.md §2), running until that
turn's `result` stream event, which a *terminal* MCP signal (`ask_human` /
`submit_for_review`) precipitates. Turns are what the scheduler queues, not tasks.

Turn triggers (each creates a `turn` row with `status='queued'`):

| Trigger (from IPC / event)         | `reason`          | prompt content                          | lifecycle on start |
|------------------------------------|-------------------|-----------------------------------------|--------------------|
| Task created                       | `initial`         | the feature request                     | `WORKING`* |
| Human answered `ask_human`         | `clarify_answers` | formatted answers                       | `WORKING` |
| Human clicked **Submit Review**    | `review_batch`    | comments + referenced hunks             | `AWAITING_REVIEW`→(work) |
| Human clicked **Rebase with agent**| `rebase`          | "fetch <base> fresh, rebase onto FETCH_HEAD, resolve" | `REBASING` |
| Human messaged a busy agent        | `human_message`   | the message, worded for how it arrived (queued behind the running turn, or delivered by interrupting it) | `WORKING` |
| Human asked about selected code    | `side_question`   | the selected snippet + that chat so far | *unchanged*† |

\* The first turn starts in `WORKING`; if the agent calls `ask_human`, lifecycle
moves to `CLARIFYING` and the task goes idle with `is_waiting_on_user=1`.

† A side question ([`review-view.md`](./review-view.md) §7) asks for an
explanation, not work, so it is the one turn that leaves `lifecycle` alone —
the request stays `AWAITING_REVIEW` while it answers. It still queues and holds
a slot like any other turn; it just ends on `answer_side_question` instead, and
a failure reports into that chat rather than failing the request.

A `human_message` turn (`Orchestrator#sendMessage`) is how the reply box stays
usable while the agent is busy, and on a paused request, where sending also
resumes it. The message is appended to the conversation at once and delivered
to the agent as this turn. By default it queues behind the running turn, so the
agent reads it when that turn ends; with `interrupt` the orchestrator ends the
running turn immediately through the same control-protocol interrupt a terminal
signal uses (`ClaudeSession.interruptTurn`), keeping the process alive so the
message turn reuses the warm session. A turn ended this way is classified
`done`, never `FAILED` and never nudged, and the interrupting message records
that turn's id (`message.turn_id`) so the conversation keeps showing the
interrupted work's activity.

---

## 4. Scheduler — semaphore + queue

```
MAX_CONCURRENT = <setting>              # fixed cap on running agents

loop forever (event-driven; wakes on: new turn queued, turn ended, blocked_until reached):
  # requeue any blocked tasks whose backoff elapsed
  for t in tasks where run_state='blocked' and blocked_until <= now():
      set run_state='idle'; ensure a queued turn exists

  while running_count() < MAX_CONCURRENT and queue_has_ready_turn():
      turn = dequeue oldest 'queued' turn whose task.run_state != 'running'
      start_turn(turn)                  # §5 (async; holds a slot)
```

- Tasks beyond the cap sit as `QUEUED` and appear in the inbox as "queued".
- Ordering is FIFO by `enqueued_at`; a priority column could be added later.

---

## 5. Running a turn

```
start_turn(turn):
  task = load(turn.task_id)
  ensure_container(task)                # podman run (first time) or unpause/start (thaw)
  set task.run_state='running', turn.status='running'

  session = live_session(task)         # reuse the warm process if alive, else spawn:
  if not session:                      #   podman exec -i <container> claude -p
      session = spawn(                 #     --input-format stream-json --output-format stream-json
        claude -p --input-format stream-json --output-format stream-json \
               --mcp-config /opt/greenhouse-agent/mcp.json \
               (--resume <id> if session exists on disk, else --session-id <id>))
  prompt = mount_embedded_images(turn.prompt, clone_dir(task))  # attachment:// URLs → real files; mcp-contract.md §7
  session.stdin.write({type:"user", message:{role:"user", content: prompt}})  # stdin stays OPEN

  # SignalWatcher tails <workspace>/repo/.agent/signals.jsonl concurrently.
  on each signal line:
      host-stamp ts; persist; apply_signal(task, signal)   # §6
      if signal is TERMINAL: record it; end the turn (endTurnSoon: control-protocol
                             interrupt after a grace, keeping the process warm)

  await turn's `result` event (or process death):
      classify(task, turn, outcome)                          # §7 (done | rate-limit | failure)
      set task.run_state = 'idle' (or 'blocked')             # slot released
      maybe FREEZE container (§8/§9) — pause if the session's still alive, else stop
      wake scheduler
```

Terminal signals and turn end are decoupled on purpose: the agent calls the
terminal tool (which returns `end_turn:true`) and stops, the Claude process ends
that *turn* (emitting its `result` event) but **stays alive** for the next one,
and the `result` is the scheduler's signal to free the slot. Only the whole task
finishing (Adopt/Merge/delete), a crash, or a rate limit tears the process down.

---

## 6. Signal → transition mapping

Applied as each line lands in `signals.jsonl` (envelope from [`mcp-contract.md`](./mcp-contract.md) §3):

| signal `type`        | effect on state                                                                 |
|----------------------|---------------------------------------------------------------------------------|
| `ask_human`          | `lifecycle=CLARIFYING`, `is_waiting_on_user=1`; store questions; notify inbox. Turn ends on exit. |
| `submit_for_review`  | resolve `head_commit` from the clone; `lifecycle=AWAITING_REVIEW`; append the derived commit changelog to the timeline (committed / force-pushed vs. the prior head), unless its listing is empty; **recompute mergeability** (§8); re-anchor open threads ([`review-view.md`](./review-view.md) §5); notify. |
| `reply_to_comment`   | insert agent `comment`; `thread.agent_action='reply'`.                          |
| `dispute_comment`    | insert agent `comment`; `thread.agent_action='dispute'`. Status untouched — the agent never marks a thread; only a human can resolve one, and the commits addressing a comment surface as the timeline changelog on the next `submit_for_review`. |
| `add_comment`        | insert a `thread` of the agent's own with `submitted=1` (so it is never batched back to it), anchored to a file or a whole commit ([`review-view.md`](./review-view.md) §2). No lifecycle change. |
| `answer_side_question` | insert agent `side_message` on that question; mark the task unread. **No lifecycle change** ([`review-view.md`](./review-view.md) §7). Turn ends on exit. |

`reply/dispute` are non-terminal — several arrive within one
`review_batch` turn before the closing `submit_for_review`.

---

## 7. Rate limits & failures

`classify_exit` inspects the stream-json error events + exit code:

- **Rate-limited** (Claude reports usage limit): `run_state='blocked'`,
  `blocked_until` = the reset time the CLI's own message states, plus a minute so
  the replay does not land on the boundary itself; a message stating no reset time
  we can read gets a flat 15-minute backoff instead. Keep the `turn` row for
  replay. Surface `BLOCKED` in the inbox with the wake time. Scheduler requeues
  when `blocked_until` elapses. The slot is freed meanwhile — other tasks proceed.
- **Clean completion with a terminal signal**: `turn.status='done'`; lifecycle
  already set by the signal.
- **Exit with no terminal signal** (crash, transient error): retry the same turn
  up to N times; then `lifecycle=FAILED`, `error=…`, surface for human action
  (retry / abandon).

Because turns are replayable (`prompt` is stored) and the Claude session persists
on the volume, a requeue is just "run this turn again."

---

## 8. Host-side git operations (`GitHost`)

All run on the **host**, against the bind-mounted clone and the real host repo —
no container exec needed.

- **Mergeability** (after every `submit_for_review`, on manual refresh, and
  whenever a real merge attempt hits a conflict; see below): resolve the base
  against the **host repo directly**, branch-first and verified
  (`resolveBaseSha`: `refs/heads/<base>`, then `refs/remotes/<base>`, then
  anything else, so a tag sharing the branch's name cannot win the way it
  wins a bare `rev-parse`, and a base that no longer resolves is `UNKNOWN`
  rather than a name a clone-side lookup could misread against the clone's
  own frozen refs). Fetch that exact commit into the clone by SHA, then
  answer what "Merge to base" will actually do: when the branch already
  contains the base tip, the rebase the merge performs is a no-op (`CLEAN`,
  the common case right after a submit); otherwise simulate that very
  `git rebase` on a detached HEAD in a throwaway worktree, and report
  `CLEAN`/`CONFLICTS` from its outcome (`UNKNOWN` when it cannot even
  start). A one-shot `git merge-tree` of the two tips answers a different
  question and was wrong in both directions: an edit the branch later
  reverts merges clean but replays with a conflict, and a base that already
  absorbed one of the branch's commits conflicts as a merge while the rebase
  drops the duplicate and applies the rest. Store on `task.mergeability`;
  gates the Merge-to-base button (Adopt and Force apply are deliberately not
  gated). Deliberately does *not* check against the clone's own
  `host/<base>` or local `<base>` ref — those only reflect the host's base
  branch as of the last clone or explicit refresh, so a base that moved
  since (e.g. a sibling task merged into it) would otherwise read back a
  false `CLEAN` right up until a real merge hit the now-current,
  actually-conflicting tip.
- **Rebase with agent** (triggered by a human clicking "Rebase onto `<base>`",
  or automatically when a Merge-to-base attempt fails with a real conflict):
  enqueue a `rebase` turn. The agent, inside the container — whose `host`
  remote is a live bind mount of the host repo, so the *data* is always
  current — must not rebase onto the clone's own `<base>` or `host/<base>`
  refs: as noted above, both can be stale (a one-time snapshot from the
  initial clone, or a mirror of the host's local branch as of the last fetch)
  even though the underlying mount is live. Instead: `git fetch host <base>` +
  `git rebase FETCH_HEAD` — this resolves `<base>` the same way the host repo
  itself would and always lands on its true current tip. Agent resolves,
  verifies, and calls `submit_for_review` (`reason='rebased'`). Host then
  recomputes mergeability and re-anchors threads.
- **Adopt** (human trigger, only when `mergeability='CLEAN'`):
  1. rebase `task/<id>` onto the current base tip in the clone (clean by
     precondition);
  2. fast-forward the host `base_branch` to the rebased tip;
  3. `lifecycle=ADOPTED`, committed and reported to the human immediately; the
     container + workspace dir ([`container-sandbox.md`](./container-sandbox.md) §9) are then destroyed
     as a deferred background job, since that teardown is the slow part and
     the human doesn't need to wait on it.

  Caveat: if `base_branch` is the *checked-out* branch in the host working tree, a
  plain ref update is refused — needs a working-tree-aware update (or refuse Adopt
  while that branch is checked out, prompting the human to switch). See open items.

- **Timeline events for the outcome.** Adopt/Merge/Force-apply each append an
  `integration` message (`payload.event='adopted'|'merged'`) so the conversation
  ends on a timeline event ("You merged this into `main`") rather than a
  lifecycle-only banner. When **Merge-to-base** rebases the work onto a base tip
  that moved since the agent committed, the merged commits get new hashes; the
  orchestrator additionally appends a `commits` message with
  `action='auto-rebased'` (listing the rebased commits that actually landed),
  placed just *before* the `merged` event. Without it, the submit-time changelog
  would be the only commit item and would read as nothing but superseded
  (crossed-out) commits, since none of its SHAs survive the rebase.

---

## 9. Freeze/thaw & crash recovery

- **Freeze** when a turn ends and the task goes idle (`AWAITING_REVIEW` /
  waiting on human). The mechanism depends on whether the task's long-lived
  `claude` process is still alive: if it is (the normal case), `podman pause`
  cgroup-freezes it **in place** so the next turn reuses the warm prompt cache
  (no `--resume` rebuild — mcp-contract.md §2); if it isn't (a crash / rate
  limit / FAILED turn, which all drop the session), `podman stop` fully releases
  it. Either way the bind-mounted clone + `HOME` session state persist.
- **Thaw** lazily inside `ensure_container` when the next turn starts —
  `podman unpause` a paused container, `podman start` a stopped one.
- **Crash recovery** (app restart): SQLite is the source of truth. On boot,
  reconcile: any `run_state='running'` task is stale (the process died with the
  app) → reset to `idle`, mark `session_started` so the replay resumes, keep its
  `turn` row `queued` for replay. Reconcile container existence with `podman ps
  -a`; recreate/stop as needed. No in-flight work is lost because turns are
  replayable and sessions persist on disk — the in-memory warm process is gone,
  so that first post-restart turn respawns and `--resume`s (one cache rebuild).
- **Graceful shutdown**: rather than killing an in-flight `claude` turn (which
  could surface as a `claude exit 1` FAILED task), `Orchestrator#stop()` first
  tries `podman pause` on every running, not-already-human-paused container —
  a cgroup freeze, not a kill — and marks the task `system_paused`. Only a
  container it couldn't pause falls back to the old SIGTERM/SIGKILL-with-grace
  path. On the next boot, `unpauseSystemPaused()` unpauses exactly the
  containers it marked (never one the human paused via the Pause button)
  before `reconcile()` runs, so the requeued turn replays against a
  container that's actually usable.

---

## 10. IPC events to the renderer

Orchestrator → renderer (push), so the inbox and review view stay live:

- `task:updated` (lifecycle / run_state / mergeability / progress) — a *partial*
  row: the fat unchanged fields are withheld and the app merges (see below)
- `task:needs_clarification` (questions payload)
- `task:ready_for_review` (commit range)
- `thread:updated` (agent reply/dispute/resolve; re-anchor results)
- `task:blocked` (rate-limit + wake time)
- `task:failed` (error detail)
- `checks:updated` (a CI check's status changed; §12)
- `checks:output` (a running check's output grew; §12)
- `task:image_build` (the tail of the `podman build` a starting turn is waiting
  on, throttled the way `task:usage` is; empty once the build is over — see
  [`container-sandbox.md`](./container-sandbox.md) "A build is shown while it runs")
- `task:display` (the agent display's newest frame while a turn runs with the
  setting on, sent only when the screen changes; null when it is blank or the
  turn is over; see [`container-sandbox.md`](./container-sandbox.md) "The agent
  display")
- `task:display_video` (one 100ms fragment of the agent display's video, with
  its sound, as base64 MP4, sent only while the app is watching it
  (`watchDisplayVideo`); numbered within its recording's stream; same section)

Renderer → orchestrator (commands): create task, answer clarification, submit
review, rebase-with-agent, adopt, abandon, prune, run-checks (§12).

### The stream is bounded (`orchestrator/src/event-stream.ts`)

Those events cross a **pipe** — the orchestrator server's stdout, which the
Electron main process parses and re-serializes over IPC per window (§1). Writing
to a pipe isn't synchronous: a `write()` that returns false still takes its line,
but everything written *after* it queues in the orchestrator's own heap, with no
ceiling — the same way an unbounded stream capture reaches the heap limit (§12),
except here it's our own output. And the producer is a firehose: one
`agent:activity` per stream-json line of a turn, plus the live token counters
moving once per assistant message.

So every reply and event goes out through one writer that decides what congestion
does to each kind:

- A **reply** is never coalesced and never dropped — a renderer promise is
  awaiting exactly that id.
- A **partial** snapshot event (`task:updated`, see below) coalesces per key too,
  but by *merging* the newer payload into the queued one rather than substituting
  it: each payload only claims the fields it carries, so the one that happened to
  carry a fat field must not be the one thrown away.
- A **snapshot** event (`checks:updated`, `thread:updated`,
  `checks:output`, … — "this changed, here it is / reload it") coalesces per key:
  the newest payload replaces the queued one *in its slot*, so a congested burst
  collapses to one event per key and no row can overtake an append or a delete
  queued after it.
- An **append** (`message:added`, `agent:activity`) keeps its order and is never
  merged.
- A **delete** clears what's still queued for that task and tombstones its id for
  the rest of the congested period, so no coalesced update can land afterwards
  and resurrect a row the app has already forgotten.
- At a hard byte ceiling the oldest **droppable** entries are shed — only ones the
  app can get back (an `agent:activity` is also a line in the task's
  `activity.jsonl`) — and the flush announces the gap as `stream:dropped`, which
  the activity pane answers by refetching.

![What happens to a reply, a snapshot event, an append, and a delete on their way to the app while its pipe is congested, and what the drain then sends](./event-stream-backpressure.svg)

The live token/cost counters get a second treatment on top of that: they go out
as their own small `task:usage` event, throttled to ~4/s (`emitUsage`), instead of
re-sending the whole task row per assistant message — that row holds
`request_text`, which at the time held the human's pasted screenshots as inline
`data:` URIs, so the fat version shipped megabytes hundreds of times a turn to
say a number went up. (A paste is a store URL now — mcp-contract.md §7 — which
takes the megabytes out of that column; what stays is a column worth withholding
on its own, a request text being long-form prose with code snippets in it.)
The renderer merges the counters into the row it already holds.
`orchestrator/scripts/bench-event-stream.ts` measures both against a pipe nobody
reads (one turn of 200 messages: 428 MiB of peak heap before, 4.6 MiB after).

### `task:updated` is a partial row (`emitTask`)

Taking the counters off it left the *genuine* updates — an agent commit, a
lifecycle move, a thread change, a mergeability recompute — still shipping the
whole row: no longer hundreds of times a turn, but still megabytes per event, for
a task whose `request_text` held a couple of pasted screenshots. So a
`task:updated` now carries everything about the row **except** the fat columns
that haven't changed since the last one (`BULK_TASK_FIELDS`: `request_text` and
`pending_payload`), and the app merges it into the row it holds
(`task-merge.ts`) instead of replacing it.

Which of them changed isn't guessed: `updateTask` is the single funnel for writes
to a task row, so it bumps a per-column write count, and `emitTask` sends a column
whenever the count has moved past what its last event carried. Two things make
that safe for a consumer that isn't caught up:

- a task's **first** event has nothing to withhold, so a brand-new task always
  arrives complete — that's how a consumer with no row for it ever gets one from
  the stream alone;
- every event is stamped with `bulk_rev`, the write count per withheld column, so
  a consumer whose copy predates it can tell (its own stamp won't match) and
  refetch the row with `getTask` rather than merge into a stale one.

![What one task:updated carries, what the renderer merges it into, and what happens when it can't](./task-updated-partial-row.svg)

Measured the same way (one turn, 200 assistant messages, 40 genuine updates, a
1 MiB request): the updates go from 40.0 MiB to 1.0 MiB serialized — and that 1.0
MiB is the *one* event that carried the request, the rest being ~0.5 KiB each — the
app-side parse + re-serialize for them from 81 ms to 3 ms, and the orchestrator's
peak heap for the turn from 102.4 MiB to 10.1 MiB.

### The app's row is smaller than the DB's row (`appTaskRow`)

Withholding an *unchanged* column still leaves the case where it changed once and
the app is sent it forever after — and, more to the point, the case the event
stream never covers: `listTasks`, one reply carrying **every** request in the
install, which is the first thing the app asks for at launch and the last thing it
waits for before it can paint its inbox. On a 199-request install that reply was
16.1 MB.

So there is a second, stronger filter, at the protocol boundary rather than in the
event stream: two columns reach the app on a row only for the one lifecycle whose
surface reads them. The activity log is not a task column: it is stored in the
`task_activity_log` table, and the activity pane reads it with `getActivity`.

| column | who reads it | on an app-facing row |
| --- | --- | --- |
| `request_text` | the draft editor (`DraftDetail`) | `DRAFT` only; afterwards the request is the conversation's first message |
| `pending_payload` | the legacy clarify-questions fallback | `CLARIFYING` only; an agent's reply is its `submission` message |

`appTaskRow` applies that to `listTasks`, `getTask`, `getReview`'s `task`, and
every `task:updated` — so the same rule holds however a row reaches the app, and
`task-merge.ts` mirrors the lifecycle table so an absent-by-contract field isn't
mistaken for a stale one worth refetching. The orchestrator's own
`getTask`/`listTasks` still return whole rows; this is about what crosses the
wire.

That reply is 211 KB now, and launch-to-inbox on that install went 2172 ms →
~360 ms (`app/scripts/bench-startup.sh`, median of 5; the rest of the win is the app not parsing
its review-view chunk before its inbox — see app/README.md's "Benchmarking
launch").

![What a launch waits for, before and after](./launch-critical-path.svg)

---

## 12. CI checks

A GitHub-PR-style "checks" surface, run per request and shown in the review's
Checks tab alongside the built-in Mergeability + Agent status.

**Opt-in via a repo-committed manifest.** A repo enables checks by committing
`.greenhouse/checks.yaml` (sibling of the Containerfile extension in
[`container-sandbox.md`](./container-sandbox.md); `.adoption/checks.yaml` still works for a repo that
hasn't migrated off the old dir name — `orchestrator/src/checks.ts`'s
`resolveConfigDir`). It is deliberately **not** Google Cloud Build's
`cloudbuild.yaml`: real Cloud Build runs each step in its own
`gcr.io/cloud-builders/*` image pulled over the network and often needs GCP
credentials — infeasible under the sandbox's Anthropic-only egress allowlist
([`container-sandbox.md`](./container-sandbox.md) §8). Instead this is a minimal, same-shape manifest
whose steps run as plain shell commands **inside the task's own container**:

```yaml
checks:
  - name: build
    run: cd app && bun install && bun run build
  - name: test
    run: |
      cd app
      bun run test
```

Each check's `run` is executed with `bash -lc` in the clone's `/workspace/repo`
(so it reuses whatever toolchain the Containerfile extension installed); `name`
labels it; the **exit code** decides pass/fail. Unlike the Containerfile extension
(read only from the base branch, since it can alter the sandbox), the manifest
is read from the task's **working tree at head**, so a request that adds/edits a
check runs the new version — GitHub-Actions-style. The parser
(`orchestrator/src/checks.ts`) is a tiny dependency-free YAML subset (top-level
`checks:` optional; `|`/`>` block scalars; unknown keys ignored).

**Execution.** `runTaskChecks` mirrors `recomputeMergeability` as a host-driven
refresh: it fires automatically after every `submit_for_review` (against the new
head) and on demand from the Checks tab's *Run checks* button (`runChecks`
command). Because the commands run *inside* the container, it thaws a
review-frozen container first, then runs all of a request's checks
**concurrently** as independent `podman exec` sessions against that one
container — wall-clock is roughly the slowest check rather than their sum —
bounds each with a hard wall-clock timeout, and re-freezes an `AWAITING_REVIEW`
container it thawed once idle again. The `submit_for_review` trigger fires
before the turn that called it has actually finished ending, so the container
it thaws is normally still fully running, not yet paused — a straight race
against that turn's own end-of-turn freeze, which would otherwise land mid-run
and hang every check's `podman exec` against a newly-paused cgroup until its
timeout. Rather than re-thawing per check (which only shrinks the race window,
and doesn't close it for a single long-running check), the turn's own
finally-block freeze checks a `_checksBusy` set and defers entirely to
whichever check run is in flight for that task — the checks run owns the
container's frozen state for its whole duration and hands it back in its own
`finally`. A run **replaces** the task's prior `check_run` rows wholesale — the
table is a *snapshot* against the current head, not a history. Each status
transition emits `checks:updated`, so the tab streams live. Checks are
**advisory only**: a red check never gates Adopt/Merge (that stays purely
mergeability-gated, §8) — it's information for the human reviewer.

**Live output.** Clicking a check in the Checks tab opens a side sheet with its
command's combined stdout+stderr (merged with `2>&1` inside the container so
lines stay in true chronological order). While a check runs, `runTaskChecks`
broadcasts a whole output-so-far snapshot (not a line-by-line delta) via
`checks:output` at most every 200ms, and persists the same snapshot to
`check_run.output` — a sheet opened mid-run catches up in one event rather than
missing whatever already ran, and a fresh `getReview` (e.g. after an app
restart) still shows the latest known partial output. `checks:updated` is
deliberately left out of that hot path — it drives a full `getReview` (a git
diff recompute), too expensive to fire several times a second.

That snapshot is the **tail** of the output (the last 16 KiB, where a failure
explains itself), and no buffer on the way to it holds more than that either: a
check is an arbitrary command holding the stream open for up to ten minutes, so
the podman wrapper reading it (`run()`) caps what it keeps per stream and flushes
a line that never terminates rather than growing one — accumulating a whole
stream is how the orchestrator process reaches its heap limit and dies
(`orchestrator/scripts/bench-check-output.ts` measures both).

---

## 11. Open items

- **Adopt when base is checked out in the host working tree.** Decide: refuse and
  prompt to switch branches, or perform a working-tree-aware fast-forward (`git
  merge --ff-only` in the host repo when safe).
- **`merge-tree` availability.** Requires a recent git; confirm the host git
  version, else fall back to a throwaway-worktree rebase probe for mergeability.
- ~~**Base-moved notification.**~~ Resolved: mergeability is always resolved
  against the host's *current* base tip on demand (see §8), so it's never
  stale when it runs, regardless of which sibling task last advanced the base
  or when. The remaining gap is purely cosmetic — the Checks-tab display can
  still lag behind a base moving until the next recompute — but a real merge
  attempt can no longer succeed-wrongly or fail with no recourse: a
  Merge-to-base that hits an actual conflict now auto-triggers rebase-with-agent
  instead of just surfacing a raw git error.
- **Turn priority / starvation.** FIFO for now; revisit if long rebase turns
  starve quick clarifications.
- **Setting surface.** `MAX_CONCURRENT`, backoff curve, and retry N all belong
  in a settings store the orchestrator reads. (Per-project image customization
  went a different route — a repo-committed `.greenhouse/Containerfile` read
  from the base branch, not an orchestrator setting; see
  [`container-sandbox.md`](./container-sandbox.md)'s "Per-project Containerfile extension".)
