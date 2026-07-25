# Review View — Data Model

The GitHub-PR-style review surface for an **Adoption Request** (AR): the diff of a
task branch against its base, plus threaded comments the human posts and the
agent responds to. This document defines the persistent data model and the
**live line-migration** algorithm that keeps comments anchored as commits land.

> Companion to [`mcp-contract.md`](./mcp-contract.md). The review-reply tools there
> (`reply_to_comment` / `dispute_comment` / `resolve_comment`) mutate the
> entities defined here — but none of them change `thread.status`; only the
> human can resolve a thread (§3).

---

## 1. Concepts

- **Adoption Request (AR)** — one per task; the review artifact. Analogous to a
  PR, but Adopt advances/creates a branch in the host repo rather than merging to
  trunk.
- **Diff** — computed `git diff <base_tip>...<head_commit>` (three-dot: changes
  on the branch since it diverged from base). `<base_tip>` is resolved by
  `rev-parse <base>` against the **host repo directly** (then that exact commit
  is pulled into the clone by SHA), the same way mergeability resolves it — *not*
  from the clone's own `host/<base>`/local `<base>` ref, which is a mirror that
  can lag the real base after a sibling task advances it or a rebase moves head
  onto a newer tip than the mirror recorded. Using a stale mirror here is what
  made the diff show already-landed commits as if they were the task's own.
- **Thread** — an anchored conversation. Created by a human comment; replies
  (human or agent) append. Carries an **immutable anchor** and a derived
  **display position**.
- **Comment** — one message in a thread. Author is `human` or `agent`. `body`
  is Markdown and may embed screenshots as `data:` URI images, or link a
  Markdown doc the reader opens rendered in a side sheet — see
  [`mcp-contract.md`](./mcp-contract.md) §7. No separate attachment table: an image or a doc
  reference is just part of the same text.
- **Review** — a batch of comments the human composes together and submits in one
  action (GitHub "review" semantics). Submitting a review is what thaws the
  container and resumes the agent with the batch.

Key invariant: **the anchor is immutable source-of-truth; the display position is
always derived.** A bad migration is therefore a display bug, never data loss.

---

## 2. Anchor model

An anchor pins a thread to an exact place in an exact commit's blob:

```jsonc
{
  "commit_sha": "string",       // the commit whose blob this was anchored against
  "file_path": "string",        // path as of commit_sha
  "side": "LEFT" | "RIGHT",     // LEFT = base/old side, RIGHT = head/new side
  "start_line": 0,              // 1-based, inclusive
  "end_line": 0,                // == start_line for single-line
  "line_content_hash": "string" // hash of anchored line(s); tie-breaker for migration
}
```

- **RIGHT** (new code) is the common case: the comment is on a line of
  `head_commit`. As head advances, we migrate from the *old* head to the *new*
  head.
- **LEFT** (original code) anchors to the base side; relevant when the base moves
  on a rebase.
- `line_content_hash` lets migration disambiguate when line-number math is
  ambiguous (e.g. duplicated lines, large insertions) — prefer a hunk-mapped
  line whose content hash matches.

---

## 3. Schema (SQLite)

