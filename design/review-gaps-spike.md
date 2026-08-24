# Spike: what's missing from the review experience

**Status:** exploration / decision-support. **Nothing here is built.** Six items
were settled in the first review round (see **Revised after review** below); the
rest is still a survey and a ranking rather than an agreed design. Written
in response to the request: *"What features are we missing that could improve the
review experience for the human. Are we missing capabilities for the agent to make
review more seamless? Do humans need better capabilities to review code and build
confidence in the code? Let's spike this, consider other solutions in the business
(GitHub, GitLab, other review tools) and write a document on what we can do."*

Read [`review-view.md`](./review-view.md) (the comment/anchor model and the
migration algorithm), [`side-sheets.md`](./side-sheets.md) (the overlay surface
every code gesture opens) and [`mcp-contract.md`](./mcp-contract.md) §4 (the tools
the agent actually has) first — this doc is written against all three, and §2 is a
deliberate inventory so that everything in §4 is a *real* gap rather than something
we already ship.

Two conventions borrowed from earlier spikes, because they keep being the right
ones: the frame from [`complexity-metrics-spike.md`](./complexity-metrics-spike.md)
§1 — **information to explore, not a gate** — applies to everything proposed here
too (nothing below should ever block Adopt/Merge); and the line from
[`asking-first.md`](./asking-first.md) — a proposal that would **add or redefine a
contract** (a new project-config surface, a new protocol field, a new lifecycle
state) is flagged **⚑ decision** and is the human's to take, not an agent's.

**Revised across two review rounds**, and the body below reflects what was settled
rather than what the first draft proposed. Round one: **no parsers of other people's
formats** — a risk signal arrives as an existing binary or not at all (§4 B3);
**"what values are tested?"** replaces counting test files, and demotes line
coverage with it (B4, B5); **line provenance is not interesting** — make *asking*
cheap instead, and let the answer turn into a fix (B6); **a real terminal into the
container**, the reviewer's own emulator (B7); **suggestion blocks: yes** (C1); and
**commit splitting already annotates a diff**, so no parallel annotation layer (C2).
C3 gained the better reading of itself (a non-blocking question) from the review's
own question.

Round two corrected one of the answers and reopened one item. **B4's static route is
gone**: reading tested values off test-file references misses every *indirect* call
— a value transformed on its way into a callee appears in no test file — and being
confidently wrong there is worse than being silent, so the section now says plainly
that only dynamic capture answers the question, and names DAP as the LSP-shaped way
to get it. **The terminal is deliberately unguarded** (B7): no identity scrubbing,
the reviewer is trusted in their own container. And **agent-authored comments are
back, narrower** (C2) — as an ordinary comment at *file* or *commit* granularity,
which forces [`review-view.md`](./review-view.md) §8's long-open anchor convention
to be decided.

Every claim about our own behaviour was checked against the code or reproduced;
§8 lists how.

---

## The short version

