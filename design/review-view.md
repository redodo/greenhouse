# Review View — Data Model

The GitHub-PR-style review surface for an **Adoption Request** (AR): the diff of a
task branch against its base, plus threaded comments the human posts and the
agent responds to. This document defines the persistent data model and the
**live line-migration** algorithm that keeps comments anchored as commits land.

> Companion to [`mcp-contract.md`](./mcp-contract.md). The review-reply tools there
> (`reply_to_comment` / `dispute_comment`) mutate the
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
  **display position**. It renders in two places: inline under its line in the
  diff, and in the request's conversation timeline as part of the review that
  submitted it — there too with **the code it was left on** (line-numbered and
  syntax-highlighted), cut out of the same diff at the derived display position.
  Nothing stores that snippet: like the display position it is recomputed from
  the current diff, and falls back to reading the range from the task's clone
  when the diff doesn't carry those lines (a comment on expanded context).
  Highlighting runs over the whole containing hunk (the clone fallback: over a
  lead-in above the range) before the range is cut out of the result, so a
  snippet starting inside a template literal or block comment is coloured as the
  diff colours the very same lines — highlighting a bare window of a file in
  isolation is what gets that wrong. A **resolved** thread collapses in the
  timeline as it does in the diff (§5), and the snippet collapses with it:
  a closed conversation costs one summary bar, and expanding it shows the code
  again.
- **Comment** — one message in a thread. Author is `human` or `agent`. `body`
  is Markdown and may embed screenshots as `data:` URI images, or link a
  Markdown doc the reader opens rendered in a side sheet — see
  [`mcp-contract.md`](./mcp-contract.md) §7. No separate attachment table: an image or a doc
  reference is just part of the same text.
- **Review** — a batch of comments the human composes together and submits in one
  action (GitHub "review" semantics). Submitting a review is what thaws the
  container and resumes the agent with the batch.
- **Per-file view state** — how far through the diff the human is, as opposed to
  what they said about it. Four kinds, deliberately persisted to three
  different lifetimes, because a review reload (which every comment, viewed
  toggle and agent message triggers) must not undo any of them:
  - *viewed* — a review **mark**, so it lives on the task row
    (`viewed_files`, keyed by a content hash so it auto-clears when that file's
    diff changes) and survives an app restart. Individual **hunks** carry the
    same mark independently (`viewed_hunks`) — see §9.
  - *collapsed* — pure view state, remembered per task in the renderer's
    `localStorage` (`reviewCollapsed:<taskId>`, pruned to the paths still in the
    diff). Seeded once **per view** — the whole-branch diff, or one commit of it
    when reading commit-by-commit — from the stored folds plus whatever is
    currently viewed *in that view*; a file whose viewed mark went stale unfolds
    again, since it needs another look. Per view because "viewed" is keyed by
    content: the same file in the next commit is a different change, unmarked,
    and so arrives unfolded rather than inheriting the fold from the commit
    before it. Only the whole-branch view is stored; a commit's diff is
    immutable, so its folds are re-derived from the marks each time it's opened.
  - *expanded context* — session-scoped on purpose (React state in the file's
    `FileDiff`, keyed on the file's content rather than its object identity so a
    reload of an unchanged diff keeps it). Reopening the review starts from the
    diff again.
  - *folds*, which have the lifetime of expanded context for the same reason:
    React state in the surface that folds, keyed on the diff's content and on
    the layout (§10).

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

### Coarser than a line: file- and commit-level anchors

Some notes aren't about a line — "this whole file is generated, review the
generator instead", "this commit is the mechanical half of the rename". The
anchor coarsens by dropping its **trailing fields to NULL**, not by a sentinel
(the §8 open item, now closed — `start=end=0` would have every reader that
forgets the check silently render on a line that doesn't exist, where a NULL
makes the same omission a visible blank):

| level  | `anchor_file` | `anchor_line` | renders                                    |
|--------|---------------|---------------|--------------------------------------------|
| line   | path          | line          | inline under its line in the diff          |
| file   | path          | **NULL**      | under the file header, collapsing with it  |
| commit | **NULL**      | **NULL**      | under its row in Commits, and in its commit header in Files changed |

`anchor_commit` is never NULL: every thread names a commit, which is what makes
a commit-level anchor the coarsest one and not an unanchored comment. A
commit-level thread ignores `anchor_side` (there is no old/new side to a whole
commit); a file-level one keeps it.

