# Configuration — exposing Claude Code through Greenhouse

> **Status: analysis / proposal, Phase 1 shipped.** This document is an overview
> of Claude Code's configuration surface and an analysis of what Greenhouse
> could expose, at what scope, and with what guardrails — it exists to decide
> *what to build and in what order*. Where it proposes a delivery mechanism for
> a phase not yet built, that's a recommendation, not a description of current
> code (see §3 for what actually exists today). **Phase 1 (§7) — the per-project
> memories toggle + management UI — is implemented**: `project.memories_enabled`
> (`orchestrator/src/db.ts`), the mount/kill-switch in `ensureContainer`
> (`orchestrator/src/orchestrator.ts`), and the Memories section of
> `ProjectSettingsModal.tsx` / `ProjectMemoriesModal.tsx`.

## 0. The thesis: a fully-enabled wrapper

Greenhouse is **Claude Code plus three things it doesn't have on its own**:

- **Sandboxing** — one throwaway container per task, read-only host `.git`,
  forced commit identity, enforced hooks ([`container-sandbox.md`](./container-sandbox.md)).
- **Change management** — work enters the human's repo only through an explicit
  Adopt/Merge, never by the agent writing the working tree
  ([`orchestrator.md`](./orchestrator.md) §8).
- **Extensive review** — a PR-style threaded diff with immutable anchors, live
  line migration, LSP peeks, CI checks, live previews ([`review-view.md`](./review-view.md)).

Everything *else* an agent can do, it does because it *is* Claude Code. So the
natural product goal is: **anything Claude Code can be configured with, a
Greenhouse user should be able to configure too** — but routed through our three
scopes (global / project / request) and clamped by the sandbox trust boundary.

Today we pass through almost none of that surface: the agent runs with a fixed
flag set, one MCP server, a few baked-in skills, and exactly two user-tunable knobs
(`--model`, `--effort`). This doc maps the gap and proposes how to close it
without weakening the sandbox.

![Three configuration scopes flowing into one task's Claude Code](./configuration-scopes.svg)

## 1. The scopes

Greenhouse thinks in three scopes — global, project, request — but the **project
scope splits into two layers**: the *team's* config, committed in the repo and
shared by everyone who works it, versus a *developer's* personal per-project
overrides, which live only in their own Greenhouse install and are never
committed. That's four config sources, and they still line up 1:1 with Claude
Code's own layering (which has the identical team-vs-developer split:
`.claude/settings.json` shared vs `.claude/settings.local.json` local).

| Scope | "Who it belongs to" | Where it lives today | Trust / mutability |
|-------|--------------------|----------------------|--------------------|
| **Global** | this install, every project | `~/.greenhouse/settings.json`, `accounts.json` (`orchestrator/src/settings.ts`, `accounts.ts`) | set by the human running the app; developer-specific |
| **Project — team** | one repo, shared by everyone | committed `.greenhouse/` at the **base tip** (`Containerfile`, `checks.yaml`; `orchestrator/src/git.ts`, `checks.ts`) | changes only via review→Adopt/Merge — the agent can't self-modify mid-task |
| **Project — developer** | one repo, *this developer's* overrides | an uncommitted `.greenhouse/` overlay at `~/.greenhouse/projects/<id>/greenhouse/` (`orchestrator/src/project-config.ts`) — one file per committed counterpart (`Containerfile`, `lsp.json`, `checks.yaml`), whole-file override, never a merge | set by the human in the app (Project settings → Local configuration); **not committed**, private to their install, never mounted into a container |
| **Request** | one task | `task` row from the new-request form (`orchestrator/src/db.ts`, `NewRequestWindow.tsx`) | set by the human at file time |

The two project layers answer different questions: **team** is "how does anyone's
agent work this repo" (travels with the code, review-gated); **developer** is "how
do *I* want my agent to work this repo" (my keys, my preferred model, a scratch
skill) without imposing it on teammates or committing it.

These map cleanly onto Claude Code's *own* config scopes, which is what makes the
passthrough cheap:

- Global ≈ Claude Code **user** scope (`~/.claude/…`).
- Project — team ≈ Claude Code **project (shared)** scope (`.claude/settings.json`,
  `.mcp.json` checked into the repo).