```sql
-- One AR per task (task lives in the orchestrator's task table).
CREATE TABLE adoption_request (
  task_id            TEXT PRIMARY KEY,
  base_branch        TEXT NOT NULL,
  base_tip           TEXT NOT NULL,       -- base sha the current diff is computed against
  head_commit        TEXT NOT NULL,       -- task branch tip
  mergeability       TEXT NOT NULL,       -- 'CLEAN' | 'CONFLICTS' | 'UNKNOWN'
  updated_at         INTEGER NOT NULL     -- host-stamped
);

-- A submitted (or in-progress) batch of comments.
CREATE TABLE review (
  id                 TEXT PRIMARY KEY,
  task_id            TEXT NOT NULL,
  author             TEXT NOT NULL,       -- 'human'
  body               TEXT,                -- optional overall review summary
  state              TEXT NOT NULL,       -- 'pending' (composing) | 'submitted'
  created_at         INTEGER NOT NULL,
  submitted_at       INTEGER,
  FOREIGN KEY (task_id) REFERENCES adoption_request(task_id)
);

CREATE TABLE thread (
  id                 TEXT PRIMARY KEY,
  task_id            TEXT NOT NULL,
  review_id          TEXT NOT NULL,       -- review that created it

  -- immutable anchor (§2)
  anchor_commit      TEXT NOT NULL,
  anchor_file        TEXT NOT NULL,
  anchor_side        TEXT NOT NULL,       -- 'LEFT' | 'RIGHT'
  anchor_start       INTEGER NOT NULL,
  anchor_end         INTEGER NOT NULL,
  anchor_hash        TEXT NOT NULL,

  -- derived display position (recomputed on every head/base change; §4)
  display_commit     TEXT,                -- commit the display position is valid for
  display_file       TEXT,                -- may differ if file was renamed
  display_start      INTEGER,
  display_end        INTEGER,

  status             TEXT NOT NULL,       -- 'open' | 'resolved' | 'outdated'
  agent_action       TEXT,                -- 'reply' | 'dispute' | 'resolve' | NULL (untouched)
  created_at         INTEGER NOT NULL,
  FOREIGN KEY (task_id) REFERENCES adoption_request(task_id),
  FOREIGN KEY (review_id) REFERENCES review(id)
);

CREATE TABLE comment (
  id                 TEXT PRIMARY KEY,    -- exposed to the agent as comment_id
  thread_id          TEXT NOT NULL,
  author             TEXT NOT NULL,       -- 'human' | 'agent'
  body               TEXT NOT NULL,
  -- for agent resolutions: the commits that addressed this thread
  linked_commits     TEXT,                -- JSON array of sha, NULL otherwise
  created_at         INTEGER NOT NULL,
  FOREIGN KEY (thread_id) REFERENCES thread(id)
);

CREATE INDEX idx_thread_task   ON thread(task_id, status);
CREATE INDEX idx_comment_thread ON comment(thread_id, created_at);
```

Mapping to MCP tools ([`mcp-contract.md`](./mcp-contract.md) §4.4):

| Tool                | Effect                                                                   |
|---------------------|--------------------------------------------------------------------------|
| `reply_to_comment`  | insert `comment(author='agent')`; `thread.agent_action='reply'`          |
| `dispute_comment`   | insert `comment(author='agent')`; `thread.agent_action='dispute'`        |
| `resolve_comment`   | insert `comment(author='agent', linked_commits=[…])`; `agent_action='resolve'` — status untouched, only a human resolving (setThreadStatus) sets `thread.status='resolved'` |
| _(untouched)_       | no change; `agent_action=NULL`, `status='open'` (see §7 defer)           |
| `suggest_task`      | insert `task_suggestion(comment_id=thread.id, …)` ([`mcp-contract.md`](./mcp-contract.md) §4.3b) — doesn't touch the thread row itself; the UI joins matching rows in as `thread.suggestions` (usually 0 or 1, but calling it more than once against the same comment_id is allowed — e.g. to refine an earlier suggestion — and every one renders its own "create this follow-up" button, or, once filed, a link) alongside the thread's comments |

---

## 4. Review lifecycle & when migration runs

```
human opens AR  → diff rendered from base_tip...head_commit
human adds comments → review(state='pending'), thread rows created,
                      anchors captured against current head_commit
human clicks Submit Review → review.state='submitted'
                      → orchestrator thaws container, resumes agent with batch
agent round (reply/dispute/resolve + new commits) → submit_for_review
                      → head_commit advances → RE-ANCHOR all open threads (§5)
                      → recompute mergeability, refresh diff
                      → re-run CI checks against the new head (orchestrator.md §12)
```

The review's **Checks tab** shows, GitHub-style: the host-computed Mergeability
and Agent status, plus the repo's CI checks (`.greenhouse/checks.yaml`
commands, or `.adoption/checks.yaml` for a repo that hasn't migrated — run per
submission — [`orchestrator.md`](./orchestrator.md) §12). CI checks are advisory: they never
gate Adopt/Merge.