Dropping the `NOT NULL` cost the schema its first **table rebuild**
(`migrateThreadNullableAnchor` in `db.ts` — SQLite can't relax a constraint with
`ALTER TABLE`); every other migration there is still an added column.

Migration (§5) follows the anchor's granularity:

- a **commit** anchor migrates nothing — a commit doesn't move;
- a **file** anchor has no line to invalidate, so it never goes `outdated` for an
  edit; it follows a rename (`migrateFile` → `display_file`) and goes `outdated`
  only when its file is deleted;
- a **line** anchor is unchanged (and still loses its file to a rename).

Both coarse levels are open to the human and to the agent: the file header, a
commit row, and the commit header above a commit-scoped diff in Files changed
each carry a comment affordance. A commit's two surfaces are the same thread
either way, which is what lets a note about the commit itself (its message, say)
be written from the diff the human is already reading. `add_comment`
([`mcp-contract.md`](./mcp-contract.md) §4.8) is the agent's way in. An agent
note is created `submitted = 1`, which keeps it out of `submitReview`'s batch
(so the agent is never handed its own note back as a review comment) and out of
the pending-drafts count. It is otherwise an ordinary thread: the human replies
to it, and **resolving it is the dismissal gesture** — §3's "only the human
resolves" needs no exception.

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

  -- immutable anchor (§2); the line/file columns go NULL for a file- or
  -- commit-level anchor
  anchor_commit      TEXT NOT NULL,
  anchor_file        TEXT,                -- NULL = the whole commit
  anchor_side        TEXT NOT NULL,       -- 'LEFT' | 'RIGHT'
  anchor_start       INTEGER,             -- NULL = the whole file
  anchor_end         INTEGER,             -- NULL = the whole file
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
| _(either)_          | status untouched — only a human resolving (setThreadStatus) sets `thread.status='resolved'` |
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

### The same walk, for a click

A comment anchor is not the only thing that needs carrying forward. Everything
the review does *with code* (a peek, the hover highlight that offers it, the
warm prefetch behind that highlight) resolves against the tree at the current
head, because that is the checkout the language server indexed and the one
`readSourceFile` reads. The ALL view's RIGHT-side line numbers are lines of that
very commit, so they need no translation and got none. A **commit-by-commit**
view's are lines of the commit being read, and once a later commit on the branch
has added or removed anything above them, the tree holds the reviewer's line
somewhere else: clicking an identifier asked the server about whatever had
drifted onto that line number at head, and the sheet came back about a symbol
nobody had clicked.

So a commit view asks for the file's whole map once (`headLineMap` →
`git.ts`'s `lineMap`, the `map_line` walk above run over every line rather than
one) and every gesture translates through it. Two things differ from a thread
anchor's migration, both because a gesture names a place in a tree rather than
annotating a diff:

- **A rename is followed.** The tree knows the file by the name it has at head,
  and a language server asked about the old one answers nothing. A line anchor
  still goes `outdated` on a rename instead, since it has no `display_file` to
  move to.
- **A rewritten line is inert, not outdated.** There is nothing to mark: the
  line simply has no counterpart at head, so it offers no hover highlight and
  nothing to click, exactly as a LEFT-side line does. Resolving the wrong
  identifier is worse than resolving none.

The renderer side is `app/src/renderer/src/tree-lines.ts`.

### Migration outcomes → thread status / display

| Outcome    | `status`   | UI treatment                                                        |
|------------|------------|---------------------------------------------------------------------|
| migrated   | `open`     | thread floats to `display_*` on the current diff                    |
| outdated   | `outdated` | thread collapsed, shown against the **original** blob (`anchor_*`), labeled "on an outdated diff" (GitHub-style) |
| resolved   | `resolved` | pinned; shows the agent's replies                                   |

Nothing the agent does resolves a thread (§3) — it only ever replies, and the
human still has to click Resolve. Once they do, the thread is **pinned** — not migrated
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

## 7. Side questions

A thread is how a reviewer asks for a **change**. A **side question** is how
they ask for an **explanation**: select a span of code *anywhere code is shown* —
the diff itself, an LSP-peek snippet, a file sheet — click *"Deep dive: Ask agent
about this"*, and a chat sheet goes on the side-sheet stack
(`DeepDiveSheet.tsx`, [`side-sheets.md`](./side-sheets.md)) with that code at the
top and a composer under it. The agent answers in a turn of its own and goes back
to waiting. It is deliberately a *side* channel — it never appears in the
request's conversation, never touches the branch, and never moves the task's
lifecycle.

