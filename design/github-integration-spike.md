# Spike: GitHub integration

Can Greenhouse push a request's work to GitHub as a PR, mirror everything that
happens on that PR back into the app read-only, and let the agent act on it —
all without the agent ever touching GitHub? This spike says **yes**, sketches
the smallest viable wiring, and pins down what's genuinely hard: keeping a
request alive after it's published (today's Adopt *destroys* it), and separating
*what the work merges into* (a **base**) from *where existing work lives* (a
**tip**). Anchoring PR comments to moving code — which looked hard in the first
draft — largely dissolves once the agent commits **as the user** (a review
decision, §1).

> Decision-support, not a committed design. Companion to [`orchestrator.md`](./orchestrator.md)
> (lifecycle + host-side git), [`review-view.md`](./review-view.md) (comment/anchor model),
> [`container-sandbox.md`](./container-sandbox.md) (the `origin` remote + egress boundary + identity
> guarantees), and [`mcp-contract.md`](./mcp-contract.md) (the agent's turn/prompt model). Where I
> cite code it's the source of truth ([`CLAUDE.md`](../CLAUDE.md)); GitHub REST/GraphQL field
> names are from memory and flagged **verify-at-build** where they matter. The
> **Decisions (from review)** section at the end records what the human settled;
> the body already reflects those.
>
> **Not to be confused with the GitHub PRs page, which has superseded one decision
> here.** That page reviews *someone else's* GitHub PR inside our review surface,
> read-only, and shares almost nothing with this doc except that it also talks to
> GitHub. Building it **reopened and reversed decision #3 below** ("use octokit,
> not `gh`"): for a read-only browse `gh` stores no secret of ours, handles GHE
> hosts and SSO for us, and the human already has it, so `gh` is the client. Two
> GitHub clients is the outcome nobody wants, so the
> publish work described here should start from `gh` too (`gh pr create`,
> `gh pr comment` and `gh pr review` cover its write side) unless it can show
> something it genuinely cannot do. Read #3 below as the argument *for* octokit,
> preserved, rather than as the current plan.

---

## The idea (as posed)

The workflow the human wants, in their words, phased:

1. Work with the agent in Greenhouse until happy — normal request flow, no change.
2. **Create a GitHub PR from the work.** Not a merge: the work is *adopted as a
   branch and pushed to GitHub*, then a PR is opened. **The request stays open.**
   It just gains an associated PR "from which we can gather additional context."
3. **The merge becomes linked to the PR** — merging the PR *on GitHub* closes the
   request in Greenhouse. It's fine (v1) for that close to be a manual action.
4. **PR comments are visible to the agent but the agent cannot interact** — no
   commenting, no pushing. All GitHub-side action stays with the human. Comments
   show up in Greenhouse, on the conversation timeline, *marked as coming from
   GitHub*. Eventually the human shouldn't need to visit GitHub at all, but we
   phase toward that: **first a read-only mirror** of everything posted on the PR
   (conversation comments and inline code comments).
5. Consequences to design for now, even if built later:
   - **Capability gap.** GitHub's PR-comment feature set is richer than
     Greenhouse's; a "proper" integration has to reach parity.
   - **Attachments.** A GitHub comment's attachments must be pulled local.
   - **Edits.** Do we make a new Greenhouse comment per edit (marking the prior
     one stale), or edit in place?
   - **Trigger.** Manual for now — new GitHub comments do *not* auto-run the
     agent; the human triggers it, e.g. by posting "Please handle the GitHub
     comments."
   - **Checks.** GitHub check results, later — but think through the fallout now.
   - **Moving commits.** Flow is agent → host → GitHub; comments land on GitHub
     code; those commits keep changing. What breaks?

Everything below is organized around answering those.

---

## 1. The load-bearing insight: the host is already the GitHub boundary

The single fact that makes this whole direction safe and cheap: **the process
that would talk to GitHub already exists, already has the network and the user's
credentials, and is already outside the sandbox** — it's the orchestrator. The
agent, by construction, has neither.

Concretely, this is already wired as deliberate hook points:

- **The clone already has a read-only `origin` remote pointing at the real
  upstream.** `orchestrator/sandbox/entrypoint.sh` clones the host `.git`
  (renaming that remote to `host`), then — *if the host repo has its own
  `origin`* — adds a second remote literally named `origin` at the host's real
  upstream URL (e.g. GitHub), seeded once from the read-only mount's
  `refs/remotes/origin/*`. It has **no credentials and no network path**. The
  entrypoint comment says out loud that this is staged for "future integration
  [that] may want to fetch/push" — i.e. this spike.
- **The host side already does the one authenticated network git call in the
  codebase.** `Orchestrator#refreshUpstream` (`orchestrator.js:1699`) runs
  `git fetch origin` *in the host repo* — "best effort; real network + user's
  creds" — then mirrors the result into the clone. That is exactly the shape of
  every GitHub read/write we need: **host-side, user-credentialed, never entering
  the container.**
- **The agent cannot reach GitHub even if it tried.** Three independent reasons,
  in order of how load-bearing they are today:
  1. **No push credentials.** The in-container `origin` remote has no token/SSH; a
     `git push origin` has nothing to authenticate with.
  2. **No verb.** The MCP contract ([`mcp-contract.md`](./mcp-contract.md) §4) exposes six tools; none
     of them is "post to GitHub." The agent's only channel to the outside is the
     signal file, which the orchestrator reads.
  3. **Egress allowlist (design intent).** [`container-sandbox.md`](./container-sandbox.md) §8 (G6) calls
     for a default-deny egress firewall so the container can reach only the
     Anthropic API. **Caveat:** §3's security note is honest that this is *not
     implemented yet* (no `--network` flag in `orchestrator/src/`). So today the
     guarantee rests on (1)+(2); the firewall is the belt-and-suspenders we still
     owe. Worth landing before we start pushing real branches to real remotes.

**Implication.** "The agent can *see* PR comments but can *not* comment or push"
is not a feature we build and police — it's the **default posture of the sandbox
inverted through the orchestrator**. All GitHub I/O lives in the orchestrator
(host-side), alongside `adoptTask`/`mergeTask`/`refreshUpstream`. Nothing new
crosses the container boundary in the outbound direction. The agent only ever
*reads* GitHub content, and only because the orchestrator has already copied that
content into SQLite and (for the trigger turn) into the clone as plain text.

This mirrors the repo's existing core principle — *the only write-back into the
host repo is a human-triggered Adopt/Merge* — and extends it one hop:
**the only write-out to GitHub is a human-triggered push.**

### One deliberate guarantee change (decided in review): the agent commits *as the user*

Today G4 ([`container-sandbox.md`](./container-sandbox.md) §2) force-stamps every commit as
`agent@greenhouse.local` and a `pre-commit` hook *rejects* any other identity, so
Adopt/Merge have to **re-author** the whole range to the host user on the way in
(`reauthorForHost`, `git.js:356`, which rewrites every SHA). The human decided to
reverse that: **inject the host repo's configured `user.name`/`user.email` into
the container** (env, like the other identity vars, plus a line in `prompts.js`
so the agent knows) so the agent **authors and commits as the user from the
start**.

What this buys, and what it costs:

- **We no longer have to rewrite history to fix authorship** — which dissolves
  most of the SHA-churn problem (§2) and makes comment anchoring largely trivial
  (§7b). Re-authoring stays only as a fallback/normalizer (legacy agent-identity
  tasks, or commits we still want to rewrite).
- **The safety that mattered is untouched.** Nothing lands in the real repo
  without a human-gated Adopt/Merge/Publish, and the work still lives in a
  throwaway clone until then — so "the agent can commit in your name" only ever
  *materializes* under explicit human control, exactly as the human put it.
- **G4 relaxes; the rest holds.** The identity-forcing hook must change to *allow*
  (or require) the host identity. G5 (never commit to `master`/`main`) and the
  no-push / no-verb / egress guarantees above are all unchanged. This is a real,
  intentional loosening of one guarantee, called out here so it isn't silent.

---

## 2. Direction of data flow (SHAs are stable now)

```
   clone  task/<id>  ─── git fetch (local) ───►  host repo  ─── git push origin ───►  GitHub
   (commits authored                              (same SHAs)   (host-side,            (PR #N,
    AS THE USER — no re-author,                                  user creds)            same SHAs)
    so SHAs are stable end to end)
        ▲                                                                                  │
        │                                                                                  │
        │   poll (host-side): PR state · conversation comments · inline review comments ·  │
        │   reviews & states · [later] checks · attachments · avatars  ◄───────────────────┘
        │        │  mirror into SQLite  +  download attachments/avatars into the store
        │        ▼
        │   Greenhouse: read-only render on timeline + review view (clearly GitHub-labeled)
        │        │  human posts "handle the GitHub comments" (a normal turn)
        │        ▼
        └── agent reads mirrored comments (prompt text + materialized files), commits in
            the clone  ──►  human re-Publishes (push)  ──►  PR head advances
```

Two things fall out and drive the rest of the doc:

- **Writes to GitHub are one-directional and human-gated**, exactly like Adopt.
  The agent's contribution to a PR update is *commits in the clone*; turning those
  into a PR update is a separate, human-triggered host push (§9).
- **SHAs are stable by default.** Because the agent commits as the user (§1), a
  clone commit's SHA equals the host commit's SHA equals the GitHub commit's SHA —
  no re-author, no rewrite, nothing to reconcile. The old hard case (a GitHub
  comment anchored to a `commit_id` absent from the clone) now arises *only* when
  history is genuinely rewritten — the agent amends/rebases/squashes (which the
  prompt actively encourages), or the fallback re-author runs. For that case the
  existing anchor machinery plus a content hash handles it (§7b); the point is
  it's now the exception, not every publish.

---

## 3. Lifecycle: "Publish to GitHub" must not consume the task

This is the biggest structural change, and it's a direct collision with how the
app works today.

**Today**, every write-back path is *terminal and destructive*.
`adoptTask`/`mergeTask`/`forceApplyTask` (`orchestrator.js:1733/1771/1836`) each
set a finished lifecycle (`ADOPTED`/`MERGED`) and call `deferDestroyTask`
(`orchestrator.js:3033`), which kills the `claude` session, removes the
container, releases the preview-port block, and **`rm -rf`s the whole clone**.
The DB rows survive as read-only history; the working task is gone.

**A PR-linked request can't be consumed** — the human explicitly wants it to
stay open so the agent can later act on PR comments, and acting on comments needs
a *live clone* (to read code in context and to make follow-up commits). So:

**Proposal: a new non-terminal lifecycle state, `PUBLISHED`** (bikeshed:
`ON_GITHUB`), entered by a new **Publish to GitHub** action that:

- materializes the branch and pushes it, then opens the PR (§4);
- records the PR refs on the task (§11);
- **does not** call `deferDestroyTask` — the container/clone/session stay alive
  (frozen like any `AWAITING_REVIEW` task, thawed for the trigger turn).

`PUBLISHED` behaves like `AWAITING_REVIEW` for the scheduler (idle, holds no
slot, freezes its container) but additionally carries a PR and a live GitHub
sync. From it:

```
AWAITING_REVIEW ──[Publish to GitHub]──► PUBLISHED ⇄ (poll: mirror PR comments/checks)
                                            │           (human triggers) → WORKING → PUBLISHED
                                            │           (base moved) → Rebase w/ agent → re-Publish
                                            │
                        PR merged on GitHub │ (poll detects) ──► [Close request] ──► MERGED
                        PR closed unmerged  │                 ──► [Close request] ──► ABANDONED
```

Notes and consequences:

- **`ABANDONED` finally gets a real trigger.** It's currently in the schema enum
  but has *no setter anywhere* (reserved/aspirational). "PR closed without
  merging → close the request as abandoned" is a natural first writer.
- **v1 close is manual** (matches the ask): the poll flips a `github_pr_state`
  field and surfaces a banner + a **Close request** button; clicking it runs the
  same teardown as Adopt (destroy container/clone, keep history) and lands
  `MERGED`/`ABANDONED`. Phase 4 makes the merge-detection auto-close.
- **Keep it alive; don't pre-solve resources (decided in review).** A `PUBLISHED`
  task holds a paused container, a clone on disk, a preview-port block, and an LSP
  index for the PR's lifetime. The decision: keep everything alive and revisit
  only if it actually becomes a problem — *then* spike a detach/re-clone. The
  concurrency semaphore is unaffected regardless (a frozen task holds no slot).
- **Publish requires a clean base**, then stays refreshable. Require
  `mergeability = CLEAN` and a rebase onto the current base first, so the PR opens
  as a clean diff against its base — the same precondition Merge-to-base enforces.
  The existing refreshes stay relevant *after* publish, too: the base can move
  under an open PR, so the human can trigger **Rebase with agent** (updates the
  clone) and then a **separate re-push to the PR** (updates GitHub) as two
  deliberate actions — see §9.

---

## 4. The Publish action — mechanics

Host-side, in the orchestrator, reusing what exists:

1. **Materialize the branch.** Reuse the `adopt()` path — `git fetch <clone>
   refs/heads/task/<id>` into the host repo and create a real local branch
   (`git.js:372–387`). Because the agent now commits as the user (§1), the
   **re-author step is skipped** in the common case; it remains only as the
   fallback normalizer. Factor Adopt's guts into a shared helper.
2. **Push it.** Push the branch to the real `origin` (user's creds — same trust as
   `refreshUpstream`'s `git fetch origin`). A re-publish is a plain fast-forward
   push when the agent only added commits, and `--force-with-lease` only when the
   agent genuinely rewrote history (§9).
3. **Open the PR — via octokit, human-authored title/body.** Create the PR with
   **octokit** (`octokit.rest.pulls.create`, §5) — *not* the `gh` CLI (decided in
   review). **The human sets the PR title and body**, and v1 *requires* it: no
   auto-fill from the request title or the agent's reply. (Pre-filling can come
   later; for now an explicit human-authored description keeps a machine-written
   blurb from going out on a real PR.)
4. **Record** `github_pr_number/url/state/head_branch/base_branch/node_id` and the
   push time on the task; set lifecycle `PUBLISHED`; append a timeline message
   (`payload.event = 'pr_opened'`) so the conversation shows **"You opened PR #N"**
   — with **#N linking to the PR on GitHub** — the same way it shows "You adopted
   this as branch X" today (`RequestDetail`'s `TimelineAction`).

### Base vs. tip — a concept we're missing (from review)

The PR's base is a GitHub branch, and we can take for granted it **exists on the
remote** — that's not an edge case to guard. The real gap the human named:
`base_branch` currently does *double duty*. It's both (a) the branch the work
ultimately merges into (the true **base** / PR target) and (b) the point the agent
forked from and builds on top of — and the human sometimes *abuses* `base_branch`
to point at in-progress work that isn't the merge target at all.

Those want to be **two fields**:

- **base** — the merge target, what the PR is opened against, guaranteed on the
  remote.
- **tip** — where existing work lives: the agent's fork point, which may equal
  base or may be some feature branch the work stacks onto.

Modeling `tip` explicitly (a `task.tip` / fork-point column distinct from
`base_branch`, §11) removes the abuse, lets the diff *and* the PR both be computed
correctly, and tells the agent exactly where its work sits relative to what it
will merge into. Worth pinning down early because it touches the task schema and
the diff base.

### Auth

Host-side only, never in the container, via **octokit's own auth** (decided in
review — no `gh` dependency). **Default: the OAuth device flow**
(`@octokit/auth-oauth-device`) — decided in review as the more solid option, and
it is: it's the flow built for input-constrained / no-redirect desktop apps (the
human authorizes in a browser, the app polls for the token), so there's **no
long-lived PAT the human hand-mints with the right scopes and has to remember to
rotate**; the grant is scoped and revocable from GitHub's settings, and if backed
by a GitHub App the tokens can be short-lived and refreshable. Its one cost is
that Greenhouse must register and ship an OAuth/GitHub **App client id**. A stored
fine-grained token (`@octokit/auth-token`) stays as a **fallback** for
headless/enterprise use or user preference. Either way the secret lives host-side
in `~/.greenhouse/github.json` (mode `600`, loaded like the Anthropic token in
`token.js` / the multi-account file in `accounts.js`) and never enters the
sandbox.

