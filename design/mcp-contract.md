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

- **One task = one long-lived Claude Code session** (`--session-id <task-uuid>`),
  and — where possible — one long-lived `claude` *process* driven turn-by-turn
  over stdin (`--input-format stream-json`), kept alive and frozen (`podman
  pause`) between turns rather than re-`--resume`d each turn. Clarify → work →
  review-reply → rebase are all phases of the same session. See §2.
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

## 2. Turn model (persistent session)

Each task runs **one long-lived `claude` process**, driven turn-by-turn: the
orchestrator (`ClaudeSession` in `orchestrator/src/orchestrator.js`) spawns
`claude -p --input-format stream-json --output-format stream-json` once, then
each turn writes a single stream-json user message to its stdin and reads until
that turn's `result` event. The process **stays alive between turns** — frozen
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
  stops right after the call (`orchestrator/src/prompts.js` instructs it to), so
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

| Tool                 | Kind         |
|----------------------|--------------|
| `ask_human`          | terminal     |
| `submit_for_review`  | terminal     |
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
end the turn (slot freed) but keep the `claude` process alive, frozen via
`podman pause`. When the human answers, thaw (`podman unpause`) and drive the
next turn by writing `<answers formatted as text>` as a stream-json user message
to the still-open stdin (see §2, §7) — no `--resume`, so the cache stays warm.
Only if that process has since died (e.g. an app restart) does the next turn
respawn and `--resume`.

---

### 4.2 `reply` — non-terminal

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

### 4.3a `serve_preview` — non-terminal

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

### 4.3 `submit_for_review` — terminal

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
// reply_to_comment — threads a reply, no code change
{ "comment_id": "string", "text": "string" }

// dispute_comment — pushes back, no code change
{ "comment_id": "string", "reasoning": "string" }

// resolve_comment — made code changes addressing the comment (does NOT
// resolve the thread; only the human can — see review-view.md §3)
{ "comment_id": "string", "text": "string", "commits": ["sha"] }

// all return: { "ok": true }
```

Each appends a comment (and, for `resolve_comment`, the linked commits) to the
thread in SQLite and pushes to the UI live — none of them touch thread status.
Only a human resolving/reopening a thread (`setThreadStatus`) does that.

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
  ↳ reply("Yes, this can reuse the existing session store — no new table needed.") [non-terminal]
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
guarantee) and remain a literal link. The supported image types are `png`,
`jpeg`, `gif` (animated GIFs play), `webp`, and `svg+xml` — SVG is safe to
render because it only ever reaches the DOM as the `src` of an `<img>` (never
inlined), so scripts inside it don't execute and the `img-src 'self' data:`
CSP still blocks any external fetch.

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