**Why it isn't a thread.** A review comment is a work item: it's batched into a
review, it's submitted, the agent replies/disputes/resolves, and the human
resolves it. A side question has none of that ceremony — no batching, no
resolution, no diff position (it can point at a line in a file the diff doesn't
even touch, reached by following a definition three peeks deep). Overloading
`thread` would have meant a second, statusless species of thread leaking into
the review's pending-comments count and the agent's review-batch prompt.

**Schema.** Two tables (`orchestrator/src/db.ts`):

```jsonc
side_question {
  id, task_id,
  file, start_line, end_line,   // the selection, 1-based inclusive
  snippet,                      // the selected text itself — what was asked about
  head_commit,                  // head it was selected at (provenance only)
  created_at, updated_at
}
side_message { id, question_id, author /* human|agent */, body, turn_id, created_at }
```

**Anchoring is intentionally static.** Unlike a thread's, this anchor is never
migrated when head moves (§5): the question is a transient conversation about
code as it read at the time, not a review artifact that has to survive a
rebase. `snippet` keeps what was actually asked about even if the lines
underneath shift; `head_commit` records where it came from. Re-selecting the
same `(file, start_line, end_line)` reopens the same chat rather than forking a
new one, so closing the sheet loses nothing.

**Turn model.** Asking enqueues a `side_question` turn
(`orchestrator.md` §3) carrying the snippet plus the chat so far, and the agent
ends it with the terminal `answer_side_question` tool
([`mcp-contract.md`](./mcp-contract.md) §4.6). Three consequences fall out of
"this is not work":

- The task **keeps its lifecycle** for the duration (no `START_LIFECYCLE` entry),
  so a request sitting in `AWAITING_REVIEW` still reads as awaiting review while
  it answers. `runTurn` therefore can't classify the turn off a lifecycle change
  and looks for the answer row instead (`side_message.turn_id`). Keeping it
  there is enforced rather than merely asked for: `submit_for_review` and
  `ask_human` are refused on a side-question turn ([`mcp-contract.md`](./mcp-contract.md)
  §3), so a question asked in passing can't move a request mid-review.
- A side-question turn that fails **does not fail the request** — it reports the
  failure into its own chat and leaves the task where it was (`failTurn`), and
  `retryTask` skips over it to find the last real work turn.
- It **holds a concurrency slot** like any other turn and its tokens count
  toward the task's usage: it is a real agent turn, just a cheap one (it reuses
  the same warm session, so it usually costs a `cache_read` and a short reply).

Once a request is integrated (`ADOPTED`/`MERGED`) the peek still works off the
materialized revision, but the container and its session are gone — so the ask
affordance is withheld (`askable`) and the orchestrator refuses the call. The
same withholding happens per *tree* rather than per call site: only a task's own
reviewed clone can be asked about, because that's the tree the agent has — see
[`side-sheets.md`](./side-sheets.md) §2.

![One side question over time: the app sends the selection to the orchestrator, which anchors a chat and queues a side_question turn without touching the lifecycle; the agent reads, answers through the MCP server, and the signal comes back as an event the open sheet renders](./side-question-flow.svg)

Two properties of the above are under review in
[`deep-dive-spike.md`](./deep-dive-spike.md): that the only way back to a stored
chat is re-selecting its exact anchor, and that the turn runs in the task's own
work session. Nothing here has changed yet.

---

## 8. Suggested changes (a Markdown convention)

"Make this line exactly that" is worth saying literally rather than in prose, so
a comment body may contain a fenced **`suggestion`** block — GitHub's convention,
multi-line — holding the exact replacement text for that comment's whole line
range:

````
this reads better as a nullish check:

```suggestion
  const who = name ?? 'world';
```
````

It is deliberately **not** a protocol field. The block travels to the agent
inside the comment text `submitReview` already batches (§4), so nothing new is on
the wire, and no `apply` button is needed: one clause in `prompts.ts`'s
`review_batch` turn asks the agent to apply the block verbatim unless it's wrong
(and to say so if it is), which it does on the same turn it replies. The
structured version — a real suggestion payload with an anchor of its own — stays
out: it would be a protocol change to buy what the convention already gets.