---

## 5. Reading GitHub back: the sync model

Greenhouse is a desktop app with no public ingress, so **webhooks are out** (they
need a reachable endpoint) — note that as the eventual upgrade if a hosted
component ever exists. For now: **poll, host-side, the same shape as
`refreshUpstream`.**

- **Triggers:** a background interval while any task is `PUBLISHED` (coarse — PR
  comments are not latency-critical), plus an on-demand **Refresh from GitHub**
  button in the review view (mirrors the existing manual `refreshUpstream`).
- **Cheap polling:** conditional requests (`ETag`/`If-None-Match`) and
  `updated_at` cursors per resource, persisted per task (a small `github_sync`
  row, or columns on `task`). Respect rate-limit / secondary-rate-limit headers.
- **Propagation, both directions (from review).** Three copies of the branch
  exist — GitHub (remote), the host repo, and the agent's clone — plus the moving
  base. The design must keep them reconcilable: when the **remote** changes (a
  maintainer pushes to the PR branch, or the base advances), the **host** fetches
  and updates, and the **agent's clone** updates from the host in turn
  (`git fetch host …` + rebase, the existing flow). None of this is
  automatic-and-silent: each hop is a surfaced, human-triggered action (Rebase
  with agent, re-Publish). **Phase 1 must support the whole chain**, not just the
  host→GitHub leg.