- Project — developer ≈ Claude Code **project-local** scope
  (`.claude/settings.local.json`, gitignored) — except stored in Greenhouse
  rather than a gitignored file in the clone.
- Request has **no** Claude Code equivalent — it's Greenhouse's addition, and we
  realize it with **CLI flags + a generated settings file** layered on top.

**Precedence, low → high: global ‹ project-team ‹ project-developer ‹ request.**
More-specific-to-who's-running-it wins, so a developer's per-project override
beats the team default (matching Claude Code's `local > project`), and a
per-request choice beats everything.

Because the agent's `$HOME` is the per-task bind mount (`HOME=/workspace/.home`,
`entrypoint.sh`), the container's `~/.claude` is *already* a private, persistent,
per-task directory. That's the seam: writing global+request config into
`~/.claude` and letting the repo's own `.claude`/`.mcp.json` supply project
config means **Claude Code's own layering engine does the merge for us** — we
don't reimplement precedence.

## 2. Claude Code's configuration surface (inventory)

What a stock `claude` reads, and the native scopes it supports. (Precedence and
exact keys per Anthropic's Claude Code docs — the citation-grounded table is
reconciled in §2a below.)

| Mechanism | What it does | Native scopes | Delivered by |
|-----------|--------------|---------------|--------------|
| **`settings.json`** | model, env, permissions, hooks, statusline, output style, MCP toggles | user / project / project-local / managed | files + `--settings`, `--setting-sources` |
| **MCP servers** (`.mcp.json`) | extra tools/data the agent can call | user / project / local | `.mcp.json`, `--mcp-config`, `--strict-mcp-config` |
| **Skills** (`SKILL.md`) | on-demand task playbooks | user (`~/.claude/skills`) / project (`.claude/skills`) / plugin | files, auto-discovered |
| **Subagents** (`agents/*.md`) | named delegate agents w/ own tools/model | user / project / plugin | files, `--agents` |
| **Slash commands** (`commands/*.md`) | reusable prompt macros | user / project / plugin | files |
| **Hooks** | shell run on tool/session events | settings.json (any scope) | `hooks` key |
| **Output styles** | swap the base system prompt's persona | user / project | files + `outputStyle` setting |
| **Plugins / marketplaces** | bundle commands+agents+skills+hooks+MCP | user / project (enabled in settings) | marketplace + settings |
| **Memory** ([`CLAUDE.md`](../CLAUDE.md)) | always-on project/user context | enterprise / project / user / imports | files + `--add-dir` |
| **Permissions** | allow/deny/ask tool rules + mode | settings.json / CLI | `permissions` key, `--permission-mode`, `--allowedTools`/`--disallowedTools`, `--dangerously-skip-permissions` |
| **Model / effort** | which model, how hard it thinks | settings.json / CLI / env | `--model`, `--effort`, `model` key |
| **System prompt** | prepend/replace the base prompt (headless) | CLI only | `--append-system-prompt`, `--system-prompt` |
| **Env vars** | `ANTHROPIC_*`, tool toggles, etc. | settings.json `env` / real env | env |
| **Statusline** | custom status command | settings.json | `statusLine` key |

### 2a. Notes on scope precedence

*(This subsection is the one to hold against the official docs — filled from the
citation-grounded inventory; see the research appendix at the end of the file.)*

- `settings.json` layers **managed/enterprise > CLI > project-local
  (`.claude/settings.local.json`) > project (`.claude/settings.json`) > user
  (`~/.claude/settings.json`)**. Objects merge shallowly per top-level key.
- MCP servers combine across scopes; `.mcp.json` in a repo is the "project" set
  (Claude Code prompts to approve project servers unless
  `enableAllProjectMcpServers`/`enabledMcpjsonServers` say otherwise).
  `--mcp-config` adds more; `--strict-mcp-config` uses *only* what's passed.
- Skills / subagents / commands / output styles are **file-presence** features:
  drop the file at the user-scope path (`~/.claude/…`) or the project-scope path
  (`.claude/…`) and it's discovered. No precedence to reason about beyond
  name collisions (project wins over user).
- **MCP has its own scope model** distinct from settings' (`local` →
  `project` = `.mcp.json` → `user`), and **headless `-p` mode doesn't auto-load
  every scope** — `--setting-sources user,project,local` is the explicit lever
  that decides which settings/`.mcp.json`/skills sources load, and
  `--strict-mcp-config` restricts MCP to exactly what we pass. The wrapper should
  set these deterministically rather than rely on discovery defaults.