Three small pieces, all in `app/src/renderer/src/suggestion.ts` plus its two call
sites:

- **Writing one.** With a range selected, the leftmost button on the composer's
  format toolbar (*Suggest change*, `comment-box.tsx`) inserts the block
  pre-filled with that range's **current** text (read out of
  the diff the app already holds), so the human edits lines instead of retyping
  them. A range the diff doesn't carry every line of (expanded context outside
  every hunk) gets no button rather than a block silently missing lines. The
  composer's **Preview** tab is handed those same lines, so it renders the block
  the way the posted comment will — a preview that showed only the proposed side
  would be a different render from the one it is previewing.
- **Reading one.** `markdown.tsx` renders the fence as a miniature two-side diff
  — the commented lines over the proposed ones, with `word-diff.ts`'s intra-line
  emphasis — instead of a plain code block. The lines it diffs against are the
  thread's own (§thread-code), which `ThreadCard` is handed; being one shared
  card, it renders identically in the diff thread and in the conversation
  timeline. Without them (a body with no resolvable anchor) only the proposed
  side renders, still labelled.
- **Applying one.** The agent's, on its next turn. Nothing here tracks whether it
  did — its reply and the commits it lands say so, like every other comment.

---

## 9. Viewed marks: files and hunks

Two independent marks, one per granularity. Both are review **marks** on the
task row (§1), keyed by a content hash so they auto-clear when the thing they
were placed on changes; neither is derived from the other.

| | column | key | ticking it |
| --- | --- | --- | --- |
| a whole file | `viewed_files` | `{path: fileHash}` | folds the file away behind its header |
| one hunk | `viewed_hunks` | `{path: [hunkHash]}` | folds that hunk's lines away behind its boundary row |

`hunkHash` is a hash of the hunk's own lines and nothing else
(`hunkHashes` in `ReviewView.tsx`), so a hunk keeps its mark when the file
grows above it — line numbers shift on almost every agent commit — and loses it
the moment the hunk itself is rewritten. Two byte-identical hunks in one file
get an occurrence suffix so ticking the first doesn't tick the second.

**The two never imply each other.** Marking every hunk viewed does not mark the
file viewed and does not fold it; unmarking the file does not unmark its hunks.
A file's mark is "I'm done with this file", a hunk's is "I'm done with this
change" — a reviewer working through a file with many separate changes uses the
second without ever reaching for the first.

Hunk marks exist only where there is more than one hunk to tell apart. A
single-hunk file (a new file, a one-line fix) renders no hunk checkbox: the
file-level mark already covers exactly the same lines.

### The boundary row

A hunk's checkbox lives in its `@@` header — but that header is not a fixed
thing, because expand-context (§1) rewrites the rows around it. So the rule is
stated in terms of the hunk instead: **every hunk of a multi-hunk file renders
exactly one boundary row, and that row carries its checkbox.** What the row
*shows* degrades as the gap above it is expanded:

| gap above the hunk | boundary row | gap arrows |
| --- | --- | --- |
| untouched | `@@ -24 +25 @@ read()` | in the row's own gutter |
| partly expanded | `read()` (`tr.hunk.merged`) | on their own row, at whatever is still hidden |
| fully expanded | `read()` (`tr.hunk.merged`) | gone with the gap |

The line numbers are dropped once anything has been revealed because expanding
makes them continuous — a `@@` jump marker would then be a lie. In the last row
of that table the boundary row is the *only* thing left saying that two hunks
are still two hunks; before this it rendered nothing there at all, and one hunk
ran into the next invisibly.

A boundary row **sticks** while its hunk is being read, pinned just under the
(also sticky) file header the way that header is pinned under the review bar: a
hunk taller than the viewport would otherwise scroll its own
checkbox off the top, exactly when the human has finished reading it and wants to
tick it. Only rows that carry a checkbox pin (`tr.hunk.pinned`) — a single-hunk
file's `@@` row has nothing to keep in reach. Successive rows pin at the same
line, so the next hunk's row slides in over the previous one.

The gap's arrow row is deliberately not the checkbox's home even though it
sometimes survives: it tracks the **hidden lines**, sitting at whatever is left
of the gap, so it drifts away from the hunk boundary as the gap is eaten from
one end — and vanishes when the gap closes.

### Right-click: both marks at the pointer