- **We are the industry's mirror image, and that matters more than any single
  feature.** Every tool in §3 assumes a *human author*, and where AI appears it
  appears as a *reviewer* whose output is advisory. Here it is the other way round:
  a **human reviews AI code**, alone, with no second reviewer and no staging
  environment behind them. The field data says this is a distinct activity, not
  the same one with the roles swapped: on AI-authored PRs, 25.9% of human comments
  are **agent-steering** (imperatives — *run*, *fix*, *rebase*) versus 1.6% on
  human-authored PRs, and 61.4% of AI PRs record **no review activity at all**
  ([arXiv 2605.02273](https://arxiv.org/html/2605.02273v1)). Greenhouse *is* the
  agent-steering tool. So the features worth building are the ones that make one
  human's attention go further — not the ones that coordinate a team.
- **The single biggest gap is evidence, not diff ergonomics.** The agent tells you
  "329 tests pass"; the review has no way to show you the run. The full
  stream-json log *is already on disk* (`turn-<id>.stream.jsonl` in the task
  workspace) — the review just never reads it: `activity.ts` truncates every tool
  result to **240 characters** and every command to 160 before it reaches the UI
  (§4 B1). That's the highest confidence-per-line-of-code item in this document
  and it needs no new contract.
- **Round 2 of a review is unnecessarily expensive**, and we caused it ourselves:
  `prompts.ts` orders the agent to fold fixes into existing commits by rewriting
  history, which is right for the final branch but destroys the per-commit reading
  path the Commits tab offers. There is no "what changed since I last looked" view
  — even though the previous head is already recorded in the timeline
  (`commitChangelog` → the `commits` message's `from`). GitHub, GitLab and Gerrit
  all have this affordance (§3). Also cheap; also no new contract (§4 A1).
- **Four things are simply invisible in the review today**, all verified: a
  **binary or image file** shows as a file header with an empty body (§4 A3 — for
  a repo whose own product is a GUI, and whose agents are *told* to attach PNGs);
  a **stacked task** (one forked from `tip`) re-presents its parent's already-
  reviewed commits, because the review diff ignores `task.tip` (§4 A2); a
  **failing check** names no file or line (§4 B2); and **lockfile / dependency /
  secret-shaped** changes get no more attention than a whitespace fix — which is
  where the escapes actually are (39% of agent PRs carry ≥1 security smell, 82.3%
  of those supply-chain, and 81.1% of genuine leaked secrets got past *both* bots
  and humans — [arXiv 2607.12428](https://arxiv.org/html/2607.12428v1)) (§4 B3).
- **The agent's map of its own diff is its commit series** — which review pointed
  out is durable, already rendered, and the artifact the repo keeps, so nothing
  should duplicate it in our database. What a commit genuinely can't carry is
  **confidence** ("I'm unsure this belongs at this layer" must not become permanent
  history) and a **pointer at code it didn't change**; both fit in the reply it
  already sends, so that remainder is one prompt clause. What review *did* want
  tested is narrower and more interesting: **let the agent leave an ordinary
  comment**, which only makes sense at **file** or **commit** granularity — and that
  forces the whole-file anchor convention [`review-view.md`](./review-view.md) §8
  has had open since before the review UI was built (§4 C2). What is ours either way
  is that the review under-consumes good commit structure: the per-commit walk is a
  tab you land in after picking a sha, not a reading mode.
- **The cheap asymmetry worth fixing:** the human got a low-ceremony side channel
  into the agent (side questions — [`review-view.md`](./review-view.md) §7); the
  agent got nothing back. Mid-review, its only ways to ask one question are a
  thread reply (which waits for the human to submit a whole new review round) or
  `ask_human`, which moves the request out of `AWAITING_REVIEW` into `CLARIFYING`
  and out from under the review view. The interesting version, which review's own
  question surfaced, is a **non-blocking** one: note the question, keep working on a
  stated assumption, attach it to the submission (§4 C3). **⚑ decision.**
- **And the reviewer can't run anything** — the container is sitting right there,
  frozen, with the whole toolchain in it, and there is no way to open a shell in it
  (§4 B7). Agreed in review; it's the "just let me run the test myself" escape hatch
  that no amount of diff tooling substitutes for.
- **One real defect found while spiking:** `submitReview` hands the agent each
  thread's **`anchor_line`**, not the migrated **`display_line`** the human was
  looking at — so a comment left while the agent is still working (which the UI
  explicitly invites) can point the agent at the wrong line (§4 D1). Three-line
  fix; suggested as its own request.
- **What I'd skip:** approvals/+2 scores, CODEOWNERS, reviewer assignment,
  Gerrit's attention set, reactions, draft state, review reminders — all of them
  exist to coordinate *several* reviewers, and we have one (§6). And a *second*
  agent reviewing the first agent's diff is a bigger product decision than it
  looks; §6 argues self-review (C2) beats it per token spent.

**If only four things get built:** B7 (a terminal in the container) and C1
(suggestion blocks), both agreed in review, plus B1 (evidence) and A1
(since-your-last-look). All four are host-side: no project-config surface, no new
protocol field, no lifecycle state.

![One review round, and where the information the reviewer needs stops short: the full tool output that stays in the workspace log, the previous head that is recorded but never diffed, the check output that names no line, and the migrated line number the agent is not told](./review-evidence-gaps.svg)

---

## 1. The frame: we are the mirror image of every tool in §3

Worth stating plainly, because it decides what to port and what to ignore.

In GitHub, GitLab, Gerrit, Graphite, CodeRabbit, Copilot code review and Cursor
BugBot, the human is the **author** and the AI (where present) is a **reviewer**
whose output is advisory. In Greenhouse the AI is the author and the human is the
**only** reviewer — no second pair of eyes, no CI gate that can block (checks here
are advisory by design, [`orchestrator.md`](./orchestrator.md) §12), no staging
deploy between this review and the human's own `main`. Adopt/Merge is the entire
gate.

Four consequences:

1. **The scarce resource is the human's attention.** A feature that saves the
   author work is worth little; a feature that saves the reviewer a *page* of
   reading is worth a lot. This is the ranking function used throughout §4.
2. **The author holds information no reviewer of human code ever gets.** The agent
   knows what it tried and abandoned, which commands it ran and what they printed,
   which files it read to decide, where it guessed. Almost none of that reaches the
   review today — the reply is 1–3 sentences by instruction, and the activity feed
   is a truncated summary. This is the single richest untapped seam in the product,
   and both flagship proposals (B1, B6) mine it.
3. **Team-coordination features are noise.** Approvals, review requests,
   round-robin assignment, attention sets, CODEOWNERS, reactions: every one of them
   answers "who should look at this, and have they?" — a question with one answer
   here. Skipping them is not a compromise (§6).
4. **Trust is calibrated per change, not per author.** A reviewer of a colleague's
   PR carries years of prior about that colleague. Against an agent, the prior is
   flat and the evidence has to be *in* the change. That is why "show me the test
   run" (B1) beats "let me read the diff more comfortably" (A4/A5), even though the
   latter is more fun to build.

One more piece of field data worth internalising: humans "treat AI comments as
advisory rather than authoritative", and involvement on AI PRs is "frequently
expressed through agent steering rather than standalone evaluation"
([arXiv 2605.02273](https://arxiv.org/html/2605.02273v1)). Our review comment *is*
a steering instruction — the agent acts on it and re-submits. That argues for
making steering cheap and precise (C1's suggestion blocks, C3's mid-review
question) rather than for adding review ceremony.

---

## 2. What we already have

This is the part that makes §4 honest. Read it as "do not propose these."

| Capability | Where |
|---|---|
| Diff of `base_tip...head`, base always resolved from the **live host branch** (never a stale clone mirror) | `git.ts` `structuredDiff` · `orchestrator.ts` `reviewRefs` |
| Unified **and** split layout, one keypress apart (`d`), persisted app-wide | `ReviewView.tsx` `LayoutSwitch` |
| Syntax highlighting per line + **word-level intra-line** diff | `highlight.ts` · `word-diff.ts` |
| Expand hidden context around a hunk, in 20-line steps, both directions | `computeGaps` · `getDiffContext` → `fileLinesAtCommit` |
| Comment on **any** line — added, deleted, context, or expanded context — and drag the gutter for a **range** | `FileDiff` · `addComment(startLine)` |
| Threaded comments with immutable anchors + derived, **migrated** display positions | [`review-view.md`](./review-view.md) §2/§5 · `migrateLine` · `reanchorThreads` |
| Batched review (GitHub "review" semantics), pending comments deletable before sending, note-only submit allowed | `submitReview` · `ThreadCard` |
| Resolve / reopen; resolved threads collapse to a summary bar, in the diff **and** in the timeline | `ThreadCard` · `ConvoThread` |
| The commented code shown under a comment in the conversation, cut from the current diff and highlighted in hunk context | `thread-code.tsx` |
| **Viewed** marks keyed by a content hash, so a file that changes **auto-unfolds for another look**; folds persisted per task | `fileHash` · `viewed_files` · `reviewCollapsed:<taskId>` |
| Per-file tree + rail, active-file tracking, narrow-window sheet; `f` to toggle | `FileTree` · `FileRailSheet` |
| In-diff find with match stepping (`Mod+F`, Enter / Shift+Enter) | `DiffSearch` |
| Commits tab → per-commit diff, `n`/`p` to step; force-push shown as such, orphaned commits struck through | `commitList` · `commitChangelog` · `CommitsAction` |
| Checks tab: mergeability, agent state, per-project CI checks with live output in a sheet | `ChecksTab` · `checks.ts` · `CheckOutputSheet` |
| **LSP peek** — definition / references / hover — from any code surface, resolved in the project's own image | `lsp.ts` · `lsp-peek.tsx` · [`lsp-review-spike.md`](./lsp-review-spike.md) |
| **Side questions** — select code anywhere, ask the agent, in a chat that never touches the lifecycle | [`review-view.md`](./review-view.md) §7 · `DeepDiveSheet.tsx` |
| String **search** over the reviewed tree, and whole-**file** sheets at any revision, all on one stack | [`side-sheets.md`](./side-sheets.md) |
| Selection → **add to a request** as a fenced snippet with its `path:line-range` | `snippet-request.tsx` |
| Live **demo** the agent attaches as an archive, built and launched from the review, poster included | [`live-preview.md`](./live-preview.md) · `DemoCard.tsx` |
| Agent attachments — png/jpg/gif/webp/**svg** — plus committed-doc links opened rendered in a sheet | [`mcp-contract.md`](./mcp-contract.md) §7 · `markdown.tsx` |
| `suggest_task` follow-ups, inline on the thread they answer | `TaskSuggestion.tsx` |
| Cross-request references resolved out of prose, with a hover peek | `request-ref.tsx` · `find_requests` |
| Per-turn activity trace (tool calls, durations, tokens, cost) + per-task context size | `ActivityPane.tsx` · `task-usage.ts` |
| Adopt / Merge-to-base / Force apply / Rebase-with-agent / Refresh upstream | `git.ts` · `MergeMenu` |

Several of these have **no equivalent in GitHub or GitLab**: side questions, LSP
peek inside the review, the search/file/peek sheet stack, snippet→request,
agent-advertised live previews, per-request cost and context accounting, and asking
the *author* to rebase. Where §3 says "we're behind", it is behind on a specific
list — not generally.

---

## 3. What the industry has that we don't

Verdict column: **build** (worth doing here), **adapt** (the idea transfers, the
mechanism doesn't), **skip** (structurally not our problem — see §1).

| Capability | Who | Us | Verdict |
|---|---|---|---|
| "**Changes since your last review**" / diff-between-revisions | GitHub (in the *Changes from all commits* dropdown), GitLab (MR diff **versions**, compare N↔M), Gerrit (**Diff Against** patch set), Reviewable (per-revision review state) | ✗ | **build** → A1 |
| Diff against the **parent of a stack**, not trunk | Graphite, Gerrit (relation chain) | ✗ (we have `task.tip` but the diff ignores it) | **build** → A2 |
| **Suggested changes** a reviewer writes and the author applies | GitHub (multi-line since 2020), GitLab | ✗ | **build** → C1 |
| **Image diff** (2-up / swipe / onion-skin) and rich diffs for images + Markdown | GitHub | ✗ (empty body) | **build** → A3 |
| **Check annotations** on the offending line | GitHub, GitLab | ✗ (output blob) | **build** → B2 |
| Keyboard-first review (`j`/`k`, next file, next comment) | GitHub, Gerrit, Reviewable | partial (`n`/`p` commits, `d`, `f`, `Mod+F`) | **build** → A4 |
| **Hide whitespace** / ignore-whitespace diff | GitHub, GitLab, Gerrit | ✗ | **build** → A5 |
| Collapse **generated / vendored** files by default | GitHub (`linguist-generated`), GitLab | ✗ (we detect `generated`/`minified` per file in `scc`, but only in the Codebase tab) | **build** → A5 |
| **Patch/diff coverage** — which changed lines are tested | Codecov, GitLab MR coverage | ✗ | **skip** → the weaker question; B4 asks what the tests *pin* instead |
| **Blame** / provenance for a line | GitHub, GitLab, Gerrit | ✗ in the app | **skip** (settled in review) → B6 makes *asking* cheap instead |
| **PR walkthrough / per-file summary / architecture diagram** authored by the AI | CodeRabbit (cited as its main cognitive-load win), Copilot code review | ✅ *via the commit series*, plus a reply, a committed doc and an SVG | **adapt** → C2: one prompt clause, no tool |
| **Autofix** — the reviewer's finding turned into a patch by an agent | Cursor BugBot (Feb 2026), CodeRabbit (Apr 2026) | ✅ *this is our default loop* | — |
| Security/secret scanning on the diff | GitHub secret scanning + Dependabot, GitLab SAST | ✗ | **adapt** → B3 |
| **Unresolved conversations** surfaced/blocking at merge | GitHub (setting), GitLab | ✗ (we count only *unsent* comments) | **build** (surface, never block) → C4 |
| Approvals, +1/+2 scores, request-changes state | GitHub, GitLab, Gerrit | ✗ | **skip** (§6) |
| CODEOWNERS, reviewer assignment, attention set, reminders | GitHub, GitLab, Gerrit | ✗ | **skip** (§6) |
| Reactions, draft PRs, review threads on non-code files | GitHub, GitLab | ✗ | **skip** (§6) |
| Run the branch yourself (Codespaces / "open in dev environment") | GitHub | partial (an attached live demo, but only what the *agent* attached) | **build** → B7 |

---

## 4. The gaps worth closing

Each item: what's missing → why it matters *here* → what it would take, in this
codebase → rough cost. **⚑ decision** marks the ones that add or redefine a
contract and therefore aren't an agent's to take.

### A. Seeing the change

#### A1. There is no "what changed since I last looked"

`prompts.ts`'s `review_batch` prompt tells the agent, in as many words, *not* to
add an "address review" commit but to **rewrite history** so the fix lands inside
the commit it belongs to. That is the right instruction for the branch that
eventually gets adopted, and it has a cost we currently make the human pay: after
round 2, every commit sha the human had oriented themselves around is gone, the
Commits tab lists a re-shaped history, and the only view of the work is the full
`base...head` diff again. The *viewed* marks help (a file whose content hash
changed unfolds itself) — but that's file granularity, and it can't tell you
*what* in the file changed.

The data is already there. On every `submit_for_review`, `commitChangelog(repo,
baseSha, prevHead, head)` records `{action:'pushed'|'force-pushed', from, to,
commits}` as the payload of a `commits` timeline message — `from` is the previous
head, and its objects are still in the clone. So:

- **Round-delta diff:** `structuredDiff(repo, prevHead, head)`. For a force-push
  within the same base this is *exactly* the semantic delta of the round (both
  sides share the base), which is the ideal reading for "what did it change in
  response to me". For a rebase onto a moved base it also contains the base's own
  movement, and the honest tool there is `git range-diff base prevHead base head`
  — worth having as the "what changed in the rewritten commits" reading.
- **UI:** the review already threads a `view` prop of `'ALL' | <sha>` through
  `ReviewView`/`FileDiff` and re-fetches per-commit diffs through `getDiff(taskId,
  ref)`. This generalises to a **diff-base selector** in the review bar:
  `vs base` (today) · `since the last submission` · `since I last looked` · a
  commit. Threads still anchor and migrate exactly as they do now — the anchor
  model is independent of which diff is on screen ([`review-view.md`](./review-view.md) §2).
- The "since **I** last looked" variant needs one new piece of state: the head the
  human last had open (a column beside `viewed_files`, or derived from the newest
  `review` row's submission). Not a contract — internal task state.

**Cost:** one orchestrator method (`getDiff` already exists — this is a second ref
form), one `<select>`, and the view-state plumbing. Half a day. **Highest ratio of
saved reading to effort in this document.**

#### A2. A stacked task re-presents its parent's work

`task.tip` exists (a fork point distinct from the merge target — the concept
[`github-integration-spike.md`](./github-integration-spike.md) "Base vs. tip"
argued for, and it landed in the schema, the clone setup and the prompt). But
`reviewRefs` still computes `base = base_branch` and the diff as
`base...task/<id>`, so a task forked from `tip` shows **the parent branch's commits
and hunks as its own**. Reproduced in a scratch repo: child forked from
`feature/stack`, base `master` → the review shows 2 commits / 2 insertions where
the task's own work is 1 commit / 1 insertion (§8).

That doc predicted exactly this ("lets the diff *and* the PR both be computed
correctly"); only the diff half is outstanding. It is the same mechanism as A1 — a
**diff base selector** whose default is smarter: when `task.tip` is set and is an
ancestor of head, default the review diff to `tip...head` and label it ("stacked on
`feature/stack`"), with `vs base` one click away. Mergeability and Adopt/Merge stay
against `base_branch` and must not change.

**Cost:** small once A1's selector exists (base resolution + a default + a label).
Do them together.

#### A3. Binary and image files are invisible

`git diff` emits `Binary files a/x and b/x differ` and no hunks; `parseDiff` keeps
the file entry (path, status) and produces `hunks: []`. The review therefore renders
a file header with an **empty body** and `+0 −0` — a new 400 KB screenshot, a
replaced icon, a changed `.png` fixture all read as "nothing happened here." For
this product that's a bad miss twice over: the repo under review is a GUI app whose
assets are images, and our own agents are *instructed* to produce PNG/GIF/SVG
artifacts.

Two sizes:

- **The 20-line version:** detect the `Binary files … differ` marker in `parseDiff`,
  put `binary: true` on the file, and render "Binary file · added / modified /
  deleted" plus both blob sizes instead of an empty table. Removes the "did the
  diff break?" moment. No new IPC.
- **The real version:** an image pair. GitHub's three modes (2-up, swipe,
  onion-skin) are the vocabulary to copy. We need the blobs: a
  `readTaskBlob(taskId, ref, path)` returning a data URI (the `attachment://` and
  `repo-file://` protocol handlers in `app/src/main/index.ts` are the precedent),
  then a viewer — and `ImageModal.tsx` already exists for zoom/pan. **SVG** is text
  and diffs fine today, but wants the rendered pair too.

**Cost:** the marker fix is an hour; the image viewer is 1–2 days including the
IPC. Both are worth it; the marker fix should not wait for the viewer.

#### A4. There is no keyboard path through the diff

The app has a strong shortkey culture (`shortkey-list.ts`, the `Mod+/` peek), and
the review has `f`, `d`, `n`/`p` (commits only) and `Mod+F`. Missing, and standard
everywhere in §3: **next/previous file**, **next/previous comment**, **next
*unresolved* comment**, **toggle viewed**, **open the file sheet for the current
file**. On a 40-file diff this is the difference between reviewing with the
keyboard and reviewing with the scrollbar.

Implementation is unusually cheap here because the machinery exists: `selectFile`
already does reveal-then-scroll with `flushSync` (a lazily-mounted `FileDiff` has
to commit before `scrollIntoView` measures), `threadsByLine` is already a keyed
map, and every file has a stable DOM id (`fileDomId`). Add to `shortkey-list.ts` in
the same commit — that file is documentation that has to be kept in step.

**Cost:** half a day. Highest everyday-comfort return per line.

#### A5. Whitespace and generated files get equal billing

- **Ignore whitespace.** `structuredDiff` runs a fixed `git diff --no-color -U3`.
  Adding `-w`/`--ignore-all-space` behind a toggle is a parameter and a UI switch —
  and it's the classic case where a reformat hides a one-line behaviour change.
- **Generated / vendored / lockfile de-emphasis.** `scc` already reports
  `generated` and `minified` per file for the Codebase tab (`FileStats`), and the
  review already has per-file collapse with persistence. Collapsing a `bun.lock`
  or a generated bundle **by default, with a badge**, costs almost nothing and buys
  back the top of every diff that touches dependencies. Note the interaction with
  B3: collapsed-by-default must not mean *unexamined* — the lockfile's *summary*
  (which packages moved) is exactly what B3 surfaces.

**Cost:** a day for both. Deliberately *not* proposed: any per-project
`.greenhouse/` file listing generated paths — that's a contract, and `scc`'s
detection plus a path heuristic covers it without one.

#### A6. A committed doc's own diagrams don't render in the doc sheet

Found while writing this document, and it undercuts a capability we already ship.
The agent is instructed to move long explanations into a Markdown file on the
branch and link it, and the human reads that file rendered in a side sheet
(`FileSheet`, from an earlier request). But `markdown.tsx`'s `image()` only
resolves two forms of image src — a `data:` URI and an `attachment://` URL — which
is what the renderer's CSP allows (`img-src 'self' data: attachment:`). A
*relative* reference to a sibling file, which is how every design doc in this repo
carries its diagram (`![…](./side-question-flow.svg)`), matches neither and never
becomes an `<img>`. So the doc the agent hands you arrives with its figures
missing — including this one.

Fix: resolve a relative image path against the doc's own repo path (the sheet
already knows it — `repo-file://<project>/<commit>/<path>` carries it, and
`sheets.tsx` already resolves *links* that way) and read it through IPC as a
`data:` URI, which needs no CSP change. A new privileged scheme would be the other
route, but it widens `img-src` for a gain the data: path gets for free. Scope it to
image extensions and to files inside the checkout, the same containment
`docRef` already applies.

**Cost:** half a day. Worth pairing with whatever ships next in the sheet stack.

### B. Trusting the change

#### B1. The agent's own verification is not inspectable — and the data is on disk

The flagship. Today the agent says "329 tests pass and typecheck is green," and the
review offers no way to see that. The activity feed is a *summary by construction*:
`activity.ts`'s `distillEvent` truncates a tool command to **160 characters** and a
tool **result to 240**, `distillLog` keeps the last **400** items, and
`readActivityItems` tail-reads at 4 MB. A test summary line usually doesn't survive
240 characters; a failure certainly doesn't.

But the raw record is retained: `runTurn` writes every stream event of the turn to
`turn-<turnId>.stream.jsonl` in the task's workspace dir, and that dir is a host
bind mount, so the host can read it back without entering the container. **The evidence exists and is thrown away at the
last step before the human.**

Proposal — *full output on demand*: an activity item gains an affordance that
re-reads its own event out of that turn's stream log and shows the untruncated
command and output in a sheet. `CheckOutputSheet.tsx` is the frame to reuse (a
check's live log is the same shape of content, and per
[`side-sheets.md`](./side-sheets.md) §1 it deliberately shares the frame without
joining the stack). Needs a stable per-item cursor (byte offset or event index)
recorded when `activity.jsonl` is written — internal, no contract.

Two things to decide with it:

- **Retention.** `persistActivity` snapshots only the *distilled* items into the DB
  before `destroyTask` wipes the workspace, so today the raw log dies at
  Adopt/Merge. Keeping "the test run that justified merging" past integration is a
  storage-policy question — a **⚑ decision** (how much, for how long), even though
  the read path itself isn't.
- **Grep, not just scroll.** Once a sheet can show the log, "find `FAIL` in this
  turn" is nearly free, and it's what a reviewer actually does.

**Cost:** 1–2 days for the read path. **No new contract, no new project config, and
it directly answers the question a reviewer of agent code asks first.**

#### B2. A failing check doesn't point at anything

`check_run.output` is a blob rendered in a sheet. Every tool in §3 turns a failure
into a line annotation. Full check-annotation modelling would be a contract (a
structured output format the project's checks must emit) — **not** the first step.
The cheap 80%: **linkify `path:line[:col]` tokens** in check output (and in the
activity/stream output from B1) so clicking one opens a **file sheet at that line**
on the existing stack. Every toolchain we care about prints that shape —
`tsc`, `vitest`, `bun test`, `eslint`, `rg`, Python tracebacks. The precedent is
already in the codebase twice: `request-ref.tsx` resolves bare hex tokens in prose
into request links, and `markdown.tsx` turns doc references into `repo-file://`
links.

**Cost:** half a day. Real, contract-free, and it composes with B1 (a stack trace
in a test log becomes navigable).

#### B3. Nothing routes attention to the risky *shape* of a change

This is where the field data is most pointed. Across 4,022 agent PRs, **~39%
contained at least one security smell**, **82.3%** of those were supply-chain
integrity (mutable/unpinned dependencies), hard-coded credentials were **99.6% of
critical findings**, and **81.1% of genuine leaked secrets reached the base branch
past both security bots and human review**
([arXiv 2607.12428](https://arxiv.org/html/2607.12428v1)). In our review, a
`bun.lock` diff and a comment typo are presented identically.

Proposal — a **risk strip** above the file list, with **no new project config**
and, per §1/complexity-metrics §1, **no gating**.

**Revised in review, and the constraint is the interesting part.** The first draft
had us reading lockfiles ourselves (`bun.lock`, `uv.lock`, `go.mod`, …) and
matching our own list of token prefixes. Ruled out:

> *"This gives too much specific knowledge to Greenhouse. Unless there is an
> existing tool that does this, this is a feature that we won't implement in
> Greenhouse. I want to manage complexity."*

Right, and it generalises into a rule worth applying to the whole document:
**knowledge of somebody else's file format is only allowed to arrive as an
existing tool**, never as our parser. `scc` is the precedent already in the tree
(`orchestrator/src/scc.ts`, [`complexity-metrics-spike.md`](./complexity-metrics-spike.md)
§4.6): one static binary in the base image, run per query as a throwaway
`podman run --rm` in the project's derived image over a read-only mount, and we
touch only its own JSON. Both risk rules have such a binary, so the feature
survives the rule intact:

- **Dependency movement** — **`syft`** (Anchore): one Go binary, 30+ package
  managers and lockfile formats (npm/pip/Maven/Go/Cargo/gems/Composer/NuGet/apk/
  dpkg/rpm…), emits SPDX, CycloneDX or its own JSON. Run it over the base tree and
  the head tree, and *set-difference the two package lists* — that's a dozen lines
  of ours over its output, with no format knowledge in them. `trivy` and `cdxgen`
  are the alternates. Then "3 packages added: `x@1.2.3`, …" replaces 900 collapsed
  lockfile lines.
- **Secret-shaped additions** — **`gitleaks`**: one Go binary, 150+ patterns, scans
  a **diff or a commit range** directly, no network, sub-second on a modest diff.
  That replaces the regex list I proposed. (`trufflehog` has ~800 detectors and
  *verifies* them against live APIs — which means egress with the human's secrets,
  so it's the wrong pick inside this sandbox.) Flag with a jump-to-line, never
  block.
- **Sandbox/contract surface touched** — a diff that edits `.greenhouse/`
  (Containerfile, `checks.yaml`, `lsp.json`), `orchestrator/sandbox/hooks/`, or CI
  config is a change to the rules the *next* agent runs under. This one stays
  hand-written on purpose: it is knowledge of **our own** contract, not of a third
  party's format — nothing external could know it, and it costs one path list.
- **Shape stats** — files/insertions/deletions we already compute, plus new
  executables, mode changes and whole-file deletions: all straight from the diff.

Where the rule bites next, and worth ruling on: **B4's test-file globs**
(`*.test.*`, `test/`, `spec/`) are the same species of embedded convention, just a
tiny one. My read is that a path glob is a *heuristic that fails visibly and costs
nothing to carry*, unlike a lockfile parser that silently rots when a format
changes — but it's the same argument in miniature, so it's the human's line to draw.

Framing: this is *attention routing*, the same call
[`complexity-metrics-spike.md`](./complexity-metrics-spike.md) §1 settled for
metrics — legible and comparable, never a gate. The moment it wants to be
configurable per project ("these paths are sensitive"), it becomes a contract —
**⚑ decision**, and explicitly *not* in the first version.

**Cost:** ~2 days, most of it the two binaries in the base image and the
run-in-a-container plumbing `scc.ts` already models.

#### B4. Not "did it write a test?" but "what values does the test pin?"

The first draft proposed counting test files in the diff ("3 of 12 files are tests
· 214 added test lines") — an hour's work, and a real signal for AI-authored code
in that its *absence* is worth asking about. Review reframed it, and the reframe is
better:

> *"I think the more interesting question is, what values are tested? We could
> capture input and output values (or everything in between) and provide this to
> the user, who can then decide whether these input and output values are expected
> and whether coverage is lacking for real-world values."*

That is the question a reviewer of agent code actually has. "There is a test" and
even "this line is covered" (B5) both answer *whether the code ran*; neither
answers *with what*, and "with what" is where agent-written tests go wrong — a test
that pins the behaviour the agent happened to implement, on values nobody would
ever pass, passes forever and proves nothing. The file count is the shallowest
possible proxy for it; keep it as a freebie in B3's strip, but it is not the
feature.

**The first answer to it was wrong, and the way it's wrong is instructive.** The
draft proposed reading the values *statically*: the LSP gives references to a
changed symbol, filter them to test files, and show "here are the 6 cases that pin
this function". One line killed it:

> *"Sounds great at first, but lacks the indirect calls through tests. A parameter
> may be transformed and end up as a different input to another function — which
> should be listed as a tested input for **that** called function."*

Exactly right, and it isn't a gap in the technique, it's the wrong technique. A test
calls `handleRequest({raw: '…'})`; twelve lines down something calls
`parseHeader('x-foo: 1')`. `parseHeader`'s tested inputs are `'x-foo: 1'` — a value
that appears in no test file, produced by a transformation no reference edge
records. Static references answer **"which tests name this symbol"**, which is a
different and much weaker question than "what reaches it when the suite runs".
Worse, it's *confidently* weaker: a function with no test-file references can be
exercised hard through three layers of callers, and a reviewer shown "0 tested
cases" would draw the opposite conclusion. Wrong is worse than missing here.

So the question is only answerable **dynamically** — record actual calls while the
suite runs. That collides head-on with the rule from B3 (no per-language knowledge
of ours), which is what makes the framing matter more than the feature:

- **The LSP-shaped answer: DAP.** We already run a per-project **language** server
  configured by the project ([`lsp-review-spike.md`](./lsp-review-spike.md),
  `.greenhouse/lsp.json`) and speak one protocol to all of them. The **Debug
  Adapter Protocol** is the same architecture for the same reason: existing
  per-language adapters (`debugpy`, `js-debug`, `delve`, `codelldb`, JDWP bridges),
  one wire protocol, and the per-language knowledge lives outside our tree in the
  project's image. A *function breakpoint* on the changed symbol, the suite run
  under the adapter, `variables` read at each hit, resume — that is literally
  "capture input values, including the indirect ones", and it answers the human's
  question as posed. The cost is real and should be stated: every hit is a
  stop/read/resume round trip, so this is a per-symbol investigation ("show me what
  reached *this* function"), never a whole-suite sweep. And it's a second
  project-config surface next to `lsp.json` — **⚑ decision**, and a big one.
- **What the project already emits, if anything** — snapshot/approval artifacts
  (Jest/Vitest `__snapshots__`, `syrupy`, `insta`, ApprovalTests `.approved.*`) are
  recorded *outputs*, committed, and therefore already in the diff we render; today
  they render as anonymous text. Rendering a changed snapshot as "the observed
  output changed, old → new" is presentation, not a mechanism — worth doing on its
  own, and honest about being outputs only, at whatever boundary the project chose
  to snapshot.
- **The zero-surface version that actually works today**, and my recommendation
  ahead of any of the above: **ask the agent**. It has a shell in the container and
  it already runs the suite, so "instrument `parseHeader`, run the tests, and report
  the distinct inputs it actually received" is one turn, needs no product surface,
  works in every language, and captures the transitive calls by construction.
  With B7's terminal the reviewer can do the same thing themselves. B1 makes the
  output checkable rather than a claim. That's the whole feature for the price of a
  prompt clause and a question.

One prompt clause is worth having regardless: *when you add or change a test, name
the concrete values it pins and the real-world values it doesn't* — an agent that
tested `parseHeader` only through `handleRequest`'s happy path can say so, which is
the admission no static analysis was going to produce.

**Cost:** the file-count freebie is an hour; the snapshot rendering ~a day; asking
the agent is free; DAP is a project-config decision before it is an estimate.

#### B5. Line coverage on the diff — the industry's answer, and the weaker question ⚑

"Which changed lines are covered by a test" (Codecov's patch coverage, GitLab's MR
coverage) is the standard confidence signal, and it cannot be derived host-side: it
needs the project's own coverage run to emit lcov/cobertura **inside the
container**, which means a new key in `.greenhouse/checks.yaml`
(`coverage: coverage/lcov.info`) or a new manifest — exactly the "new
project-config surface" [`asking-first.md`](./asking-first.md) says to bring back
rather than take: **⚑ decision**. Mapping lcov onto the diff's `newNo` lines
afterwards is straightforward; the gutter rendering has a precedent in the Codebase
tab's per-file statistics.

Recommendation: **don't build it.** It answers the weaker question (B4), and it
costs a project contract to do it. B1 (watch the run) plus asking the agent what
values it actually exercised (B4) give more confidence for no contract at all — and
if a contract is going to be spent on this area, DAP (B4) buys the better answer.

#### B6. From "this line is unclear" to "fixed" is a whole review round

**Rewritten in review.** The first draft proposed line **provenance**: `git blame`
the changed line → the task commit → via `commitChangelog` the submission round →
its `turn_id` → the agent's reply and that turn's activity trace. Rejected, and the
reasoning is better than the proposal:

> *"Not interesting. Agents can update files using many methods based on many
> inputs. If a line is unclear, the path to asking the agent should be low
> friction, from which it should be possible for the agent to do a quick fix up."*

The premise it kills is that a line has a *narrative* worth reconstructing. It
mostly doesn't: the line is the residue of an edit that may have been a `sed`, a
rewrite of a whole file, or the third attempt at a function — so "which turn
touched this" is bookkeeping, not an explanation. The explanation is available by
*asking*, which is a capability we already have and should sharpen instead.

So the gap is friction, and it is measurable in round-trips. Today, from "this line
is unclear" the reviewer has two paths:

- **Deep dive** (select → *Ask agent about this*) — one turn, answer arrives in the
  sheet, task never moves. But it is *answer-only* by construction:
  `buildSideQuestionPrompt` says do not edit, build, commit or start work, and
  `answer_side_question` is the only terminal tool the turn may call
  ([`mcp-contract.md`](./mcp-contract.md) §3 enforces it host-side too). So if the
  answer is "you're right, that's wrong", nothing has been fixed.
- **A review comment** — which fixes it, but costs: close the sheet, re-select the
  lines, write the comment, submit the review, wait a full `review_batch` turn.

The missing move is the *promotion* between them, and the cheap version needs no
new protocol at all: a second button on a deep dive — **"have it fixed"** — that
turns the chat into a review comment on the same `(file, line range)` (the anchor
is already stored on `side_question`), carries the conversation in as the comment
body, and submits it. One click instead of five steps, and it lands on the existing
`review_batch` path, so every guarantee about who resolves a thread and where the
work shows up stays exactly as it is.

The richer version — a side question that *becomes* work in place, without a review
round — is a different animal: the branch would move, checks re-run, threads
re-anchor and the "a side question never moves the request" invariant
([`review-view.md`](./review-view.md) §7) would need a considered exception.
**⚑ decision**, and not the place to start.

**Cost:** ~half a day for the promote button. Nothing else here needs building.

#### B7. The human cannot run anything themselves — **open a terminal in the container** *(decided)*

The container is right there — frozen, with the clone and the project's full
toolchain — and the only commands that can run in it are the agent's and the ones
`.greenhouse/checks.yaml` names. If a reviewer wants to run the test file they're
suspicious about, their options are: file a comment and wait a turn, or clone the
branch on the host. GitHub's answer is Codespaces. Review settled ours:

> *"This is an extremely fair point. I think it should be possible for the user to
> launch a terminal (even one of their choice) into the podman container workdir as
> bash."*

Which is better than the "run one command, see its output in a sheet" I proposed —
a real shell has no feature list to get wrong, and it needs no output plumbing at
all because the terminal owns the output.

Mechanics, all of which exist:

- **Launch:** spawn the human's terminal emulator with
  `podman exec -it <container> bash -lc 'cd /workspace/repo && exec bash'`. The
  emulator is theirs to pick, so it's one **global app setting** — a command
  template (`alacritty -e`, `kitty -e`, `x-terminal-emulator -e`, `wezterm start --`,
  or `open -a Terminal` on macOS) along the lines of the existing font/theme entries
  in `AppSettings` — not a project contract. Default to a sensible per-platform
  guess and let it be overridden.
- **Thaw:** the container is paused between turns, so launching must `podman
  unpause` first (`ensureContainer`/`runTaskChecks` already model thaw-then-refreeze,
  including the "a thaw that didn't yield a running container" rebuild path that
  an earlier request added). Re-freezing while a human shell is attached would
  suspend their prompt mid-keystroke, so the honest rule is: keep it thawed while a
  launched shell lives, re-freeze when it exits — one more reason a terminal is
  simpler than a command runner, since the shell's lifetime is observable.
- **Blast radius:** unchanged, and deliberately not guarded. It is the human's own
  machine, their repo, and a throwaway clone whose only route into the host repo is
  Adopt/Merge — the same guarantee that lets an agent work in there at all
  ([`container-sandbox.md`](./container-sandbox.md) §6). The shell does inherit the
  container's forced git identity, so a commit made from it is indistinguishable
  from the agent's; I asked whether to scrub that and review settled it:

  > *"Let's not do anything fancy for now — the user is a professional and should
  > well know that they can affect the agent's environment. If it becomes a problem
  > we can sandbox the user."*

  So: no identity scrubbing, no read-only mode, no warning modal. Worth remembering
  that this cuts the other way too — a reviewer who `bun install`s or leaves a
  stray file in there changes the tree the *agent's* next turn sees, which is a
  feature (you can hand it a repro) as often as a hazard.
- **Reveal the clone** — nearly-free companion: `/workspace/repo` is a host bind
  mount and `showInFolder` already exists (used for attachments), so "open this
  tree in my editor" is one menu item.

**Cost:** ~a day including the setting and the freeze interaction.

### C. Steering the change

#### C1. No suggested changes *(agreed in review: "good idea, low cost")*

GitHub's fenced `suggestion` block (multi-line since 2020) and GitLab's
equivalent turn a comment into an applyable patch — and here the idea is *cheaper*
than on either, because nobody needs an "apply" button: the agent applies it in the
next round. Today the human describes an edit in prose and hopes it lands.

Design that needs no protocol change: a fenced block with a `suggestion` info
string inside an ordinary comment body.

- **Renderer:** `markdown.tsx` renders the block as a proposed replacement (a
  small two-side diff against the commented lines), and the composer gets a button
  that pre-fills it with the selected lines. `word-diff.ts` is already there for
  the intra-line rendering.
- **Agent side:** one clause in `prompts.ts`'s `review_batch` prompt — *a
  `suggestion` block is the exact replacement text for the commented line range;
  apply it verbatim unless it's wrong, and say so if it is.* The comment body
  already reaches the agent in `submitReview`'s `comments` text, so no field is
  added; the block travels as part of the body.

**Cost:** a day. This is a prompt + rendering convention, **not** a new protocol
field — the distinction that keeps it out of ⚑ territory. (A structured
`suggestion` payload *would* be a contract; don't start there.)

#### C2. Self-review: commits already annotate the diff — the remainder is two sentences, plus a file/commit-level comment worth testing ⚑

The first draft called this the most valuable missing agent-side capability and
proposed a structured `annotate_diff` tool. One question settled it:

> *"How can the agent not already 'annotate' diffs by splitting commits
> appropriately into logical changes to achieve the larger goal? What's missing
> from that?"*

Mostly nothing, and conceding that shrinks this item a lot. A well-split branch
*is* an annotation, and a better one than a bespoke overlay would be: it is
**durable** (it survives Adopt and is still readable in `git log` a year later,
which no review-database note is), it is **already rendered** (Commits tab → each
commit's own diff, `n`/`p` to walk them), and it is the artifact the repo keeps
anyway. A tool that duplicated it in our SQLite would be a second, worse copy —
exactly the kind of complexity B3's rule is about.

What a commit genuinely cannot carry, precisely:

1. **Confidence.** A commit message states what the change *is*, in imperative
   mood, as settled fact — and after Adopt it is permanent project history. "I'm
   not sure this belongs at this layer" and "I couldn't verify the macOS path" must
   *not* go there; they're addressed to this reviewer, in this round, and they
   expire. Nothing currently asks the agent for them, and they are the highest-value
   sentences an AI author can write.
2. **A pointer at code it did not change.** "This works because of a behaviour in
   `podman.ts` I didn't touch — check I read it right" has no commit to live in, by
   definition.

Both fit in the **reply the agent already sends**, so the whole remainder is a
prompt clause: *say what you're unsure about, and name anything outside the diff the
change depends on.* Free, no contract, and it's worth doing on its own merits.

**Reading order ≠ commit order** is real but it is *our* problem, not the agent's:
commits are ordered by construction dependency, while the fastest path to
understanding is often "the 8-line core first, then the 30-file mechanical rename".
The fix is on the review side — make the commit-by-commit walk a first-class reading
mode rather than a tab you land in after picking a sha (which is precisely what
GitHub shipped in Dec 2025) and let A1's base selector sit beside it. No agent
capability needed.

##### The version worth trying, and the anchor question it turns on

Having conceded all that, review put the capability back on the table in a narrower
and better shape:

> *"I think we could test giving agents the capability to add a comment just like
> the user can. I think we may need file-level comments then though. Or maybe even
> commit-level comments."*

That's the right instinct about granularity, and it lands on something the design
docs *already* have open: [`review-view.md`](./review-view.md) §8's "multi-line /
whole-file comments — a file-level comment can use `start=end=0` sentinel or a
nullable range. **Confirm convention.**" It has been waiting for a reason to be
decided; this is the reason, and it's needed for humans as much as for agents ("this
whole file is scaffolding, skim it").

What the schema forces (`orchestrator/src/db.ts`): `thread` has
`anchor_commit TEXT NOT NULL`, `anchor_file TEXT NOT NULL`, `anchor_side TEXT NOT
NULL`, `anchor_line INTEGER NOT NULL`. So the three granularities are:

| Scope | Anchor | Cost |
|---|---|---|
| line / range (today) | commit + file + side + line(+start) | — |
| **file** | commit + file + side, no line | one sentinel (`anchor_line = 0`) |
| **commit** | commit only | two sentinels (`anchor_file = ''` too) |

Relaxing those `NOT NULL`s properly means a table rebuild, and every migration in
`db.ts` so far is `ALTER TABLE ADD COLUMN` plus data backfills — no rebuild has ever
happened there. So the sentinel is the cheaper convention, and the honest cost is
that every reader must check for it: `threadsByLine`, the diff's per-line render,
`reanchorThreads`/`migrateLine` (a file anchor follows renames but must not migrate
a line; a commit anchor migrates nothing), `submitReview`'s location string, and
`thread-code.tsx`'s snippet cut. Roughly five call sites, all of which already
special-case `anchor_side === 'LEFT'`, so the shape is familiar.

The agent-authored half is smaller than I feared, because two potential collisions
resolve themselves if an agent thread is created **`submitted = 1`**:

- `submitReview` selects `WHERE submitted = 0`, so the agent's own notes never come
  back at it as review comments to act on;
- `pendingCount` (and the tab badge) counts `submitted === 0`, so agent notes don't
  read as the human's unsent drafts;
- `deleteThread` already refuses a thread carrying an agent comment, which is the
  behaviour you'd want anyway.

And "only the human resolves" ([`review-view.md`](./review-view.md) §3) needs no
exception — it becomes the *dismissal* gesture for an agent note, which is a
pleasing fit: the agent flags, the human ticks it off.

What still needs deciding, i.e. the **⚑** part: the sentinel convention above; a new
non-terminal MCP tool (`add_comment`, or `annotate`) versus extending
`submit_for_review` with a list of notes; where a **commit-level** comment renders
(the Commits tab has no comment surface at all today, so this is new UI, not a new
anchor rendering); and whether agent notes are visually a *different species* from
review threads or the same card with an author tag — the latter is cheaper but risks
the reviewer answering a note as though the agent were asking for a change.

**Cost:** hard to call before those decisions; the file/commit anchor convention is
~1–2 days including the five readers, the agent tool ~a day on top, the Commits-tab
comment surface another 1–2.

> **Decided and built** — against this section's own recommendation, and rightly:
> the anchor is **NULLable**, not sentinelled (`anchor_line` NULL is file-level,
> `anchor_file` NULL too is commit-level), which cost `db.ts` the table rebuild
> argued away above. A sentinel would have every reader that forgets the check
> render silently on a line that doesn't exist; a NULL makes the same omission a
> visible blank. Agent notes are the same card as a human's with an author tag,
> created `submitted = 1` exactly as reasoned here, and the capability is one
> non-terminal tool (`add_comment`) rather than a list on `submit_for_review`.
> See [`review-view.md`](./review-view.md) §2 and
> [`mcp-contract.md`](./mcp-contract.md) §4.8.

#### C3. The agent has no cheap way to ask one question mid-review ⚑

An asymmetry worth naming. The human got a low-ceremony channel into the agent
(side questions: no batching, no lifecycle change, its own sheet). The agent has
nothing symmetric. Mid-review its options are:

- **reply to the thread** — the reply lands, `submitted` flips back to 0, and
  nothing happens until the human composes and submits **another whole review
  round** (`replyToThread` deliberately doesn't enqueue a turn); or
- **`ask_human`** — which sets `lifecycle='CLARIFYING'`, parks the request out of
  `AWAITING_REVIEW`, and moves the human out of the review view into the clarify
  chat for what may be a one-word answer.

Review asked the sharpening question:

> *"Are you suggesting that the agent could ask questions async and continue doing
> other work in the meantime?"*

Not originally — but that reading is the more interesting one, and the two are worth
keeping apart because they cost very different things:

- **(a) Blocking, but cheap to answer.** The question still ends the turn (as
  `ask_human` does today), but it lands *in the review* — anchored to the thread or
  line it's about — and the human answers it inline without the request leaving
  `AWAITING_REVIEW` or the review view. This is what I meant. It is mostly UI plus a
  place to put the question; the cost is that the agent still stops.
- **(b) Non-blocking, and it composes better than it sounds.** A **non-terminal**
  `note_question` the agent calls mid-turn: it records the question, keeps working
  on its own stated assumption, and submits with the open questions attached to the
  submission. The human answers them in the next review batch — which is the
  channel that already exists, so this needs **no new lifecycle state and no async
  agent**: "async" here means the *question* is async, not that the agent runs while
  waiting. The agent proceeding on an explicit assumption is already what the
  guardrails ask for; this just makes the assumption visible next to the code
  instead of buried in a reply.

Two risks worth weighing before either is built. First, it makes asking cheap in a
system deliberately tuned to make the agent *decide* — [`asking-first.md`](./asking-first.md)
draws that line for good reasons, and (b) could easily degrade into a list of
questions attached to every submission. Second, an unanswered question at
Adopt/Merge time is a new species of dangling state, which is the same problem C4
describes for unresolved threads and would want the same treatment (surfaced next to
the merge button, never blocking).

**⚑ decision** either way — both are new tools. If only one: **(b)**, because it
keeps turns whole and rides the batch model we already have.

#### C4. Unresolved threads are invisible exactly when it matters

`pendingCount` counts threads the human hasn't *sent* yet. Nothing counts threads
that were sent, answered, and never resolved — and the Merge/Adopt menu says
nothing about them. GitHub makes this a merge-blocking setting; we shouldn't block
(§1's "not a gate"), but "**2 unresolved conversations**" next to the Merge button,
clickable to the first one, is a few lines against a real "I merged with two open
questions" failure. `review.threads` is already in hand.

**Cost:** an hour.

#### C5. The `defer` state that `review-view.md` §8 already flagged ⚑

Still open, still real: an agent that deliberately leaves a comment alone
(`agent_action = NULL`) is indistinguishable from one that never got to it. A
fourth verb (or `agent_action='defer'` with a reason) fixes it. It's a protocol
change → **⚑ decision**, and it's already written down as an open item — worth
resolving *with* C2, since both are about the agent expressing intent about a
thread.

### D. Found while spiking

#### D1. The agent is told the pre-migration line number *(defect)*

`submitReview` builds each thread's location for the agent from **`anchor_file` /
`anchor_start_line` / `anchor_line`** — the immutable anchor, captured against
`anchor_commit`. But the review view shows the human `display_line ?? anchor_line`,
the position `reanchorThreads` migrated to the current head. When head has advanced
between the comment being written and the review being submitted — which the UI
explicitly invites ("Comments you submit now are queued and picked up after it
finishes the current step") — the human is looking at line 140 while the agent is
told line 100.

Fix: send `display_line` when set (falling back to `anchor_line`), and for a thread
whose status is `outdated` say so and name `anchor_commit` instead of quoting a
number that no longer means anything. Roughly three lines in
`orchestrator.ts`. Suggested as its own request rather than folded into this
doc-only branch.

Worth noting the same call site is the natural home for a cheap improvement: the
review batch gives the agent `file:line` and the conversation, but **not the code
those lines hold**. `thread-code.tsx` already cuts that snippet for the UI; passing
it in the prompt would remove a class of "agent replied about the wrong lines."

---

## 5. What I'd build, in order

Ordered by (reviewer attention saved) ÷ (effort), with contract-free work first.
Revised after review: B6's provenance is gone, B5 is gone, C2 has shrunk to a
prompt clause, and the terminal (B7) and suggestion blocks (C1) moved up because
they were agreed.

**Phase 0 — hours each, no decisions needed**

1. **A3 (marker half)** — binary files stop rendering as empty. *~1h*
2. **C4** — unresolved-thread count by the Merge button (+ B4's test-file count as
   a freebie in the same strip). *~2h*
3. **C2 (prompt clause)** — the agent says what it's unsure about and what outside
   the diff the change leans on. *~minutes, and it needs nothing else*
4. **B2** — linkify `path:line` in check output → file sheet. *~half a day*
5. **A4** — diff keyboard navigation (+ `shortkey-list.ts`). *~half a day*
6. **A6** — a committed doc's own diagrams render in the doc sheet. *~half a day*
7. **B6** — "have it fixed" promotes a deep dive into a review comment. *~half a day*

**Phase 1 — the agreed ones, and the two that change how review feels**

8. **B7 — open a terminal in the container** (setting + thaw handling). *~1d*
9. **C1 — suggestion blocks** (renderer + composer button + one prompt clause). *~1d*
10. **B1 — full tool output on demand.** The reviewer can see the test run. *1–2d*
11. **A1 + A2 — the diff-base selector** (`since last submission` / `since I last
    looked` / stacked-on-`tip` default). *~1d for both*

**Phase 2 — attention routing, and values**

12. **B3 — the risk strip**, on `syft` + `gitleaks` in the base image, `scc`-style.
    *~2d*
13. **A5 — whitespace toggle + generated/lockfile collapse.** *~1d*
14. **B4 — the values half that needs nothing**: one prompt clause asking the
    agent which values its tests pin (and which real ones they don't), plus
    rendering a changed snapshot/approval file as "observed output: old → new".
    *~1d, mostly the snapshot rendering*
15. **A3 (viewer half)** — image pair with 2-up / swipe / onion-skin. *1–2d*
16. **Commit-by-commit as a first-class reading mode** (the C2 remainder that is
    ours, not the agent's). *~1d, and it pairs with 11*

**Phase 3 — needs a human decision first (⚑)**

- **C3** — the agent's mid-review question: **(b)** the non-blocking `note_question`
  if either, per C3's argument.
- **C5** — the `defer` verb ([`review-view.md`](./review-view.md) §8).
- **B1's retention policy** — how long the raw turn logs survive integration.
- **B4's real answer** — dynamic value capture over **DAP**, the LSP-shaped route:
  the project brings the debug adapter, we speak one protocol, and a function
  breakpoint on the changed symbol catches the *indirect* inputs static analysis
  can't see. A second project-config surface next to `lsp.json`.
- ~~**C2's file-level and commit-level comments**, and the agent's capability to
  leave one~~ — **built**: NULLable anchors ([`review-view.md`](./review-view.md)
  §2) and `add_comment` ([`mcp-contract.md`](./mcp-contract.md) §4.8), which
  closed §8's long-open convention question.
- **B6's richer form** — a side question that becomes work in place, without a
  review round.

---

## 6. What I would not build

- **Approvals, +1/+2 scores, request-changes state.** They encode "has the right
  person signed off". There is one reviewer and their signature *is* Adopt/Merge.
  Adding a state before it would be ceremony with no second party to inform.
- **CODEOWNERS, reviewer assignment, Gerrit's attention set, review reminders.**
  All routing between humans. No routing to do.
- **Reactions and emoji.** Social signalling to an agent that can't be encouraged.
- **Draft/WIP review state.** `DRAFT` requests and the pending-comment batch
  already cover both meanings.
- **Letting the human edit code in the review.** The sandbox's forced identity and
  hooks exist precisely so nothing in the clone is authored by the human
  ([`container-sandbox.md`](./container-sandbox.md) §6). C1's suggestion block is
  the sanctioned way to say "make it exactly this", and the agent's commit keeps
  authorship honest.
- **A second agent reviewing the first agent's diff.** Tempting — it's what
  CodeRabbit/BugBot *are*, and the machinery (a container, an image, an LSP) is
  sitting right here. Three arguments against it as a *next* step: (1) the field
  data says humans treat agent review comments as advisory
  ([arXiv 2605.02273](https://arxiv.org/html/2605.02273v1)), so it competes for the
  attention we're trying to conserve rather than adding to it; (2) the author agent
  already knows everything a reviewer agent would have to re-derive — surfacing
  *its* uncertainty (C2) is strictly cheaper per token than paying a second model
  to guess at it; (3) it moves the product's centre of gravity from "one human
  reviews with good instruments" to "AI reviews AI, human reads the summary", which
  is a product decision, not an increment. If the human wants it, the honest first
  version is far narrower: run the *existing* checks plus a secret/dependency pass
  (B3) and stop there.
- **Any new `.greenhouse/` file for the above.** Every proposal in Phases 0–2 is
  deliberately derivable host-side from the diff, the clone and data we already
  store. The moment one needs a project to declare something, it belongs in ⚑.

Added after review — three things the first draft proposed and the review killed,
kept here so they don't get re-proposed:

- **Parsers of other people's formats.** No lockfile readers, no hand-rolled secret
  regexes, no ecosystem knowledge in our tree: it arrives as an existing binary
  (B3) or the feature doesn't happen. *"I want to manage complexity."*
- **Line-level provenance** (blame → commit → round → turn). The narrative isn't
  there to reconstruct — an agent edits by many methods — and asking is the better
  path (B6).
- **Line coverage on the diff** (B5). It answers the weaker question and costs a
  project contract to answer it; what the tests *pin* (B4) is the question worth
  building for.
- **A structured self-review tool *as a parallel annotation layer*.** Commit
  splitting already annotates a diff, durably and in the artifact the repo keeps, so
  nothing should duplicate it in our SQLite. What review *did* put back on the table
  is narrower and not this: letting the agent leave an ordinary comment, at
  file or commit granularity (C2).

---

## 7. Open questions for the human

Settled in the first review round — B7 (yes, a real terminal), C1 (yes),
B6 (provenance rejected, lower-friction asking instead), B3 (existing tools only),
B4 (values, not counts), C2 (commits already annotate) — so what's left is:

1. **Is "evidence" the right top priority?** B1 assumes the question you most want
   answered is *did it really run what it says it ran*. If your actual bottleneck
   is reading the diff, A1/A4/A5 should go first instead.
2. **Retention after integration.** Keeping raw turn logs past Adopt/Merge is
   storage for provenance. Keep for all requests, keep N days, or keep only when
   asked?
3. **Where does the "existing tool only" rule stop?** B3's parsers are clearly out.
   B4's test-path globs (`*.test.*`, `test/`, `spec/`) are the same species, three
   orders of magnitude smaller. Is a heuristic that fails visibly acceptable, or is
   the rule absolute?
4. **The agent's mid-review question (C3)** — (b), the non-blocking `note_question`,
   is the version I'd build. Do you want either, or is "decide, and say what you
   assumed" the intended behaviour full stop?
5. **Two binaries in the base image** (`syft` ~40 MB, `gitleaks` ~10 MB) for B3, on
   the `scc` precedent. Fine, or is the base image somewhere you'd rather not keep
   adding tools?
6. ~~**The anchor convention for file/commit-level comments** (C2)~~ — **answered:**
   the table rebuild, NULLable columns, and agent notes as the same card with an
   author tag (see the decision note under C2).

---

## 8. Method — how each claim here was checked

Every behavioural claim about Greenhouse was read out of the source at `1e43e3f`
(this branch's base) or reproduced; nothing was taken from the design docs where
they could disagree with the code ([`CLAUDE.md`](../CLAUDE.md)'s rule).

- **Diff options** — `git.ts` `structuredDiff`: literally
  `git diff --no-color -U3 <base>...<head>`; no `-w`, no rename/copy flags beyond
  git's own defaults. `parseDiff` handles `new file` / `deleted file` /
  `rename from|to` / `\ No newline`, and has **no branch** for
  `Binary files … differ` → the file lands with `hunks: []`. Confirmed what git
  emits for a new PNG in a scratch repo.
- **Stacked diff (A2)** — scratch repo, `master` ← `feature/stack` (1 commit) ←
  `task/child` (1 commit): `git diff --stat master...task/child` → 2 insertions,
  `git log master..task/child` → 2 commits, versus
  `git diff --stat feature/stack...task/child` → 1 insertion. `reviewRefs` uses the
  former shape and reads `task.base_branch` only — `task.tip` appears in task
  create/update, the clone fork point and the container env, nowhere in the review
  path.
- **Truncation (B1)** — `activity.ts`: `truncate(input.command, 160)`,
  `truncate(txt, 240)` for tool results, `truncate(ev.result, 240)`,
  `distillLog(..., limit = 400)`; `ACTIVITY_TAIL_BYTES = 4 MB` in
  `orchestrator.ts`. `readActivityItems` prefers `activity.jsonl` and falls back to
  the newest `turn-*.stream.jsonl` — which is where the untruncated record lives.
- **Previous head (A1)** — `applySignal`'s `submit_for_review` captures
  `prevHead`, calls `commitChangelog(repo, baseSha, prevHead, head)` and stores
  `{action, from, fromShort, to, toShort, commits}` as the `commits` message
  payload.
- **Anchor vs. display line (D1)** — `submitReview` formats
  `${th.anchor_file}:${th.anchor_start_line}-${th.anchor_line}`; `reanchorThreads`
  writes `display_line`; `ReviewView`'s `threadsByLine` reads
  `t.display_line ?? t.anchor_line` for RIGHT-side anchors.
- **Agent cannot open a thread (C2)** — the tool table in
  [`mcp-contract.md`](./mcp-contract.md) §2 plus `applySignal`'s cases:
  `reply_to_comment`/`dispute_comment` go through `recordAgentReply(taskId,
  payload.comment_id, …)`; `addComment` inserts `author='human'`.
- **`replyToThread` enqueues nothing (C3)** — it inserts the comment, sets
  `submitted=0`, emits `thread:updated`, and returns; only `submitReview` calls
  `enqueueTurn('review_batch', …)`. `ask_human` sets `lifecycle='CLARIFYING'`.
- **Industry claims** — GitHub's *Changes since your last review* (in the *Changes
  from all commits* dropdown), commit-by-commit review and improved filtering
  (Files-changed changelog entries, Dec 2025 / Jan 2026), multi-line suggested
  changes, comment-on-any-line, and image diffs in **2-up / swipe / onion-skin**;
  Gerrit's **Diff Against** patch-set selector; GitLab's MR **versions** compare
  and *Request changes*; CodeRabbit's summaries + architecture diagrams and
  Autofix (Apr 2026); Cursor BugBot's Autofix (Feb 2026); Copilot code review's
  beyond-the-diff context gathering. Sources: [GitHub Docs — reviewing proposed
  changes](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/reviewing-proposed-changes-in-a-pull-request),
  [GitHub Changelog — improved Files changed page on by
  default](https://github.blog/changelog/2026-01-22-improved-pull-request-files-changed-page-on-by-default/),
  [GitHub Changelog — review commit-by-commit, improved
  filtering](https://github.blog/changelog/2025-12-11-review-commit-by-commit-improved-filtering-and-more-in-the-pull-request-files-changed-public-preview/),
  [GitHub Changelog — multi-line code
  suggestions](https://github.blog/changelog/2020-02-26-multi-line-code-suggestions-beta/),
  [Gerrit — patch sets](https://gerrit-review.googlesource.com/Documentation/concept-patch-sets.html),
  [GitLab — merge request
  reviews](https://fs.physik.kit.edu/gitlab/help/user/project/merge_requests/reviews/_index.md),
  [CodeRabbit vs Copilot code review
  (2026)](https://www.morphllm.com/comparisons/coderabbit-vs-copilot).
- **Field data** — [*These Aren't the Reviews You're Looking For: How Humans
  Review AI-Generated Pull Requests*](https://arxiv.org/html/2605.02273v1)
  (932k+ PRs; 61.4% with no recorded review activity; 25.9% vs. 1.6%
  agent-steering; 96.5% classifier accuracy over 800 sampled comments) and
  [*Trust but Verify? Uncovering the Security Debt of Autonomous Coding
  Agents*](https://arxiv.org/html/2607.12428v1) (4,022 agent PRs / 16,112 file
  changes; ~39% with ≥1 security smell; 82.3% supply-chain; 99.6% of critical
  findings hard-coded credentials; 81.1% of confirmed secrets escaping review).
  Both are external studies of *GitHub* agent PRs, not of Greenhouse — cited for
  where reviewer attention demonstrably fails, not as measurements of this tool.