## 3. What Greenhouse configures today

Grounded in the code, not the docs.

**The `claude` invocation** (`orchestrator/src/orchestrator.ts`, `claudeArgs`):

```
podman exec -i -e HOME=/workspace/.home -w /workspace/repo <container> \
  claude -p \
    (--session-id | --resume) <uuid> \
    [--model <t.model>] [--effort <t.effort>] \
    --input-format stream-json --output-format stream-json --verbose \
    --dangerously-skip-permissions \
    --mcp-config /opt/greenhouse-agent/mcp.json
```

| Mechanism | Global | Project | Request | Status |
|-----------|:------:|:-------:|:-------:|--------|
| **model** | `settings.model` | — | `task.model` → `--model` | ✅ exposed (request wins → global, which is `opus`) |
| **effort** | `settings.effort` | — | `task.effort` → `--effort` | ✅ exposed (request wins → global, which is `medium`) |
| **account** (credential) | `accounts.json` | — | `task.account_id` | ✅ exposed |
| **MCP servers** | — | — | — | ⚙️ fixed: only `greenhouse-agent`, via `--mcp-config`; a repo's own `.mcp.json` is **not** passed |
| **Skills** | baked `greenhouse-config`, `generate-checks`, `excalidraw` → `~/.claude/skills` (`entrypoint.sh`) | a repo's own `.claude/skills` works (auto-discovery) | — | ◑ partial: the global set is hardcoded in the image; no UI |
| **Image extension** | — | `.greenhouse/Containerfile` (base tip, `RUN/COPY/ENV/ARG/LABEL` only) | — | ✅ exposed (project, base-gated) |
| **CI checks** | — | `.greenhouse/checks.yaml` | — | ✅ exposed (project) |
| **Context dirs** | — | `project.context_dirs` (default) | `task.context_dirs` → `/context/<name>:ro` | ✅ exposed |
| **System prompt** | `settings.additionalPrompt` (append-only, §5) | — | — | ◑ partial: the guardrail text is a **hardcoded per-turn user message** (`prompts.ts`), not `--append-system-prompt`; the repo's own [`CLAUDE.md`](../CLAUDE.md) is read naturally by the agent; the global setting appends house rules after the guardrails |
| **Permissions** | — | — | — | ⚙️ fixed: `--dangerously-skip-permissions` always (sandbox invariant) |
| **Subagents / commands / hooks / output styles / plugins / statusline / env** | — | — | — | ✖️ not passed at all |

So: **model/effort/account/context-dirs** are the request knobs;
**Containerfile/checks/(a repo's own `.claude`, `.greenhouse`)** are what a repo
carries; everything else is either hardcoded or dropped on the floor. The
`.greenhouse/` project-config directory + base-tip gating already exists and is
the obvious hook for most of what's missing.

## 4. The proposed model — precedence, delivery, trust

Four ideas do the heavy lifting:

**(a) Lean on Claude Code's own merge.** For anything shaped like Claude Code
config (settings.json keys, skills/agents/output-styles), the orchestrator's job
is only to *place the file at the right scope path*, then let `claude` merge:

- **Global** → write into the container's `~/.claude/…` (it's per-task and
  persistent already).
- **Project — team** → the repo's own committed `.claude/…` is the source —
  read **from the base tip** for capability-expanding pieces (see (b)/(d)) so they
  stay gated — merged into the shared project scope, or passed via `--settings`.
- **Project — developer** → materialize the developer's per-project record into
  the **local** project scope (`.claude/settings.local.json`, or a `--settings`
  overlay), which Claude Code already ranks above the shared project scope — so
  it overrides the team default for that developer without touching the repo.
- **Request** → CLI flags (`--model`, `--effort`, `--add-dir`,
  `--append-system-prompt`) and a generated per-task `--settings` overlay,
  which naturally outrank every file scope.

**(b) Base-tip gating is the project trust rule.** Project config must be read
from `base_branch` only — exactly like `.greenhouse/Containerfile` today
(`git.ts` `readProjectContainerfile`). This is the whole reason the agent can't
widen its own capabilities mid-task: adding an MCP server or disabling a hook is
a *change*, and changes only take effect once a human merges them into base. This
is the same G4/G5 trust boundary the sandbox already documents
([`container-sandbox.md`](./container-sandbox.md) §3).