- **What we fetch** (endpoints **verify-at-build**; REST unless noted):
  | GitHub resource | Endpoint | Maps to |
  |---|---|---|
  | PR state/head/base | `GET /repos/{o}/{r}/pulls/{n}` | `task.github_pr_state`, drives close |
  | Conversation comments | `GET …/issues/{n}/comments` | timeline `message` (§6) |
  | Review summaries + state | `GET …/pulls/{n}/reviews` | timeline `message`, `review_state` badge |
  | Inline code comments | `GET …/pulls/{n}/comments` | `thread`/`comment` (§7) |
  | Thread resolution | **GraphQL** `pullRequest.reviewThreads.isResolved` | mirrored resolution (§7) |
  | Checks / statuses | `GET …/commits/{sha}/check-runs` + `/status` | `check_run` (§10) |
  | Attachment assets / avatars | the `https://…` URLs in bodies / `user.avatar_url` | the attachment store (§8b) |

  The REST/GraphQL split matters: **conversation resolution state is GraphQL-only**
  (REST review-comment objects don't carry `isResolved`). Decided in review: we
  **accept the GraphQL dependency** — octokit ships it (`octokit.graphql`, same
  client, same auth) — so resolution mirroring is in Phase 1 (§12).
- **Client: octokit (decided in review).** Use `@octokit/rest` + `octokit.graphql`
  rather than shelling out to `gh` or hand-rolling `fetch`. This makes octokit the
  orchestrator's **first runtime npm dependency** — a deliberate departure from
  its zero-dep stance, accepted because it makes the GitHub surface (pagination,
  auth, REST + GraphQL, rate-limit/retry plugins) far clearer than reimplementing
  it, and it supplies the auth strategies in §4.

---

## 6. Mirroring PR conversation comments → the timeline

PR-level (issue) comments and review *summaries* map to the linear conversation
`message` table (`db.js:121`). Today `message.author ∈ {human, agent}` and `kind`
is a closed set (`request|answer|review|rebase|questions|reply|submission|
commits|integration`). Two small extensions:

- **An author/source dimension.** Add either `message.author='github'` or a
  `message.source` column (`local` default | `github`). A `source` column is
  cleaner — it leaves `author` meaning "which side of the conversation" and lets
  a GitHub message still say whether it originated from the human or a bot. Carry
  attribution in `payload`: `{login, avatar_url, html_url, github_type:
  'issue_comment'|'review_summary', review_state?}`.
- **A render treatment — clearly GitHub-labeled.** `RequestDetail`'s timeline is a
  `kind`/`author`-keyed render switch (`TimelineAction`/`CommitsAction`/
  `MessageCard`, dispatched at ~`RequestDetail.tsx:1460`) with labels in
  `KIND_LABEL`, so a GitHub-sourced card is just another branch: the GitHub mark
  as the rail node, the commenter's login + avatar, a muted "on GitHub" label, a
  link out to `html_url`, and (for a review) an `APPROVED`/`CHANGES_REQUESTED`/
  `COMMENTED` chip. Concretely this touches the `Message` type + `KIND_LABEL` +
  the dispatch switch, and the ~5 sites that hard-code
  `author === 'human' ? 'You' : 'Agent'` (across `RequestDetail.tsx` and
  `ReviewView.tsx`) grow a third branch. **Every GitHub-sourced item — timeline
  card and inline thread alike — must be unmistakably badged as coming from
  GitHub** (a hard requirement from review); it should never be confusable with a
  local Greenhouse comment.
- **Avatars are mirrored too (from review).** The renderer's image policy is
  `img-src 'self' data: attachment:` (`markdown.tsx`), so a remote
  `https://…avatar` can't render directly. Mirror the commenter's avatar like any
  other asset — download it host-side into the attachment store (§8b) and
  reference it as `attachment://…`. A monogram is *not* the fallback: the human
  asked that the original GitHub author, avatar included, be mirrored.

These are **read-only**: they never enqueue a turn (§9) and the agent can't reply
to them on GitHub.

---

## 7. Mirroring inline code comments → threads

Inline PR review comments map to the `thread`/`comment` model (`db.js:98–119`),
which already has the right *shape*: an immutable anchor `(anchor_commit,
anchor_file, anchor_side, anchor_line[, anchor_start_line])`, a derived
`display_line`, and forward migration via `migrateLine` (`git.js:807`) run by
`reanchorThreads` on every head advance. That machinery is *exactly* what "keep a
code comment pinned as commits change" needs. Three gaps to close:

### 7a. Author identity

Everything today is binary `human|agent` with no per-user attribution — there's
no users table, and even `task.account_id` isn't propagated to comments. GitHub
gives multiple real reviewers. Add to `comment`: allow `author='github'`, plus
`github_author_login`, `github_author_avatar`, `github_comment_id` (stable GitHub
id — the sync key), `github_html_url`, `github_created_at`. To `thread`: `source`
(`local|github`), `github_root_comment_id` (thread = a root review comment + its
`in_reply_to_id` replies), `github_resolved` (mirrored, distinct from our
human-only `status='resolved'` — see 7c), `github_html_url`.

No new comment *renderer* is needed: the reusable `ThreadCard`
(`ReviewView.tsx:2142`) already renders threads in both Files-changed and the
timeline, keyed on `status`/`agent_action` with a tag-row of pills. A mirrored
GitHub thread reuses it wholesale; the only additions are the third author branch
(above) and a `source: github` pill in that tag row (part of the "clearly
labeled" requirement, §6/§7c).

### 7b. Anchoring — mostly trivial now, with a fallback

A GitHub inline comment carries `(commit_id, path, line/original_line, side,
start_line, start_side, diff_hunk)`. Because the agent commits as the user (§1),
**`commit_id` is normally a real object in the clone** — the pushed SHA and the
clone SHA are the same — so the thread anchors against it directly and
`reanchorThreads`/`migrateLine` float it onto the current head with zero new
algorithm. That's the whole happy path.

The hard case only remains when history is *genuinely* rewritten (the agent
amends/rebases/squashes, or the fallback re-author runs), so the commented SHA no
longer exists in the clone. Two backstops:

1. **Fetch the PR commits.** `git fetch origin pull/<n>/head` (and the specific
   `commit_id`) brings the GitHub objects local, so the anchor commit resolves to
   a real object and `migrateLine` maps it to the current head on shared blob
   content.
2. **Content hash.** [`review-view.md`](./review-view.md) §2 already specifies a `line_content_hash`
   the *code* doesn't store yet (`thread.anchor_hash` is design-only). Add it now
   — hash the anchored line(s) from `diff_hunk` — and anchor by content when the
   SHA path is ambiguous or the object can't be fetched. (If we keep a
   publish-time SHA correspondence for other reasons it helps here too, but with
   commits-as-user it's a convenience, not load-bearing — §11.)

Net: an inline GitHub comment becomes an ordinary `thread`, migrates forward like
any local one, and goes `outdated` (GitHub's own concept) when its line is later
rewritten — exactly the human's "commits keep changing" question, answered by the
existing re-anchor pipeline.

### 7c. Resolution semantics don't collide — and everything is labeled

Greenhouse's `thread.status='resolved'` is **human-only, in-app** (the agent can
never set it; `setThreadStatus` guards it). GitHub has its own resolve/unresolve.
Keep them **separate** (agreed in review): mirror GitHub's into
`thread.github_resolved` (display only), leave `status` as the local reviewer's
control. In the read-only phase the app shows "resolved on GitHub"; it does not
let the human resolve the *GitHub* thread from the app (that's write-back,
Phase 4). And per review, **every GitHub-sourced comment is clearly labeled as
coming from GitHub** — the `source: github` pill on the thread plus the GitHub
badge/author on each comment — so a reader never mistakes a mirrored comment for a
local one.

---

## 8. The consequences the human flagged

### 8a. Comment edits — edit in place, keep a trail, re-surface (agreed in review)

The human posed it as either/or (new stale comment per edit vs. edit in place),
and agreed to a **hybrid that leans on edit-in-place** — because the mirror's job
is to reflect GitHub's *current* truth, and a duplicate-per-edit timeline diverges
from what the human sees on GitHub and clutters fast.

- **Canonical row is edited in place** (keyed by `github_comment_id`): update
  `body`, re-run attachment extraction (§8b), re-derive the anchor's content
  hash. The review view always matches GitHub.
- **Keep an edit trail for audit:** stamp `edited_at` and push the prior body
  into `comment.payload.edits[]`. Render a subtle "edited" marker (like GitHub),
  optionally with a hover/diff of the previous text.
- **Re-surface to the agent** — this is why pure edit-in-place is unsafe on its
  own. Because triggering is manual (§9), the agent may already have acted on the
  *pre-edit* text. Track `seen_by_agent_at` (per thread/comment); if `edited_at >
  seen_by_agent_at`, the comment is "changed since the agent last saw it" and the
  next manual-trigger turn includes it as fresh input, with the timeline flagging
  the edit.

So: **display like GitHub (in place), stay auditable (trail), stay correct
(re-surface).** (Deletions on GitHub map the same way: soft-mark the row
`github_deleted`, keep it struck-through for audit, exclude from future trigger
prompts.)

### 8b. Attachments — download host-side into the existing store

A GitHub comment body embeds attachments as `https://` URLs
(`github.com/user-attachments/assets/…`, `user-images.githubusercontent.com/…`),
and author **avatars** are `https://` too. The review UI **intentionally never
fetches `http(s)` images** — the `img-src 'self' data: attachment:` CSP
(`markdown.tsx`) blocks them outright, and `attachments.js`'s `isPassthroughSrc`
(`attachments.js:44`) deliberately leaves such URLs untouched (local-only
guarantee, [`mcp-contract.md`](./mcp-contract.md) §7). So a raw mirror would show broken/blocked
images.

The fix reuses the *exact* mechanism the agent path already uses, swapping the
transport: at sync time, host-side, **download each referenced asset (and each
avatar) over the network** (authenticated via octokit's token — private-repo
assets 302 to signed URLs) into the same `~/.greenhouse/attachments/{uuid}.{ext}`
store and rewrite the `src` to `attachment://img/…` (or `attachment://file/…` for
non-image types). This is `storeContainerFile` (`attachments.js:62`) with a fetch
in place of `podman cp` — same store, same `attachment:` protocol handler and CSP
in `app/src/main/index.ts`, zero renderer change. That satisfies "Greenhouse has
to inspect attachments of a GitHub comment and make them locally available."

### 8c. The capability gap (reaching parity)

GitHub's PR-comment surface vs. Greenhouse today:

| Capability | GitHub | Greenhouse today | Read-only mirror needs | Full parity (Phase 4) needs |
|---|---|---|---|---|
| Inline comment on a line/range | ✓ (multi-line, both sides) | ✓ (`anchor_*`, ranges, LEFT/RIGHT) | render | — |
| Threaded replies | ✓ | ✓ (`comment` rows) | render | post reply → GitHub |
| Conversation (PR-level) comment | ✓ | ~ (timeline messages) | render as GitHub message | post → GitHub |
| Review summary + state (approve/request changes) | ✓ | agent `submit_for_review` reply ≈ | render + state chip | submit review → GitHub |
| Resolve / unresolve conversation | ✓ (GraphQL) | ✓ but human-only, local | mirror read-only (`github_resolved`) | resolve → GitHub |
| Multiple distinct reviewers | ✓ | ✗ (binary human/agent) | **new author identity (§7a)** | — |
| Reactions / 👍 | ✓ | ✗ | render (nice-to-have) | send |
| Suggested changes (```suggestion) | ✓ | ✗ | render as a suggestion block | apply / commit |
| @mentions, quoting, refs | ✓ (markdown) | ✓ (markdown renders) | mostly free | resolve mentions |
| Edit / delete | ✓ | ~ (local reply edit) | §8a | edit/delete on GitHub |

The **load-bearing new primitive for read-only parity is the author-identity
dimension** (§7a); most of the rest is rendering. Review states/approvals are
**purely informational** in the read-only phase (decided in review — enough that
the comments are visible in Greenhouse). Everything in the "full parity" column is
write-back and belongs to the final phase, when Greenhouse stops being read-only
against GitHub.

---

## 9. The agent trigger — manual, as a normal comment

Confirmed and easy given the existing turn model: **incoming GitHub comments never
enqueue a turn.** Sync only mutates SQLite (messages/threads/attachments) and
pushes UI events. The agent runs when, and only when, the human posts an ordinary
conversation message — e.g. "Please handle the GitHub comments." That's already a
turn trigger.

Wiring: extend the prompt builder (`prompts.js`) with GitHub awareness. Either a
new `reason` (`github_comments`) or fold into `review_batch`: gather the threads
with `edited_at > seen_by_agent_at` (or all un-actioned GitHub threads) plus new
conversation comments, format them into `extra.comments` (anchors + already
materialized attachment files, via the existing `mountEmbeddedAttachments` leg),
and **state plainly that these came from GitHub and the agent cannot reply there**
— it addresses them by changing code in the clone; the human re-Publishes. Then
stamp `seen_by_agent_at`. This reuses the entire `review_batch` path
(`orchestrator.js:1643` `submitReview` → turn → `recordAgentReply` verbs →
`submit_for_review`); the agent's `reply/dispute/resolve` land as *local* thread
actions (visible in Greenhouse), not GitHub posts.

Keeping it strictly manual matches the repo's standing "human in the loop between
signal and agent-start" principle (cf. [`observability.md`](./observability.md)'s "no auto-filed
Requests"). A per-project **auto-trigger** toggle is decided as a *later phase*,
not the v1 default.

After the agent's round, the PR on GitHub is still stale — its head hasn't moved.
**Updating the PR is a separate human action: re-Publish** — a host push of the
updated branch (plain when the agent only added commits; `--force-with-lease` only
when it rewrote history). This keeps the "only a human pushes to GitHub" invariant
and gives the human a checkpoint before the PR changes under its other reviewers.
The same separation applies when the **base moves** under an open PR: the human
triggers **Rebase with agent** (updates the clone) and then re-Publishes (updates
the PR) — two deliberate steps, not one automatic cascade (§5's propagation
chain).

---

## 10. Checks (later phase) — consequences to plan for now

Greenhouse already has a checks surface: `.greenhouse/checks.yaml` → `check_run`
rows → the review's Checks tab, run **in-container against the clone head**,
**advisory only** (never gates Adopt/Merge; [`orchestrator.md`](./orchestrator.md) §12). GitHub checks
are a *second source*, and planning for them now avoids a painful retrofit:

- **Two sources, one (usually) shared head.** GitHub checks run on GitHub's infra
  against the pushed head; local checks run in-container against the clone head.
  With commits-as-user those are normally the *same* SHA (they diverge only when
  history was rewritten). Still label each `check_run` with a `source`
  (`local|github`) and the `head_commit`/GitHub SHA it ran against; the existing
  "snapshot, replace wholesale per head" model (`runTaskChecks`) maps cleanly (a
  GitHub-checks poll replaces the `github`-source rows for the current PR head).
- **Stay advisory.** Keep GitHub checks non-gating in Greenhouse. GitHub's own
  branch protection already gates the *real* merge; mirroring is informational.
  (If Phase 4 adds an in-app "merge the PR" button, *then* revisit — but that's
  re-implementing GitHub's gate, so probably just defer to GitHub's merge API
  rejecting it.)
- **Async + polling.** Checks finish minutes after a push; same poll/ETag
  machinery as comments. A finished check should surface (badge/notification) but,
  per §9, **must not auto-trigger the agent**.
- **Green field:** no `github_*` on `check_run` today; additive columns only.

---

## 11. Data-model changes (consolidated, additive)

All nullable, all via the existing `ALTER TABLE ADD COLUMN` migration array
(`db.js:185`); note there are **no FK constraints** in this schema (joins are by
convention), so new rows must be cleaned up explicitly in `deleteTask`/teardown.

- **`task`**: `github_pr_number`, `github_pr_url`, `github_pr_node_id`,
  `github_pr_state` (`open|draft|merged|closed`), `github_head_branch`,
  `github_base_branch`, `github_last_synced`, plus **`tip`** (the fork-point /
  where existing work lives, distinct from `base_branch` — §4).
- **Optional `pr_commit`** (SHA correspondence, §7b): `task_id`, `clone_sha`,
  `host_sha`, `github_sha`, `published_at`. Only needed if we still re-author /
  rewrite; with commits-as-user it's a fallback, not required (a
  `task.github_commit_map` JSON column is enough).
- **`thread`**: `source` (`local|github`, default `local`),
  `github_root_comment_id`, `github_resolved` (0/1), `github_html_url`,
  `anchor_hash` (content hash — finally implement the design's field),
  `seen_by_agent_at`.
- **`comment`**: allow `author='github'`; add `github_comment_id`,
  `github_author_login`, `github_author_avatar`, `github_html_url`,
  `github_created_at`, `edited_at`, `github_deleted` (0/1), and reuse a
  `payload`/`edits` field for the edit trail (§8a).
- **`message`**: add `source` (`local|github`); carry GitHub attribution in the
  existing `payload`; add timeline `kind`s / `payload.event`s
  (`pr_opened`, `github_comment`, `github_review`).
- **`check_run`**: `source` (`local|github`), `github_url`, `github_sha`.
- **New `github_sync`** (or columns on `task`): per-resource ETag/cursor +
  `last_polled`.
- **Auth**: `~/.greenhouse/github.json` (mode 600), consumed by octokit's auth
  strategy (§4).

New IPC commands (alongside `adoptTask`/`refreshUpstream` in `bin/server.js`):
`publishToGitHub({taskId, base?, tip?, title, body})`, `syncGitHub({taskId})`,
`closeRequest({taskId, as: 'merged'|'abandoned'})`, and later the write-back verbs.

---

## 12. Phasing

- **Phase 0** — this spike.
- **Phase 1 — Publish + full read-only mirror.** Publish-to-GitHub (push via
  octokit, no re-author — commits-as-user, §1), `PUBLISHED` lifecycle (task stays
  open), the `tip`/`base` split (§4), and the **complete** read-only mirror: PR
  state, conversation comments, inline code comments, **reviews & their states,
  resolution display (GraphQL), and edit/delete handling (§8a)** — all clearly
  GitHub-labeled — plus attachment and avatar download-into-store, the
  remote↔host↔agent propagation chain (§5), manual-trigger handling, and manual
  **Close request** on detected merge. (Pulled the review/resolution/edit items
  *into* Phase 1 per review — the read-only view has to be whole, not half.) Land
  the **egress firewall** (G6) first, since we're now pushing to a real remote.
- **Phase 2 — rendering / capability polish.** The non-essential parts of the
  capability gap (§8c): reactions, `suggestion`-block rendering, and any remaining
  GitHub-comment affordances Greenhouse doesn't have yet.
- **Phase 3 — checks mirror.** GitHub check-runs/statuses as advisory
  `github`-source `check_run` rows.
- **Phase 4 — close the loop.** Auto-close on merge poll (retiring the manual
  Close), then write-back from Greenhouse (reply/approve/request-changes/resolve/
  merge from the app) and the auto-trigger toggle (§9) — so the human never needs
  to open GitHub, the stated end goal. Every write still routes through the host,
  never the container.

---

## 13. Risks / failure modes

- **History rewrites, not every publish.** With commits-as-user (§1) a normal
  re-publish is a plain fast-forward push — no SHA churn. Only a genuine history
  rewrite (agent amend/rebase/squash) forces the PR head and marks prior inline
  comments "outdated" on GitHub; content-hash anchoring (§7b) keeps our mirror
  pinned. This is the same behavior any human force-pushing a PR branch sees.
- **Out-of-band pushes / propagation.** A maintainer pushing to the PR branch
  outside Greenhouse changes the remote under us — part of the propagation chain
  (§5): the host must fetch it and the clone rebase onto it before the agent acts.
  Detect via the polled PR head not matching our last push (and a
  `--force-with-lease` rejection); fall back to `pull/<n>/head` + content-hash
  anchoring, and surface it.
- **Private-repo attachment auth.** Asset/avatar URLs redirect to signed storage;
  the download must send octokit's token and handle the redirect.
- **Long-lived `PUBLISHED` tasks** hold clone/container/port/LSP for the PR's
  lifetime (§3). Decided: keep them alive and revisit only if it bites.
- **Rate limits.** Polling N open PRs burns REST quota; ETag discipline + a sane
  interval + honoring `Retry-After`/secondary-limit headers are mandatory
  (octokit's throttling/retry plugins help).
- **GraphQL dependency** for resolution state (and edit history) — accepted;
  octokit provides it (§5).
- **`tip` vs `base` modeling.** Conflating the two (§4) is the live modeling risk,
  not remote existence — handle it with the explicit `tip` field rather than
  overloading `base_branch`.
- **Comment on locally-changed code.** A GitHub comment can land on a line the
  agent already changed in the *unpublished* clone; against the current clone head
  it's `TOUCHED`/`GONE` → `outdated`. That's the honest state; surface it rather
  than force a bad anchor.
- **Relaxing G4.** Letting the agent commit as the user (§1) removes an identity
  guardrail. It's safe because nothing lands without a human-gated
  Adopt/Merge/Publish and the work lives in a throwaway clone until then — but the
  identity hook and [`container-sandbox.md`](./container-sandbox.md) §6 must be updated in lockstep so the
  guarantee table stays accurate, not silently contradicted.

---

## 14. Recommendation

Green-light the direction — it fits the grain of the system unusually well.
The hard constraint the human cares about most (*agent sees, human controls*) is
**free**: it's the sandbox's existing posture, with the orchestrator as the only
credentialed, networked actor. Two of the three things that looked hard got easier
in review: committing **as the user** (§1) dissolves most of the SHA-anchoring
problem, and keeping the request alive is a new non-terminal **`PUBLISHED`** state
instead of the destructive Adopt. What's left to model carefully is the **`tip`
vs `base`** split (§4) and the read-only mirror's author-identity dimension (§7a);
the comment model, timeline, attachment store, and turn machinery all extend
additively.

Sequence it: **egress firewall → Publish (commits-as-user) + `PUBLISHED` + full
read-only mirror → rendering polish → checks → write-back.** Build on **octokit**,
keep every GitHub write host-side and human-triggered, and the integration
inherits the same one-directional-by-construction safety the Adopt/Merge paths
already have.

---

## Decisions (from review)

The human's review resolved every open question and set direction; the body above
already reflects these.

1. **Commit as the user, don't force re-author.** Expose the host repo's
   `user.name`/`user.email` to the container so the agent authors commits as the
   user from the start (relaxing G4); the human still gates whether they land via
   Adopt/Merge/Publish. Re-author is kept only as a fallback. (§1, §2)
2. **`tip` vs `base`.** `base` (merge target) can be taken for granted on the
   remote; introduce a separate **`tip`** for where existing work lives / the
   agent's fork point, instead of overloading `base_branch`. (§4, §11)
3. ~~**Use octokit, not `gh`.**~~ **Superseded 2026-08-05** by the GitHub PRs
   page: `gh` is the client. The argument for octokit (its REST + GraphQL + auth, as the
   orchestrator's first runtime dependency) is preserved in §4/§5 and is still the
   case to beat if a real App identity is ever wanted, but it is not the plan.
4. **Accept the GraphQL dependency** — it's part of octokit — and mirror
   resolution state in Phase 1. (§5, §12)
5. **PR title/body are human-set and required in v1** — no auto-fill from the
   request or the agent's reply; **PR #N links to GitHub**. (§4)
6. **Mirror the original GitHub author, avatar included** (proxied into the
   attachment store), and **clearly label every GitHub-sourced comment** as coming
   from GitHub. (§6, §7c, §8b)
7. **Edits: edit-in-place + audit trail + re-surface to the agent.** (§8a)
8. **Keep `PUBLISHED` tasks alive** and only spike resource reclamation if it
   becomes a problem. (§3)
9. **The full read-only mirror is Phase 1**, not split across phases — reviews,
   states, resolution, and edits included. (§12)
10. **Support the remote↔host↔agent propagation chain** (base moves, maintainer
    pushes): each hop is a surfaced, human-triggered update; Phase 1 supports the
    whole chain. (§5, §9)
11. **GitHub review states/approvals are purely informational** in the read-only
    phase — enough that the comments are visible in Greenhouse. (§7c, §8c)
12. **Trigger stays manual** now; an auto-trigger toggle is a later phase. (§9)
13. **Auth default: the OAuth device flow** (`@octokit/auth-oauth-device`) — more
    solid than a hand-minted PAT (browser-authorized, scoped, revocable, no
    long-lived secret to create by hand); a stored fine-grained token stays a
    headless/enterprise fallback. Costs registering/shipping a GitHub App/OAuth
    client id. (§4)
