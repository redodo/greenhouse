# Greenhouse — Design Overview

A desktop (Electron) tool where humans file feature requests, a sandboxed Claude
Code agent asks clarifying questions or produces a git branch, and the human
reviews the result in a GitHub-PR-style view before explicitly **adopting** the
branch into their repo. Multiple requests run in parallel, each fully isolated.
Agents never touch `master` and never commit as the human.

---

## Core principles

1. **The human's repo is read-only to agents.** Each task works in its own full
   clone inside a container; the host repo's `.git` is bind-mounted **read-only**.
   The *only* write back into the host repo is **Adopt** — explicit,
   human-triggered, and conflict-gated.
2. **All AI runs through one of the supported agent CLIs** (Claude Code or
   Codex, chosen per request by its account's vendor, see
   [`codex-support.md`](./codex-support.md)), in a per-task container, driven by
   a small MCP server that is the agent's only channel for changing state or
   talking to the human.
3. **Agents commit with their own identity**, enforced by env + git hooks; blast
   radius is nil because commits live in a throwaway clone until Adopt.
4. **Parallel by default, capped by a queue.** Fire-and-forget tasks; a fixed
   concurrency cap bounds running agents. A task waiting on a human holds no slot.

---

## The documents

| Doc | Scope |
|-----|-------|
| [`mcp-contract.md`](./mcp-contract.md) | The agent↔orchestrator protocol: the 6 MCP tools, the signal channel, the resume-based turn model, the lifecycle state machine. |
| [`review-view.md`](./review-view.md) | The PR-style review surface: comment/thread schema, immutable anchors, and the live line-migration algorithm that keeps comments pinned as commits land. |
| [`side-sheets.md`](./side-sheets.md) | The review's docked-right overlay surface: the kinds of sheet (peek, deep dive, string search, file), the two code gestures every code surface offers, and the one stack any sheet can push any other onto. |
| [`container-sandbox.md`](./container-sandbox.md) | Isolation: Podman rootless, the read-only `.git` mount, the RW bind-mounted clone, forced commit identity + hooks, credential injection, egress allowlist. |
| [`orchestrator.md`](./orchestrator.md) | The Electron main-process spine: task schema, turn scheduling under a semaphore, signal→transition mapping, rate-limit handling, host-side git (mergeability, rebase, Adopt). |
| [`configuration.md`](./configuration.md) | **Analysis/proposal**: Claude Code's full configuration surface (MCP, skills, subagents, hooks, output styles, permissions, …), what Greenhouse exposes today, and how to pass the rest through the global/project/request scopes without weakening the sandbox. |
| [`codex-support.md`](./codex-support.md) | **Analysis/proposal**: what Greenhouse actually asks of its agent (twelve points of contact, read off the code), the same twelve answered by OpenAI's Codex CLI and verified against its app-server protocol, and the one driver boundary that would let a request run under Codex or Claude Code, front by front, with the five decisions settled in its review. |
| [`observability.md`](./observability.md) | Proposed **Insights** project page: vendor-neutral usage-metric ingestion/storage and turning an anomaly into a pre-filled Request. |
| [`heap-diagnostics.md`](./heap-diagnostics.md) | What the orchestrator server leaves behind when it dies of "JavaScript heap out of memory": the stderr memory ramp, the always-on fatal-error report, the in-app crash banner — and the measured reason the heap snapshot is a setting rather than a default. |
| [`container-disk-usage.md`](./container-disk-usage.md) | Where one install's 686 GB of container data was measured to be, why each part accumulated (the nested dockerd's vfs storage, teardowns that never finished, images nothing references), what this repo now collects at boot, how to reclaim the rest by hand, and the options for what remains. |
| [`animations.md`](./animations.md) | The `app/` renderer's motion design system: the M3 "Emphasized" easing tokens, when to reach for a CSS keyframe vs. transition vs. JS FLIP, the "don't replay on mount/switch" contract, and the pitfalls each was earned from. |
| [`overlay-focus.md`](./overlay-focus.md) | How every click→expand surface (enlarged image, live demo, side sheets, modals, confirm dialogs) takes the keyboard: one shared `Backdrop` that holds the focus, so Escape and any other chord are answered by ordinary bubbling at the overlay's own root — with the measurements behind that, and the one editor that can't play along. |
| [`markdown-marked.md`](./markdown-marked.md) | Why the renderer's hand-rolled Markdown parser was replaced with **marked**: the bug reports that were all the same missing construct, what stayed behind as renderer overrides, where the XSS argument moved now that nothing is escaped up front, and the bundle/parse-time it cost. |
| [`font-selection.md`](./font-selection.md) | The two font settings: why each is a CSS font-family list typed by hand the way VS Code's `editor.fontFamily` is, how the picker beside it enumerates the machine's own fonts with `queryLocalFonts()`, and what each platform's native font panel would have cost instead. |
| [`greenhouse-api.md`](./greenhouse-api.md) | The local API another program on the machine drives an install's requests through — nothing in this repo consumes it: the fifteen verbs, the 0600 unix socket that is its own authorization, why creating is safe and deleting, spending a turn and writing into the human's repo are the sharp edges, and what is deliberately absent. |
| [`typescript-migration.md`](./typescript-migration.md) | Why `orchestrator/` is TypeScript that nothing compiles: what node 22.18's type stripping buys and what it costs (measured), the two tsconfig options that keep the sources runnable, why every class field is `declare`d, and a per-flag ledger of what turning `strict` on would still take. |
| [`asking-first.md`](./asking-first.md) | Where the line sits between a decision an agent takes and one it brings back: why a request phrased as a question wants an answer rather than a mechanism, why adding a project-config surface is architectural regardless of its diff size, and the `prompts.ts` rule both are now encoded in. |
| [`prompt-revisit.md`](./prompt-revisit.md) | The turn prompt restated from first principles: one objective and its invisible costs opening the standing block, an explicit authority boundary, facts carrying the rules they used to be, a standing verification ask, the attachment mechanics stated once across the MCP tool list, and the word counts before and after. |
| [`intermediate-messages.md`](./intermediate-messages.md) | How a message sent to an agent that is already working reaches it: written into the running turn for Claude Code to hand over at the next tool call, queued as a turn of its own when there is nothing to write into, or preceded by an interrupt. With the measurements of the CLI behaviour it rests on, and the three mechanisms that keep one turn one `result`. |
| [`memory-nudge.md`](./memory-nudge.md) | Why the per-project memory store stayed empty while request after request re-derived the same capture setup; the two container-hidden facts behind that; and the conditional turn-prompt paragraph that now states them. |