**(c) Classify every knob.** Not everything is safe to expose. Three buckets
(mirrors the diagram):

- **Pass-through** — safe at any scope: model, effort, skills, subagents, output
  styles, curated `env` options, extra context dirs.
- **Gated** — allowed but project-scoped + base-tip only, because it changes the
  agent's blast radius or reproducibility: image extension, hooks, and MCP servers
  (which additionally need the proxying/secrets story, §5).
- **Fixed** — never user-overridable, because a sandbox guarantee depends on it:
  the read-only `.git` mount, the identity/protected-branch git hooks, the
  always-present `greenhouse-agent` MCP server (it's the only channel back to the
  orchestrator), and `--dangerously-skip-permissions` (permissioning is replaced
  by the sandbox, not by prompts).

**(d) Prefer routing Claude Code's native config over reinventing it.** Two
delivery strategies, and we should lean on the first:

- **Route native locations.** A repo already puts its config in `.claude/` /
  `.mcp.json`; a developer already has a `~/.claude` from setting `claude` up in
  their terminal. The lightest wrapper *routes* those into the container rather
  than inventing parallel `.greenhouse/` files — "set claude up once, it works in
  Greenhouse too." For team config that must be **base-gated**, read the repo's
  own `.claude/` **from the base tip** (not the task tree) — that buys the gating
  without a new namespace.
- **Proxy the developer's host `~/.claude`** (opt-in, developer/global scope).
  *Upside:* zero-config — the dev's terminal MCP servers, skills, subagents and
  output styles just appear; nothing to re-enter in a Greenhouse UI. *Downsides:*
  (1) host `~/.claude` holds real credentials and machine-specific paths you don't
  want inside a sandbox — mount **read-only and credential-stripped**, and don't
  clobber the per-task session dir we already keep there; (2) it's
  "works-on-my-machine" — not reproducible, teammates get different behavior, so
  it can never carry **team** config (that stays committed + base-gated); (3) it's
  developer-global, not per-project, so per-repo intent still needs the project
  layer. Net: a nice convenience for the *developer/global* scope, explicitly
  **not** the channel for team/project policy.

A dedicated **`.greenhouse/`** mirror is then only for the few things native
routing can't express — chiefly base-gated *team* policy not already in the
repo's `.claude/`. Worth exploring how small that set can get (§8).

## 5. Per-mechanism analysis

For each Claude Code mechanism: **should we expose it, at which scope, and what's
the catch.**

### MCP servers — *high value, but its own later phase (not a file-drop)*
The single biggest capability lever — a repo declaring servers every task gets (a
Postgres reader, a docs server, a design-system server), a request adding a
one-off read-only one. But MCP is **not** a simple passthrough, so it earns its
own phase (§7) rather than riding the initial config work. **Why it needs
proxying/routing:** (1) the `greenhouse-agent` server must always be present and
un-shadowable — we can't just hand user config to `--mcp-config` and hope; ours
has to be merged in authoritatively. (2) Servers are arbitrary processes with
network reach, so project-declared ones must be **base-gated** (read from base
tip — "add a networked MCP server" == "merge code," which it already is). (3)
**Secrets**: MCP servers usually need API keys, which can't be committed — this
blocks on the per-project secret store (§8). Declare project servers via
committed config read at the **base tip** (the repo's own `.mcp.json`, read from
base rather than the task tree); Greenhouse routes them alongside ours.

### Skills — *expose (all three scopes), high value, cheap*
Skills are just `SKILL.md` files and we already seed a few. Expose:
- **Global**: a managed set in Settings (drop files into the seeded
  `~/.claude/skills`), beyond the baked ones.
- **Project**: a repo's `.claude/skills` already works; also honor
  `.greenhouse/skills/` (base-gated) for skills the *maintainer* wants every
  task to have without putting them in the repo's own tree.
- **Request**: a checkbox list of which available skills to enable for this task.

**Catch:** skills can embed instructions; a project skill is base-gated so it's
review-mediated, same as any prompt-bearing file in the repo.

