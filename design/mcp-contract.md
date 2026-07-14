# MCP Contract — `adoption-agent`

The MCP server through which a sandboxed Claude Code agent signals the desktop
orchestrator. It is the agent's **only** channel for changing task state or
communicating with the human. Ordinary agent output is treated as
work-in-progress narration and ignored for control flow.

> This document is the reference for the agent↔orchestrator protocol. For the
> surrounding product model (worktrees vs. clones, Adopt, isolation), see the
> companion design notes.

---

## 1. Context & guarantees

- **One task = one long-lived Claude Code session** (`--session-id <task-uuid>`,
  continued with `-r`). Clarify → work → review-reply → rebase are all phases of
  the same session.
- **Full clone per task, in a container.** The host's repo `.git` is mounted
  **read-only** as the clone's remote named `host` (not `origin` — see
  `container-sandbox.md` §4 for why). The agent clones/fetches/rebases from it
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

## 2. Turn model (resume-based)

Tools split into two kinds:

- **Terminal** — the agent calls it, then ends its turn. The orchestrator gives
  the running `claude` process a short grace period (`TERMINAL_SIGNAL_GRACE_MS`,
  `applySignal` in `orchestrator/src/orchestrator.js`, via a handle handed back
  by `podman.js`'s `run({ onSpawn })`) to exit on its own — which lets it flush
  its trailing `result` stream event (the only place `total_cost_usd` arrives)
  — before force-killing it with SIGTERM, then frees the concurrency slot and
  later resumes the session with `-r`. No container parks idle holding a slot
  for more than that grace period. The agent is also told to stop immediately
  after a terminal call (`orchestrator/src/prompts.js`) as a second line of
  defense, but the host no longer merely hopes the model complies.
- **Non-terminal** — returns immediately; the agent keeps working in the same
  turn.

| Tool                 | Kind         |
|----------------------|--------------|
| `ask_human`          | terminal     |
| `submit_for_review`  | terminal     |
| `report_progress`    | non-terminal |
| `reply`              | non-terminal |
| `serve_preview`      | non-terminal |
| `reply_to_comment`   | non-terminal |
| `dispute_comment`    | non-terminal |
| `resolve_comment`    | non-terminal |

The resume tradeoff: answers/inputs from the human arrive as the **next turn's
prompt text**, not as a tool return value.

---

## 3. Server & signal channel

- **Server name:** `adoption-agent`
- **Transport:** stdio MCP server, baked into the container image, registered via
  the container's `.mcp.json` (or `--mcp-config`).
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
terminate the Claude process (slot freed). When the human answers, resume:
`claude -r <session_id> -p` with `<answers formatted as text>` written to
stdin (not an argv element — see §7).

---

### 4.2 `report_progress` — non-terminal

Cosmetic status ping for the fire-and-forget inbox. No state transition.

```jsonc
// input
{ "state": "string", "note": "string?", "pct": "number?" }   // e.g. state:"testing", pct:0.6
// result
{ "ok": true }
```

---

### 4.3 `reply` — non-terminal

A quick conversational reply to the human, posted to the request conversation
immediately, **without ending the turn**. Optional — not expected before every
big change, just where it earns its keep: mainly when the request was, or
raised, a question the agent already knows the answer to, so the human gets
that answer right away instead of waiting for the whole change to land. Unlike
`submit_for_review`'s `reply` (which arrives once, at the end of the turn, with
that turn's whole activity attached), this can be called at any point mid-turn;
the agent keeps working right after.

```jsonc
// input
{ "text": "string" }   // short, conversational (1-3 sentences); may embed a
                        // screenshot as a Markdown image with a data: URI
// result
{ "ok": true }
```

**Orchestrator:** append the text as a time-stamped agent message
(`kind: "reply"`) in the task conversation right away. Because it doesn't end
the turn, the activity generated *after* this call keeps streaming into the
live "agent is working" view rather than being folded into the turn's
already-rendered history — so in the finished timeline this reply always
renders **before** the activity for the work it preceded, not after it.

---

### 4.4a `serve_preview` — non-terminal

Advertise a runnable **live preview** of the work that the human can launch and
interact with from the review (rendered as a click-to-open iframe next to the
submission). Full rationale + lifecycle in `design/live-preview.md`; the short
version: the container is frozen during review, so this records *how to
(re)start* a demo rather than keeping one running.

```jsonc
// input
{
  "label": "string",      // variant name on the card (e.g. "Dark mode")
  "command": "string",    // shell cmd (in /workspace/repo) that starts the server
                          //   in the FOREGROUND bound to 0.0.0.0:<port>; re-run on launch
  "port": 30000,          // container port; must be in the published range (30000-30010)
  "path": "string?",      // initial path the iframe opens (default "/")
  "poster": "string?"     // optional sandbox-file:/data: screenshot (see §7), shown until
                          //   launched and durable after Adopt (container gone)
}
// result
{ "ok": true }
```

Call it once per variant (several are fine — the human compares them). It MUST
bind `0.0.0.0` (a localhost bind is unreachable through the published port);
out-of-range ports are rejected in-container immediately. **Orchestrator:**
persist a `preview` row linked to the current turn (so it renders under that
turn's submission card); resolve `poster` to an inline `data:` URI before
storage (§7). Launch happens later, host-side and human-triggered
(`launchPreview`): thaw the container (`podman start` — *not* a Claude resume),
re-run `command`, health-check the port, hand the iframe a
`http://127.0.0.1:<hostPort><path>` URL.

---

### 4.4 `submit_for_review` — terminal

The single hand-off tool for all three cases: first submission, after addressing
comments, and after a rebase.

```jsonc
// input
{
  "reply": "string?",               // short conversational reply to the human
                                    // (1-3 sentences, posted as the agent's
                                    // comment in the request conversation,
                                    // with the turn's activity attached)
  "base_branch": "string",          // base this was built on
  "head_commit": "string",          // task branch tip sha
  "commits": [{ "sha": "string", "subject": "string" }],
  "reason": "initial" | "addressed_comments" | "rebased"
}
// result
{ "status": "submitted", "end_turn": true }
```

**Orchestrator:** `WORKING`/`REBASING` → `AWAITING_REVIEW`; recompute
**mergeability** against the current base tip; freeze the container; update the
Adoption Request view; append the agent's `reply` to the task conversation as a
time-stamped message.

---

### 4.5 Review-reply tools — non-terminal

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
// reply_to_comment — threads a reply, no code change
{ "comment_id": "string", "text": "string" }

// dispute_comment — pushes back, no code change
{ "comment_id": "string", "reasoning": "string" }

// resolve_comment — made code changes addressing the comment
{ "comment_id": "string", "text": "string", "commits": ["sha"] }

// all return: { "ok": true }
```

Each updates the comment's thread + status in SQLite and pushes to the UI live.
`resolve_comment.commits` feed live line-migration re-anchoring.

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
  **thaw** for review-reply and rebase rounds. The clone on disk is all that is
  needed to resume; the container is disposable.

---

## 6. Lifecycle trace (one full round)

```
resume(prompt = task + clarification answers) → agent works
  ↳ reply("Yes, this can reuse the existing session store — no new table needed.") [non-terminal]
  ↳ report_progress("scaffolding")                 [non-terminal]
  ↳ report_progress("testing", pct=0.8)            [non-terminal]
  ↳ submit_for_review(reason="initial")            [TERMINAL] → AWAITING_REVIEW, freeze, slot freed

human reviews, submits 3 comments
resume(prompt = comment batch) → thaw
  ↳ resolve_comment(c1, commits=[…])               [non-terminal]
  ↳ dispute_comment(c2, reasoning=…)               [non-terminal]
  ↳ reply_to_comment(c3, "handled in c1's fix")    [non-terminal]
  ↳ (c4 left untouched — agent's call)
  ↳ submit_for_review(reason="addressed_comments") [TERMINAL] → recompute mergeability, freeze

human clicks Adopt (mergeability CLEAN)
  → host rebase+ff onto base → destroy container + clone → ADOPTED
```

---

## 7. Screenshots

Any free-text field in §4 (`ask_human.context`, `submit_for_review.reply`,
`reply.text`, `reply_to_comment.text`, `dispute_comment.reasoning`,
`resolve_comment.text`, and the human's comment/note/answer text on the review
side) MAY embed a screenshot as a standard Markdown image with a `data:` URI:

```
![before](data:image/png;base64,iVBORw0KGgo...)
![after](data:image/png;base64,iVBORw0KGgo...)
```

No new tool parameter or signal shape: this rides in the same string the field
already carries, so it works everywhere text does — a UI bug screenshot in a
review comment, a human's sketch of the expected result in an `ask_human`
answer. The renderer recognizes `data:image/*;base64,...` Markdown images and
displays them inline; plain `http(s)` image URLs are intentionally **not**
rendered (no network fetch from the review UI — matches §1's local-only
guarantee) and remain a literal link.

**Agent-only shortcut: `sandbox-file:`.** Typing out a full `data:` URI means
the agent has to *generate the entire base64 blob as output tokens* — for a
sizeable PNG that's tens of thousands of tokens of pure noise, dominating the
turn's latency. Instead, the agent can save the file anywhere under its own
workspace (e.g. a Playwright screenshot written to
`.agent/attachments/foo.png`) and reference it by path relative to the repo
root:

```
![state](sandbox-file:.agent/attachments/foo.png)
```

The orchestrator resolves this **host-side**, in `applySignal`, at the moment
the signal is processed — reading the file straight off the task's workspace
bind mount (`container-sandbox.md` §4, already how `signals.jsonl` itself is
read) and rewriting the reference into the same inline `data:` URI shown
above before the text is ever stored. This has to happen synchronously on
signal arrival, not lazily on render, because the workspace is exactly what
Adopt/Merge destroy and Abandon may prune (§9) — once resolved, the stored
comment/message is just as self-contained and durable as an inline `data:`
URI always was. Everything downstream (DB, renderer, exec-argv replay) is
unchanged and unaware of the shortcut; `sandbox-file:` only exists on the
agent→orchestrator leg, since only the agent has a workspace to reference.
Unreadable files, non-image extensions, and paths escaping the workspace
resolve to an inline `(attachment error: ...)` string rather than failing the
signal. There's a generous (15MB) size ceiling as a safety net, but no
prescriptive downscaling — that guidance existed to bound what the agent
typed out by hand, which no longer applies once the file itself carries the
bytes.

A path escaping the workspace is not just a wrong prefix to retry with: the
resolution happens **host-side**, reading only the task's `/workspace` bind
mount, and nothing outside it is visible from there — in particular, `/tmp`
inside the container is its own tmpfs (`container-sandbox.md` §4), never
bind-mounted, so a file saved under `/tmp` is gone the moment the signal
fires and can never be resolved by any retry; it has to be saved under the
repo checkout in the first place. The path passed to `sandbox-file:` is
relative to the repo checkout root, so if the file lives in a subdirectory
(e.g. a screenshot tool that `cd`s into `app/` first) the reference needs
that prefix too — `sandbox-file:app/.agent/attachments/foo.png`, not
`sandbox-file:.agent/attachments/foo.png`.

Because that host-side resolution only happens after the signal is written —
too late for a terminal tool call to be retried in the same turn — the
in-container MCP server (`orchestrator/sandbox/mcp-server/server.js`) also
pre-validates every `sandbox-file:` reference (extension, workspace-relative
path, existence, size) *before* writing the signal, using the same bind
mount. A bad reference comes back as an ordinary MCP tool error instead of a
signal, so the agent sees it immediately and can fix the path and retry
within the turn — including for `ask_human`/`submit_for_review`, since no
signal means the turn never actually ended. This is a fast, best-effort gate
only; `applySignal`'s host-side `resolveAttachments` stays the canonical
resolver of record.

Plain inline `data:` URIs (no sandbox file to point at — e.g. the human's own
attachments from the review UI) used to carry a caution here: the prompt text
carrying them became a single `claude -p`/exec argument on replay, and Linux
caps any single execve() argument at MAX_ARG_STRLEN (128KiB) — a prompt with
a large-enough embedded image blew past that well before total argv size was
even a factor, failing the spawn with `E2BIG`. This actually happened (a ~300KB
request_text with an inlined screenshot). Fixed by handing
the prompt to `claude -p` over stdin instead (`podman exec -i`,
orchestrator.md §5) — argv now only ever holds fixed flags, so prompt size no
longer matters.

**The other direction: mounting instead of inlining.** Removing the argv
ceiling didn't remove the waste — a human-pasted screenshot embedded as a
`data:` URI in `task.request_text` or a review comment still becomes literal
base64 *prompt text* the model has to read token-by-token, the same tens-of-
thousands-of-tokens cost `sandbox-file:` exists to spare the agent on the way
out. `orchestrator/src/attachments.js`'s `mountEmbeddedImages` is the mirror
image of `resolveAttachments`: right before a turn actually runs (`runTurn`,
after `ensureContainer` has guaranteed the clone exists — doing this any
earlier, e.g. at enqueue time, would race the entrypoint's `git clone`, which
requires an empty target directory), it rewrites every inline `data:image/
...;base64,...` URI in that turn's prompt into a real file under
`.agent/review-attachments/<turn-id>-<n>.<ext>` on the workspace bind mount,
swapping the URI for a plain relative path the agent reads like any other
file in its checkout. Unlike `sandbox-file:`, this never touches what gets
*stored*: `turn.prompt` in the DB and the human's comment/request text keep
the original inline `data:` URI forever (that's what the review UI renders),
only the text actually piped to `claude -p`'s stdin is rewritten, computed
fresh from workspace files that themselves only need to exist for that one
`claude -p` invocation — so it's harmless to recompute on every retry or
resumed turn. A write failure (e.g. a still-thawing workspace) falls back to
the original inline URI rather than erroring — correct either way, just back
to paying the token cost.

---

## 8. Open items

- **Comment `defer` state (optional):** since the agent may leave a comment
  untouched, the UI may want to distinguish "agent explicitly left this open"
  from "not yet processed". Currently modeled implicitly (no reply = untouched).
- **`ts` stamping:** confirmed host-side; agent never stamps time.
- **Host-side process termination on terminal signal (fixed, then
  cost-regression fixed twice):** `applySignal` calls `.kill('SIGTERM')` on the
  turn's `podman exec` process when an `ask_human`/`submit_for_review` signal
  lands, instead of only updating DB/lifecycle state and waiting for the CLI
  to exit on its own. `runTurn`'s exit classification is lifecycle-based
  (`sawTerminal`), not exit-code-based, so the non-zero/null code a SIGTERM
  produces isn't misread as failure. The first version of this killed
  immediately, which reliably beat the CLI's trailing `result` stream event
  (the only place `total_cost_usd` arrives) to the punch — every finished
  turn's own cost silently came out `0`, even though the task's cumulative
  `cost_usd` (used by the live "still working" view) kept whatever total it
  had accrued *before* this behavior shipped, which is why some running
  activities appeared to show cost while finished ones never did. Giving the
  process `TERMINAL_SIGNAL_GRACE_MS` (5s) to exit on its own before
  force-killing it only fixed this halfway: it lets `result` reach
  `turn.cost_usd` in the DB eventually, but the `questions`/`submission`
  message for that turn is created synchronously the instant the signal
  lands — before the grace period even starts — so its `payload` still
  snapshotted a cost of `0` most of the time. Actually fixed by not writing
  `tokens_used`/`cost_usd` into that payload at creation at all; once
  `runTurn` observes the process actually exit and classifies the turn as
  `sawTerminal`, `finalizeTurnCost` re-reads the now-final `turn` row and
  patches the message's `payload` in place, emitting `message:updated` so the
  UI (which applies it in-place instead of only appending, see
  `TaskDetail.tsx`'s `useConversation`) picks up the real number a few seconds
  later. Separately, the live "still working" view was changed to read a new
  `current_turn_tokens_used`/`current_turn_cost_usd` pair off `getTask` (a
  correlated subquery against the running turn) instead of the task's
  lifetime-cumulative `tokens_used`/`cost_usd` — otherwise every in-progress
  turn visually inherited the sum of all prior turns' cost. **Cost-still-0
  residual (fixed with SIGINT):** even with the payload-patch flow above,
  finished turns routinely landed cost `0` because the grace *didn't matter* —
  the kill was a SIGTERM, and SIGTERM (like SIGKILL) tears `claude` down before
  it ever prints its trailing `result` event (the sole source of
  `total_cost_usd`), so no grace length could rescue a cost that was never
  emitted (confirmed by stream logs of `done` turns ending at the terminal
  `tool_result` with no `result` event, and reproduced out-of-band: SIGTERM ->
  exit 143 and no `result`). The fix is the *signal*, not the timing: send
  **SIGINT** — exactly what an interactive Ctrl-C/Escape sends — which
  `claude -p` handles gracefully, stopping the current step and *still*
  printing a final `result` (with `total_cost_usd`) before exiting cleanly
  (verified out-of-band: SIGINT mid-run -> exit 0 + a `result` line). It's
  delivered to the in-container `claude` directly via `pkill -INT -f
  <session_id>` (the same reach-into-the-container path the stale-process
  cleanup uses) rather than to the local `podman exec` client, so it no longer
  depends on Podman forwarding the signal across the container boundary — which
  resolves the prior **residual uncertainty** about whether that forwarding
  even happened. A short `TERMINAL_SIGNAL_GRACE_MS` still lets a well-behaved
  turn exit on its own first, and a SIGKILL of the exec client after `2×` that
  grace is the last-resort backstop that keeps a runaway bounded. Still worth
  confirming against a real container via `orchestrator/sandbox/`'s real-turn
  script.
- **Signal file rotation/GC:** `signals.jsonl` is destroyed with the clone on
  Adopt; for `ABANDONED` it lives until manual prune (acceptable as audit log).