Sticking the boundary row solves reach for one control. **Right-clicking**
solves it for the rest: anywhere in a file's diff, a menu opens at the pointer
carrying that file's Viewed mark, its fold, and *Open in editor* — and, on a
line of a hunk, that hunk's own mark on the front of the list. Every entry is a
control the header already has; nothing here is a new capability, and the same
menu serves a request and a GitHub PR because the diff is one component either
way. Each item is also picked by a letter while the menu is up (`h` the hunk,
`v` the file, `c`/`e` the fold, `o` the editor), which is `context-menu.tsx`'s
accelerator mechanism, the same one the request rows use.

Three rules keep it honest:

- **Each pair shows only the direction the thing isn't already in** — *Mark as
  viewed* or *Unmark as viewed*, *Collapse file* or *Expand file* — rather
  than one item that means both. This is why `c` and `e` are two letters.
- **A single-hunk file offers no hunk item**, for the reason it grows no hunk
  checkbox: the file's own mark covers exactly the same lines.
- **Which hunk is read off the row**, not off the pointer's y-coordinate: every
  row of the line table is tagged with the hunk it belongs to, and a right-click
  resolves the nearest tagged ancestor. Lines revealed by the expand arrows are
  tagged as context and get the file's menu instead — they sit between two hunks
  and belong to neither. Anything else in the table (a comment thread, an open
  composer) carries no tag at all, so a right-click there falls through to
  Chromium's own menu, which is the one with Copy and Paste in it.

Under those items, on a **single commit's** diff only, the menu ends with a
two-column row stepping to the **previous or next commit**, picked by `p` and `n`:
the same letters the Files changed tab already listens for, and the same two steps
as the commit header's Prev/Next buttons. It is there for the reason the
rest of the menu is: that header scrolls off the top of a long commit, so the way
to the next one goes with the file being read. Two things about it differ from
the rules above. It is one row of two items rather than two stacked items
(`context-menu.tsx`'s `ContextMenuRow`, which also draws the rule above it and
the one between them), and at either end of the commit list the half with nowhere
to step is **disabled rather than left out**, so both directions stay in the same
place. The whole-branch diff (`ALL`) has no commit selected and so has no row.

Wherever the step is made from, it lands in the same place: the top of the new
commit's message, with the *← All changes* button on the row above it behind the
review bar. The offset reached in the old commit's files means nothing in the new
one's, so it cannot be kept, but scrolling to 0 instead would put the request
header back to full size, and every step would replay its shrink on the way back
down. The message row's `scroll-margin-top` (`styles.css`) is what decides that
landing. The request header takes nothing off it: each tab scrolls in a box of
its own under the header (`tab-body.tsx`), so nothing on the tab scrolls behind
the header, and the review bar is the only sticky layer above the row.

---

## 10. Folding

Every surface that shows a whole run of a file folds the way VS Code does: the
review diff in both layouts, the Codebase tab's file view and the file sheet. A
row that starts an **indentation region** (the rows under it are indented
deeper) shows a chevron in the gutter beside its line number. The chevrons
show while the pointer is over the gutter and stay out of the way otherwise.
Folding hides the region's rows behind its first row, which keeps its line
number, shows `⋯` after its text (click to unfold) under a faint wash, and keeps
its chevron, turned towards the hidden lines. Alt-click folds or unfolds the
nested regions along with it.

**Regions come from indentation alone** (`fold-regions.ts`, VS Code's
`indentRangeProvider` on rows), for two reasons. Indentation is the one
structural signal every file has, so a YAML manifest and a Python module fold
as readily as a TypeScript class, and it costs no language server, which the
review may have none of for the file. A region runs to the last deeper row, so
the token closing a block at the opening indent (`}`) stays visible; that is also
what VS Code shows for languages that do have a provider, whose TypeScript
extension trims a range ending on a closing bracket back one line. Off-side
languages (Python, YAML) leave a trailing blank line out of the region; bracketed
ones fold it in.

**In the diff, a region is a run of rows, per hunk.** The rows a layout shows
are not the file's lines: a hunk is a window, and the split layout pairs a
deletion against an addition. So regions are computed over the rows each layout
renders (unified: a row's own line; split: its new-side line, or the old one for
a deletion alone) and end at the hunk's last row at the latest, because the lines
between two hunks are hidden and a block that seems to close at a hunk's last
line may run on into them. Context revealed by the expand arrows gets no
controls. A fold hides the threads anchored on its rows too, so the folded row
counts them beside its `⋯` instead of hiding feedback silently.