### Subagents — *expose (project + global), medium value*
`agents/*.md` let a repo define delegate agents (a "test-writer", a "migration"
subagent) with their own tool/model budget. Deliver as files into `~/.claude/agents`
(global) or from `.greenhouse/agents/` (project, base-gated), or per-request via
`--agents`. **Catch:** subagent tool grants must still be inside the sandbox;
nothing new to enforce since they run in the same container.

### Slash commands — *don't re-expose*
`commands/*.md` are prompt macros — reusable prompt text you'd invoke with
`/foo`. In Greenhouse the **request description *is* the prompt**, so a
prompt-macro layer is redundant. A user who wants reusable prompt text writes (or
a project ships) a **skill** — the packaged-procedure primitive Claude Code has
folded commands into anyway. Nothing to expose here beyond skills.

### Hooks (Claude Code, not git) — *expose cautiously (project-gated), medium value*
`PreToolUse`/`PostToolUse`/`SessionStart`/etc. let a repo enforce policy (run the
formatter after edits, block writes to `vendored/`). Genuinely useful for
"extensive review" — a `PostToolUse` lint hook shifts feedback left. **Catches:**
(1) base-tip gated, always — a hook is arbitrary shell that runs unattended. (2)
Must not collide with or disable the orchestrator's own enforcement (our *git*
hooks are separate `core.hooksPath`, so Claude Code hooks can't touch identity
enforcement — good, keep it that way). (3) Never let a hook suppress the signal
channel.

### Output styles — *expose (project + global), low/medium value*
Swaps the base persona/system prompt. A repo could set a house style ("terse,
cite files"). **Catch:** by default an output style has
`keep-coding-instructions: false`, i.e. it **replaces** Claude Code's base coding
instructions — so a careless project style could gut the agent's coding
competence. Only expose styles that keep coding instructions, and keep our
guardrail prompt (`prompts.ts`) going in independently (as the turn message, or
migrated to `--append-system-prompt`) so it survives whatever style is set.

### System prompt — *internal, plus one global append slot; the request text is the user's prompt*
Two separate things live here. (1) **Internal optimization:** move Greenhouse's
stable guardrails from the per-turn user message to `--append-system-prompt`, so
they cost cache once instead of riding every turn's text — not user config. (2)
**User-facing:** we do **not** expose a *replaceable* system prompt, because the
request description already *is* the user's prompt to the agent (same reason
slash commands aren't re-exposed). Never expose `--system-prompt` (full
replacement) — that would let a user delete the guardrails.

**Amended as built — global "Additional instructions".** What the request text
can't express is a *standing* rule: something that should hold for every request
in this install ("apply the Boy Scout Rule"), which nobody wants to retype into
each description. That's now `settings.additionalPrompt` (Configuration → Agent
settings, free text). It is **append-only and last, never a replacement**:
`Orchestrator#turnPrompt` reads it per turn and `prompts.ts` appends it to the
guardrails block as *"standing instructions from the human"*, with the guardrails
declared the winner where the two conflict — so the same "a user can't delete the
guardrails" invariant holds. Scope choices: **global** (not per-project — a
project's house rules belong in its committed `CLAUDE.md`, which is already
read), and **live** (read at enqueue time rather than snapshotted onto the task
row, so editing it steers the turns queued after the edit). It rides the per-turn
user message with the rest of the guardrails, so it moves to
`--append-system-prompt` with them if (1) ever happens. **Side-question turns
don't get it** (`buildSideQuestionPrompt`): those aren't work, and a "when you
change code…" rule there would only invite the agent to start working.

### Memory ([`CLAUDE.md`](../CLAUDE.md)) & cross-request learning — *Phase 1: developer-local, with a control UI*
The **read** side mostly works: the repo's own [`CLAUDE.md`](../CLAUDE.md) is already read (§3); a
developer [`CLAUDE.md`](../CLAUDE.md) just drops into `~/.claude`. The interesting side is
**persistence** — a memory that outlives its container and reaches *later*
requests. Today nothing survives (`~/.claude` is per-task, destroyed on
Adopt/Merge), so every task starts amnesiac. Start narrow and controllable:

- **Developer-local (start here).** Persist memories into the
  *developer-per-project* store (§1) — **not** in-repo: uncommitted, private to
  one install, carried across that developer's requests — and expose a
  **Greenhouse UI to view / edit / delete them**, so the user controls what the
  agent "remembers" instead of it accreting invisibly. Natural home for Claude
  Code's `#` auto-memory (`~/.claude/projects/<p>/memory`).