Re-anchoring (recomputing every thread's display position) runs whenever the
commit a thread is anchored against is no longer the current head/base, i.e.:

1. after an agent review round advances `head_commit`;
2. after a "Rebase with agent" round rewrites the branch;
3. when the base advances (sibling Adopt / host commits) and the diff is recomputed.

---

## 5. Live line-migration algorithm

Goal: given a thread anchored at `(anchor_commit, anchor_file, side, start..end)`,
compute its display position in `target_commit` (current head for RIGHT anchors,
current base for LEFT anchors) — or mark it `outdated`.

```
migrate(thread, target_commit):
  if thread.status == 'resolved': return            # resolved threads are pinned
  A = thread.anchor_commit
  B = target_commit
  if A == B: display = anchor; return                # nothing moved

  # Follow file renames A..B; if the file was deleted → outdated.
  path_B = follow_rename(thread.anchor_file, A, B)
  if path_B is None: mark_outdated(thread); return

  diff = git_diff(A, B, path_B)                      # hunks with old/new ranges

  new_start = map_line(thread.anchor_start, diff)
  new_end   = map_line(thread.anchor_end,   diff)

  if new_start is TOUCHED or new_end is TOUCHED:
     mark_outdated(thread)                            # the anchored region was rewritten/deleted
  else:
     verify_or_relax(thread, B, path_B, new_start, new_end)  # content-hash check
     set_display(thread, B, path_B, new_start, new_end)
```

`map_line(L, diff)` — map an old-side line number through the hunks:

```
map_line(L, diff):
  offset = 0
  for hunk in diff.hunks (ascending old_start):
      if hunk.old_start + hunk.old_count <= L:
          # hunk entirely before L → shift by (added - removed)
          offset += hunk.new_count - hunk.old_count
          continue
      if hunk.old_start <= L < hunk.old_start + hunk.old_count:
          # L falls INSIDE a modified/deleted hunk → the anchored line changed
          return TOUCHED
      # hunk starts after L → no further effect
      break
  return L + offset
```

- **Direction:** for a **RIGHT** anchor, A/B are successive heads and we map the
  new-side line forward. For a **LEFT** anchor, A/B are successive bases. The
  hunk math is symmetric; pick old/new sides per `anchor_side`.
- **`verify_or_relax`:** after computing a candidate line, compare
  `line_content_hash` against the content at the mapped line in `B`. Match →
  confident migration. Mismatch (rare: pure line shifts that math got wrong near
  duplicated content) → keep the mapped line but flag low-confidence in the UI, or
  fall back to `outdated` if the divergence is large.
- Chained migrations (A→B, later B→C) always recompute from the **immutable
  anchor** against the current target — never A→B→C incrementally — so errors
  don't accumulate.

### Migration outcomes → thread status / display

| Outcome    | `status`   | UI treatment                                                        |
|------------|------------|---------------------------------------------------------------------|
| migrated   | `open`     | thread floats to `display_*` on the current diff                    |
| outdated   | `outdated` | thread collapsed, shown against the **original** blob (`anchor_*`), labeled "on an outdated diff" (GitHub-style) |
| resolved   | `resolved` | pinned; shows the agent's resolution + `linked_commits`             |

`resolve_comment.commits` are stored in `comment.linked_commits` and let the UI
render "fixed in <sha>" and jump to the fixing hunk — but the agent calling
`resolve_comment` does not itself resolve the thread (§3): the human still has
to click Resolve. Once they do, the thread is **pinned** — not migrated
further, and collapsed in the UI (GitHub-style) — since its conversation is
closed even as code keeps moving.

---

## 6. Rebase interaction

"Rebase with agent" rewrites the whole branch, so **every** open thread's
`anchor_commit` becomes unreachable-as-is. Handle it as a bulk re-anchor:

- RIGHT anchors: migrate against the new `head_commit` (post-rebase tip). Threads
  whose hunks survived the rebase migrate; threads on rebased-away lines go
  `outdated`.
- LEFT anchors: base changed, so migrate against the new `base_tip`.
- Because migration always starts from the immutable anchor, a rebase is just
  another "target commit changed" event — no special-casing beyond running §5
  against the new head/base.

---

## 7. Open items

- **Explicit `defer` state.** The agent may leave a comment untouched by design
  (`agent_action = NULL`). Today that's indistinguishable in the UI from "not yet
  processed." Option: let the agent optionally mark a thread `deferred` with a
  reason (a fourth review-reply verb, or an `agent_action='defer'` variant), so
  "intentionally left open" reads differently from silence. Deferred — decide
  when building the review UI.
- **Multi-line / whole-file comments.** Model handles line ranges; a file-level
  comment can use `start=end=0` sentinel or a nullable range. Confirm convention.
- **Content-hash granularity.** Hash per-line vs. whole-range — per-line is more
  robust for single-line anchors; range hash simpler. Lean per-line.
- **Outdated → reactivation.** If a later commit reintroduces the anchored
  content, do we un-`outdated` a thread? Probably no (keep it simple: outdated is
  sticky); note the decision.