**Fold state is view state of the shortest lifetime** (§1): React state in the
surface that folds, keyed on the diff's content so a review reload keeps it, and
on the layout, since the two number their rows differently. Reopening the review
starts unfolded. A jump to a line inside a fold (a search hit, a peek's location)
opens the fold first. Folded rows are unmounted rather than hidden, so the
in-diff search and the file view's find count only what is on screen, and
re-scan when a fold changes.

---

## 11. Syntax highlighting is a function of the whole file

A hunk is a window into the middle of a file, and a grammar's state at the top of
that window comes from lines the diff never carries. Highlighting a hunk on its
own therefore starts at top level and gets everything after the first *closing*
delimiter it meets backwards: a hunk that opens inside a Python docstring shows
the remaining prose as code, reads its closing `"""` as an **opening** one, and
paints the whole function body below it as a string. A JS block comment, a
template literal, a heredoc and a JSX return all invert the same way.

So the diff highlights the **file**, not the hunk (`diff-highlight.ts`):

1. The review reads the shown file's content at the same commit the expand
   arrows read from (`getDiffContext`, one read per file actually rendered — a
   diff's off-screen files never pay for it).
2. The **base** side is reverse-applied from that: each hunk's new-side span
   replaced by its old-side lines, the untouched runs between hunks copied
   across. No second read, and it cannot disagree with the diff on screen.
3. Each side is highlighted in one pass and every diff line — a hunk's own lines
   and expand-context lines alike — takes its HTML from it by line number, after
   checking the line's text is really the one the diff is showing.

That check is what makes the mechanism degrade instead of lie: content read at a
commit that has moved on, or a file longer than the read cap, falls back to
`highlightHunk`'s per-side hunk pass (which is still what the conversation
timeline's comment snippets use — §1). The fallback is also what renders the
first paint, before the read comes back.

---

## 12. Intra-line emphasis

Within a changed block (a run of deleted lines and the run of added lines that
replaces it) `word-diff.ts` emphasises what actually differs, on top of the
row's add/del wash. Always on (`design/code-rendering-spike.md`), computed in
the renderer from the diff text alone.

The two sides are compared as one stream of tokens each, whitespace set aside,
and aligned by a longest common subsequence weighted by token length. Three
marks come out of the alignment:

- **Changed** (`.diff-word-del`, `.diff-word-add`): tokens present on one side
  only, and whitespace that differs between two tokens present on both (a
  reindent's extra spaces, a space added after a comma).
- **Wrapped** (`.diff-word-wrapped`, one blue on both rows): tokens present on
  both sides that moved to another line. A line break inserted or removed before
  a token starts a wrapped run; a break both sides share ends it. An object
  literal broken over eight lines therefore shows its seven moved properties
  wrapped and the one new property added, and joining the lines back shows the
  same marks the other way round.

Two guards keep emphasis off text the wash already explains. A block whose
sides share under 20% of their code (identifiers and keywords, never
indentation or punctuation) gets none; inside a block that passes, a line that
was rewritten wholesale gets none either, unless it is a pure insertion or
deletion, which is exactly the new line among moved ones. A block whose
differing part exceeds the alignment table's cap (a rewrite of hundreds of
lines) is treated as dissimilar.

`scripts/check-word-diff-contrast.sh` measures every mark's wash against the
row and against every syntax token, on both rows, for all themes and modes;
`scripts/screenshot-word-diff.sh` captures the three harness fixtures
(`word-diff`, `word-diff-block`, `word-diff-wrap`).

---

## 13. Open items

- **Explicit `defer` state.** The agent may leave a comment untouched by design
  (`agent_action = NULL`). Today that's indistinguishable in the UI from "not yet
  processed." Option: let the agent optionally mark a thread `deferred` with a
  reason (a fourth review-reply verb, or an `agent_action='defer'` variant), so
  "intentionally left open" reads differently from silence. Deferred — decide
  when building the review UI.
- **Content-hash granularity.** Hash per-line vs. whole-range — per-line is more
  robust for single-line anchors; range hash simpler. Lean per-line.
- **Outdated → reactivation.** If a later commit reintroduces the anchored
  content, do we un-`outdated` a thread? Probably no (keep it simple: outdated is
  sticky); note the decision.