- **Team-visible (later).** If a memory should reach the *whole team* it goes
  through review→Adopt: the agent proposes it as part of its diff (edit
  [`CLAUDE.md`](../CLAUDE.md)), the human adopts it, and it's in base like any other code — the
  same boundary that stops a task silently steering all future agents (§4b).
- **Global / cross-repo.** No — never (a memory from one repo bleeding into
  unrelated repos). The developer-local and team paths cover the real needs.

### Permissions — *keep fully fixed; expose nothing*
`--dangerously-skip-permissions` is intentional and stays: the sandbox *is* the
boundary, so Claude's allow/deny prompts are meaningless headless. Greenhouse's
whole premise is that the agent can do anything **inside** the box — so the way
to stop it running `terraform apply` is **not** a deny rule, it's not handing it
the keys: don't provision the credential or binary, and let the agent try and
discover it can't. We therefore expose **no** permission config at any scope;
capability is governed by what the sandbox is granted, never by Claude Code
permission rules.

### Model / effort / account — *already exposed; add a project default in the DB*
The one gap: there's no **project-default** model/effort/account (only global
default + per-request). A repo that always wants `opus/high` (or a cheap
`haiku/low` for a docs repo) can't say so. This is a *preference*, not team
sandbox policy, so it doesn't belong in-repo — put it on the **`project` DB
record** (the developer-per-project layer), slotting between global and request.

### Env vars — *curated named options, not a raw passthrough*
Don't ship a generic env passthrough that forwards arbitrary vars. Instead, when
a specific `ANTHROPIC_*`/toggle is worth exposing, make it a **dedicated, named
Greenhouse option** — a global default plus a per-project value on the `project`
DB record — that sets the underlying env var. Curated, discoverable and typed
beats a free-for-all. Non-secret only; real secrets (API keys) still need the
injected store (§8) and remain the blocker for anything that depends on them.

### Statusline & other UI features — *drop; Greenhouse owns the UI*
Statusline — and any REPL/UI-oriented Claude Code feature (theming, editor mode)
— has no place here: Greenhouse has its own UI, so there's nothing to copy over.
**Plugins** are different: a *bundling* mechanism (commands+agents+skills+hooks
+MCP). Worth supporting once the individual pieces exist (a marketplace plugin is
then "install all of the above at once"), but a later convenience, not a
primitive.

## 6. Interaction with the three pillars

- **Sandboxing.** Configuration is the main way a user can *expand* the agent's
  blast radius (a networked MCP server, a hook running arbitrary shell, a wider
  image). The classification in §4c is what keeps that safe: fixed invariants are
  never user-reachable, and everything that expands capability is project-scoped
  and **base-tip gated**, so it rides the same trust boundary as merging code.
  Config never lets the agent reconfigure *itself* within a task.
- **Change management.** Team config *is* change-managed for free: a change to a
  repo's committed config read at the base tip (`.claude/`, `.greenhouse/` — add
  an MCP server, a skill, a hook) is a diff on a branch that goes through the
  normal request→review→Adopt/Merge loop. The maintainer reviews
  a capability change the same way they review code. Request config is ephemeral
  and human-authored, so it needs no gating.
- **Review.** Two asks: (1) surface the **effective config** for a task (which
  model, which MCP servers, which skills were live) so a reviewer can trust what
  produced the diff; store it on the task alongside `tokens_used`/`cost_usd`. (2)
  Config-only changes (a PR that just edits `.greenhouse/`) should review cleanly
  in the existing diff view — they already do, they're just files.

## 7. Recommended phasing