Read them in that order for the first pass; [`orchestrator.md`](./orchestrator.md) ties the others
together.

**Spikes / explorations** (decision-support, not committed designs):
[`prewarmed-sessions-spike.md`](./prewarmed-sessions-spike.md) (pre-warmed
forked Claude sessions vs. token usage),
[`lsp-review-spike.md`](./lsp-review-spike.md) (click-an-identifier "find
usages" in the review view, and where a language server could safely run) with
[`lsp-reliability.md`](./lsp-reliability.md) as its implemented follow-up (why
the peek was flaky — a self-killing server, a dead container cached forever,
references asked before the index existed — measured, and what changed), and
[`code-rendering-spike.md`](./code-rendering-spike.md) (harmonizing the code
rendering across the Codebase, Review Diff, LSP and Markdown surfaces, making LSP
cross-available, and where we sit against VS Code), and
[`lsp-features-spike.md`](./lsp-features-spike.md) (which further LSP requests —
occurrence highlight, diagnostics, semantic tokens, outline, and more — to add
next, and at what cost given the current engine), and
[`github-integration-spike.md`](./github-integration-spike.md) (pushing a
request's work to GitHub as a PR while keeping the request open, then mirroring
the PR's comments/attachments/checks back into the app read-only — and why the
"agent sees, human controls" boundary is already the sandbox's default; its
octokit decision has since been reversed in favour of `gh`), and
[`complexity-metrics-spike.md`](./complexity-metrics-spike.md) (complexity
statistics for the Codebase tool as a deep-dive rather than a gate — which
off-the-shelf multi-language engines could live in the base image, measured
against this repo and the TypeScript compiler; the contract a project would need
to bring its own analyzer without coupling us to it; and why duplication, not
cyclomatic complexity, is what points at AI slop), and
[`review-gaps-spike.md`](./review-gaps-spike.md) (what the review experience is
missing, measured against GitHub/GitLab/Gerrit and the AI reviewers — why being
the industry's mirror image, a *human reviewing AI code*, changes which of their
features are worth porting; the evidence the agent already records and the review
throws away; and which proposals are contract decisions rather than work), and
[`excalidraw-spike.md`](./excalidraw-spike.md) (an Excalidraw drawing the agent
and the human edit in turn — feasible mostly because a drawing is just a file
attachment, what the embedded editor costs in bundle size, and the one piece of
it that widens the attachment contract rather than using it), and
[`deep-dive-spike.md`](./deep-dive-spike.md) (making a deep dive findable once
its sheet closes, and taking it off the work agent's session: the measurement
that a dive's cost tracks how long the reviewer paused rather than what they
asked, the two start modes `--fork-session` gives for free, and the two contract
changes, a suggested title and a way for the work agent to discover the dives,
that are decisions rather than work), and
[`widget-demos-spike.md`](./widget-demos-spike.md) (a self-contained HTML bundle
framed *inside* a comment instead of a container-backed live preview — the
measured reason it needs its own URL scheme rather than `srcdoc`, what a
sandboxed widget can and cannot reach, the 828 × 300 px of real estate that has
to be conveyed to the agent, and how many of this instance's own live demos
would have been widgets; the tool it shipped has since been replaced by the
attachment below, though everything it measured about the *frame* still holds,
see its §9), and its sequel
[`widget-attachment-spike.md`](./widget-attachment-spike.md) (reopening that
spike's §8 question of a tool versus an extension of the attachment rules, and
answering it the other way: the seven seams a bundle passes through and the four
that moved, the one place a scheme the agent writes beats dispatch on the
extension, which of `serve_widget`'s eight validations were already shared, and
why a frame that cannot measure itself leaves the stored URL as the only thing
that can carry a height; **asked, then built**), and
[`live-demo-attachment-spike.md`](./live-demo-attachment-spike.md) (the same move
for the *other* kind of demo: a live demo as a `.demo.zip` attachment carrying
its own Containerfile, so one can still be launched after the container that
built it is gone. What a launch costs when it is a build rather than an exec, the
three store patterns a double extension quietly breaks, why the port stops being
the agent's to get wrong, and the one thing a rebuild cannot buy back, which is
the demo that wants the agent's own warm toolchain; **asked, then built** as a
tar rather than a zip, since podman takes a tarball on stdin as a build context
and so nothing has to be extracted at all — see its §12), and
[`live-revision-spike.md`](./live-revision-spike.md) (a whole revision built and
served from a `.greenhouse/live-revision/Containerfile`, launched from a request,
the Codebase tab or a GitHub PR: which seven mechanisms it already has, the measured cost of
a build per revision and what layer ordering does to it, the working Live
Revision of Greenhouse itself over noVNC with fabricated data and a login the
human does from inside it, and the measurement that a nested container runtime
wants one device node rather than `--privileged`; **contract settled in
review**, see its §10), and
[`project-counts-spike.md`](./project-counts-spike.md) (request counts on a
nav-rail project item — nine placements drawn as a widget rather than argued
about, why Done = 215 breaks most of them, and the finding that *which* buckets
are worth a permanent mark matters more than where the numbers sit; **settled in
review** as a corner badge, which now counts the requests an agent is running in
that project, see its last two sections), and
[`color-contrast-spike.md`](./color-contrast-spike.md) (WCAG contrast measured
across all 14 themes x 2 modes with a real Chromium reading the real stylesheet:
409 of 1652 graded pairs were below their floor, why the sidebar's selected row
was the weakest thing in the list on eight of the light themes, which failures
are deliberate, and the retune that followed; **landed**, see its §5), and
[`macos-podman.md`](./macos-podman.md) (the podman layer audited for macOS,
where the CLI is a remote client to a `podman machine` VM: the one hard
breakage, `podman unshare` in workspace teardown, since fixed with a
host-side delete on darwin, and why the layer's other verbs, builds, mounts,
ports and signal tail already hold; **fix landed**, the rest awaits a run on
real hardware), and
[`window-chrome.md`](./window-chrome.md) (whether the app could hide the OS
title bar and paint that strip itself, the way Discord does: what Electron
measures for us on Windows and Linux, spike numbers for zoom and fullscreen,
where the window controls' keep-out lands in our layout per platform, and why
macOS is the expensive half because it is both the platform needing a
hand-written inset and the one nobody here can look at; **landed** as one strip
across the top of every window, with everything mac-specific still unverified,
see its "What was built"), and
[`advisor-spike.md`](./advisor-spike.md) (Claude Code's advisor, a stronger
model the working model can consult: how the CLI enables it, measured on a real
login, what each call costs, and three ways a request could choose one;
**built** as a per-request choice in the new-request form, see its "What was
built"), and
[`context-dir-hotplug-spike.md`](./context-dir-hotplug-spike.md) (mounting a
context directory into a task container that is already running, so the agent
process and its prompt cache survive: neither podman nor Docker has a command
for it, but mount propagation and `open_tree`/`move_mount` injection both work
rootless with the podman we run, measured, with what each leaves the
orchestrator to maintain, and the finding that a `:ro` mount in a privileged
task container can be remounted writable by the agent; **built** as mount
propagation on Linux, see its last section), and
[`live-collaboration-spike.md`](./live-collaboration-spike.md) (a program the
human and the agent use together while the agent works: the agent runs it in
its own container over its own clone, drawing into a nested compositor that is
one window on the human's Wayland desktop; an edit visible 140 ms later, a
restart in under 1.5s with the window kept open, and screenshots and input for
the agent that the human's own compositor refuses; **built** as the request's
Live view, which replaced its Live Revision, with the program's windows relayed
to the desktop rather than nested, see its status table).

---

## Lifecycle at a glance

```
Create request (pick base branch)
        │
        ▼
   ┌─ WORKING ──ask_human──► CLARIFYING ──(human answers)──┐
   │      ▲                                                │
   │      └────────────────────────────────────────────────┘
   │  submit_for_review
   ▼
AWAITING_REVIEW  ⇄  human posts comments (Submit Review)
   │                agent: reply / dispute / resolve  →  submit_for_review
   │
   │  mergeability = CLEAN ────────────────► [Adopt] ──► ADOPTED
   │  mergeability = CONFLICTS ─[Rebase w/ agent]─► REBASING ─► (recompute)
   │
   └─ (any phase) ─rate limit─► BLOCKED ─backoff─► requeue

Adopt  = rebase+fast-forward onto base branch in host repo, then destroy
         container + workspace. The only path that writes to the host repo
         and the only path that consumes a task.
Abandon = stop container, keep everything (workspace, review, conversation);
          reversible with Unabandon, which restores the interrupted lifecycle.
```

Two orthogonal axes track a task (see [`orchestrator.md`](./orchestrator.md) §2):
- **lifecycle** — where it is in the flow (above).
- **run_state** — `idle` / `running` / `blocked`; a concurrency slot is held
  **iff** `running`.

---

## Data flow (one-directional by construction)

```
host repo .git ──(clone/fetch, READ-ONLY mount)──► task clone (container, RW)
                                                          │ agent commits (own identity)
                        review reads diff from clone ◄────┤
                                                          │
                               [Adopt] host rebase+ff ────┴──► branch advances in host repo
```

Nothing enters the host repo except the single explicit, named, conflict-gated
Adopt. Agents have network only to reach the Anthropic API (egress-allowlisted) —
there is no network path to the host repo (it's a local file mount) and no path
to push code anywhere else.

---

## Glossary

- **Project** — groups requests under one git repository (a name + repo path,
  [`orchestrator.md`](./orchestrator.md) §2a); the nav rail shows projects the way Discord shows
  servers, and a request inherits its project's repo instead of asking for one.
- **Adoption Request (AR)** — the review artifact for a task; analogous to a PR,
  but it advances a branch in your repo rather than merging to trunk.
- **Insights** — proposed third project page (alongside `Requests`/`Codebase`)
  surfacing usage metrics from the deployed app to seed new Requests; see
  [`observability.md`](./observability.md).
- **Adopt** — import a task's branch into the host repo (rebase + fast-forward),
  consuming the task.
- **Base branch** — the host branch a task builds on (default `master`, or any
  branch, enabling several focused tasks to stack onto one shippable branch).
- **Turn** — one `claude -r` invocation, the unit of scheduling; ends on a
  terminal MCP signal (`ask_human` / `submit_for_review`) or process exit.
- **Mergeability** — host-computed `CLEAN` / `CONFLICTS`; gates the Adopt button
  exactly like GitHub's merge button.
- **Freeze / thaw** — `podman stop` / `start`; frees a slot between turns while
  clone + session state persist on the bind mount.
- **Signal channel** — `<workspace>/repo/.agent/signals.jsonl`; append-only log
  the orchestrator tails; every MCP tool call writes one line. Also the audit log.

---

## Open questions (aggregated)

Tracked per-doc in each `## Open items` section; the ones most worth resolving
early:

- **Comment `defer` state** — distinguish "agent intentionally left a comment
  open" from "not processed yet" ([`review-view.md`](./review-view.md) §7).
- **Adopt when the base branch is checked out** in the host working tree — refuse
  and prompt, or working-tree-aware fast-forward ([`orchestrator.md`](./orchestrator.md) §11).
- **Per-project container image layering** — how each repo's toolchain reaches the
  base image ([`container-sandbox.md`](./container-sandbox.md) §10).
- **Exact Anthropic egress host set** — to keep default-deny tight
  ([`container-sandbox.md`](./container-sandbox.md) §8, §10).
- **Base-moved mergeability recompute** — how eagerly to re-evaluate open ARs when
  a sibling Adopt moves a shared base ([`orchestrator.md`](./orchestrator.md) §11).