**Phase 1 (shipped) — developer-local memory + control UI.** Persist memories
into the *developer-per-project* store (§1) — uncommitted, private to one
install, carried across that developer's requests — with a **Greenhouse UI to
view / edit / delete** them so the user controls what the agent remembers (§5
Memory). It's the highest-novelty capability and self-contained: no
sandbox-trust surface, no in-repo files, and it doesn't depend on any of the
routing/proxying work below. Team-visible memory (via review→Adopt) and
global/cross-repo (never) stay out. Implementation: a
`project.memories_enabled` toggle — on by default for new projects since
2026-08-27, see [`memory-nudge.md`](./memory-nudge.md) — gates both a bind-mount of a per-project host
dir (`Orchestrator#projectMemoryDir`) over Claude Code's own default
auto-memory path when on, and `CLAUDE_CODE_DISABLE_AUTO_MEMORY` when off — so a
disabled project's tasks never persist (or even write) memories; the toggle and
memory list/edit/delete live in `ProjectSettingsModal.tsx` /
`ProjectMemoriesModal.tsx`. The turn prompt tells an opted-in project's agents
that the store outlives the task and what is worth writing to it
(`prompts/subprompts/memories.njk`); [`memory-nudge.md`](./memory-nudge.md)
records the findings behind that paragraph.

**Phase 2 — route the repo's own Claude Code config (no new namespace).** Read
the repo's `.claude/` (skills, subagents, settings, output styles) — from the
**base tip** for the capability-expanding pieces so they stay gated — and merge
it under the container's `~/.claude`, setting `--setting-sources` so it loads
deterministically under `-p`. Optionally proxy the developer's host `~/.claude`
read-only (opt-in, §4d). No `.greenhouse/` invention. **MCP is deliberately
excluded here** (see Phase 4).

**Phase 3 — preferences + request surface.** Project/developer preferences on the
`project` DB record (default model/effort/account, curated named env options);
request-level toggles in the new-request form (which skills to enable, extra
`--add-dir`). Persisted on the `project`/`task` rows — no in-repo files.

**Phase 4 — MCP integration (its own track) + secrets.** MCP isn't a file-drop:
Greenhouse has to proxy/route servers (keep `greenhouse-agent` authoritative,
inject secrets, respect egress), so it gets its own phase. Unblocked by the
**per-project secret store**, which also unblocks secret env and networked tools.
Plugins (bundles) land here too, once their pieces exist.

Cross-cutting cleanup that helps all of the above: move the stable guardrails to
`--append-system-prompt` (internal), shrinking per-turn user text.

## 8. Open questions

1. **Secrets.** Networked MCP servers and many env vars need API keys, which
   can't be committed. Where does a per-project secret store live, how is it
   entered (Settings? per request?), and how is it injected — env at container
   start, or a fetch-at-use `apiKeyHelper`? This gates the highest-value MCP work.
2. **`greenhouse-agent` server must stay authoritative.** With user-supplied MCP
   servers, guarantee ours is always present and un-shadowable (name collision,
   `--strict-mcp-config` interactions). Probably: one orchestrator-generated
   merged config, ours last.
3. **How little `.greenhouse/` do we actually need?** Prefer routing native config
   — the repo's own `.claude/` / `.mcp.json` (read from the base tip for the
   gated pieces) plus an opt-in proxy of the host `~/.claude` (§4d) — over
   inventing `.greenhouse/` mirrors. Open: which config, if any, genuinely needs a
   `.greenhouse/` namespace, and the proxying/routing that "just use `.claude`"
   implies (especially for MCP).
4. **Hooks vs. the signal channel.** Ensure no user hook can suppress or forge
   `.agent/signals.jsonl` writes or interfere with turn termination.
5. **Effective-config provenance.** Exactly what to record per task for review,
   and whether to show a diff of "config that changed since last submission."
6. **Developer-local memory store + control UI.** Where does the developer-local
   memory live (the `project` DB record, or a per-project dir under
   `~/.greenhouse`), and what's the UI to view/edit/delete it (§5 Memory)?
   Team-visible memory rides review→Adopt; global/cross-repo memory is out.

---

## Appendix — Claude Code config reference

*(Citation-grounded inventory of the stock Claude Code surface, used to keep §2
honest. Docs base: `https://code.claude.com/docs/en/` — the old
`docs.claude.com/en/docs/claude-code/*` URLs 301 here.)*

**settings.json** (`/settings`). Files, highest → lowest precedence: **managed**
(`/etc/claude-code/managed-settings.json` on Linux) → **CLI** (`--settings`) →
**local** (`.claude/settings.local.json`, gitignored) → **project**
(`.claude/settings.json`, committed) → **user** (`~/.claude/settings.json`).
`permissions` *merge* across all scopes instead of overriding (rule precedence
**deny > ask > allow**). `model`/`outputStyle` are read **once at startup**;
`permissions`/`hooks`/`apiKeyHelper` reload live. Config-surface keys: `model`,
`outputStyle`, `permissions`, `hooks`, `env`, `statusLine`,
`enableAllProjectMcpServers`/`enabledMcpjsonServers`/`disabledMcpjsonServers`,
`enabledPlugins`/`extraKnownMarketplaces`, `includeCoAuthoredBy`, `apiKeyHelper`,
`disableBundledSkills`, `effortLevel`, `fallbackModel`.

**MCP** (`/mcp`) — its own scope model, *distinct* from settings scopes:
`local` (default; per-project-private, in `~/.claude.json`) → `project`
(committed **`.mcp.json`** at repo root) → `user` (all projects, `~/.claude.json`)
→ plugin → claude.ai connectors. Same name → whole entry wins (no field merge).
Project `.mcp.json` servers need approval via the `*McpjsonServers` settings keys.
CLI: `--mcp-config <files|json>`, `--strict-mcp-config` (use *only* passed
servers). `.mcp.json` supports `${VAR}` expansion and stdio / `http` / `sse` /
`ws` transports.

**Skills** (`/skills`) — `SKILL.md` dirs; scopes user `~/.claude/skills/` /
project `.claude/skills/` / managed / plugin (namespaced `plugin:skill`).
Precedence enterprise → personal → project; overrides bundled same-name.
**Custom slash commands are now folded into skills**: `.claude/commands/*.md`
and `.claude/skills/<name>/SKILL.md` both register `/name` (skill wins on clash).

**Subagents** (`/sub-agents`) — `agents/*.md` (frontmatter `name`, `description`,
`tools`, `model`, `permissionMode`, …). Scopes/priority: managed → `--agents`
(session JSON) → project `.claude/agents/` → user `~/.claude/agents/` → plugin.

**Hooks** (`/hooks`) — in settings.json `"hooks"` (any scope), plugin
`hooks/hooks.json`, or skill/subagent frontmatter. Events: `PreToolUse`,
`PostToolUse`, `UserPromptSubmit`, `SessionStart`/`SessionEnd`, `Stop`,
`SubagentStop`, `PreCompact`, `Notification`, … Exit 2 = block. **Not** the same
as Greenhouse's enforced *git* hooks (separate `core.hooksPath`).

**Output styles** (`/output-styles`) — Markdown+frontmatter; user
`~/.claude/output-styles/` / project `.claude/output-styles/`. Selected via
`"outputStyle"` (read once at startup). Frontmatter **`keep-coding-instructions`
(default `false`)** — by default an output style *replaces* the base coding
instructions, which is why exposing it needs care (see §5).

**Memory** (`/memory`) — [`CLAUDE.md`](../CLAUDE.md) load order (broadest → most specific, all
concatenated): managed → user `~/.claude/CLAUDE.md` → project `./CLAUDE.md` or
`./.claude/CLAUDE.md` → local `./CLAUDE.local.md`; walks up the tree; `@path`
imports (max depth 4). Path-scoped `.claude/rules/*.md` with `paths:` frontmatter.

**Permissions** (`/permissions`) — `permissions.{allow,ask,deny}` rules like
`Bash(npm run test:*)`, `Read(./.env)`, `mcp__<server>__<tool>`; modes
`default|acceptEdits|plan|auto|dontAsk|bypassPermissions|manual`.
`--dangerously-skip-permissions` == `--permission-mode bypassPermissions`.

**CLI levers most relevant to a headless wrapper** (`/cli-reference`):
`--model`, `--effort <low|medium|high|xhigh|max>`, `--append-system-prompt(-file)`
(append) vs `--system-prompt` (replace — never expose), `--add-dir`,
`--mcp-config` / `--strict-mcp-config`, `--agents`, `--settings`,
`--setting-sources user,project,local` (which scopes load — the lever that makes
project `.claude`/`.mcp.json` actually load under `-p`), `--permission-mode`,
`--allowedTools` / `--disallowedTools`, `--session-id` / `--resume`,
`--input-format` / `--output-format` / `--verbose`, `--bare` (skip
auto-discovery). Statusline and plugins exist but are largely REPL-oriented /
bundling conveniences (see §5).
</content>
