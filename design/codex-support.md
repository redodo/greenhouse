# Codex beside Claude Code: what it takes on every front

> **Status: built.** Written 2026-09-07 as analysis against Claude Code 2.1.263
> and Codex CLI 0.153.4 (npm `@openai/codex`); the driver landed the same week
> and this banner records what shipped. The proposal below stands as the design
> and reads in the future tense throughout; **§9 "As built"** at the end is the
> authoritative account of what was implemented, what was deferred, and where
> the code deviates from a §-here. Everything §7 marked *unverified* was then
> exercised against a live ChatGPT Plus subscription and is confirmed in §9.
> Companion to [`configuration.md`](./configuration.md), whose thesis
> ("Greenhouse is Claude Code plus three things") this document revises, and to
> [`mcp-contract.md`](./mcp-contract.md), which it leaves unchanged.

## 0. The answer in one page

Greenhouse asks less of its agent than the amount of Claude-specific code
suggests. The sandbox, the git hooks, the MCP server and its signal file, the
scheduler, the review view, the attachment copy-out, the checks, the LSP peek and
the Live Revision all address *a container with a clone in it*, not a particular
program running inside. The agent-specific part is one process per task and the
things that process needs around it, and that part has twelve points of contact,
listed in §1. Codex has a counterpart for every one of them (§2).

The recommendation is to introduce one boundary in the orchestrator, an
**agent driver**, move the Claude-specific code behind it without changing what
it does, add a Codex driver beside it, and make the vendor a property of the
account a request runs under, so that choosing the account chooses the CLI (§3). Which Codex entry point to drive is not a
close call: the **app-server** protocol, not `codex exec`, because it is the only
Codex entry point that can write into a running turn, interrupt one, report
per-turn token usage and rate limits, and keep a thread in one long-lived
process the way `ClaudeSession` already needs (§2.1).

Five decisions came back settled in review and are recorded in §5: the vendor
is a property of the account rather than a picker of its own, so an account's
vendor decides the model and effort choices and holds their defaults; the
ChatGPT subscription login is the Codex credential, with its refresh token kept
on the host; a project that wants Codex writes its own `AGENTS.md`; cost stays
blank where Codex reports none; and the version pin and the automatic update
follow the Claude Code mechanism as it stands. §6 proposes an order of work
whose first step is a measured real turn.

![Where the agent boundary would sit: the agent-neutral orchestrator on the left, the driver interface it calls, the two implementations row by row, and the in-container pieces both share](./agent-driver-boundary.svg)

## 1. What Greenhouse asks of its agent

Read off the code rather than the design documents. Each row names the point of
contact, the mechanism that answers it today, and the file that mechanism is
defined in.

| # | Contact point | Today (Claude Code) | Defined in |
|---|---|---|---|
| 1 | One long-lived process per task, spawned into the task container, that takes each turn's prompt and reports when the turn is over | `podman exec -i … claude -p --input-format stream-json --output-format stream-json --verbose --dangerously-skip-permissions --mcp-config …`; a turn is one stream-json user message ending at the turn's `result` event | `claudeArgs` in `orchestrator/src/orchestrator.ts`, `orchestrator/src/claude-session.ts` |
| 2 | A second message written into a turn that is already running, and a way to end a turn without killing the process | the same user message written to stdin mid-turn (read at the agent's next tool result), and a `control_request` of subtype `interrupt`, with a SIGKILL backstop | `ClaudeSession#injectMessage`, `#interruptTurn`, `#scheduleTurnEnd` |
| 3 | Resuming the conversation after an orchestrator restart, from state kept on the `/workspace` bind mount | `--session-id <uuid>` on the first spawn, `--resume <uuid>` after; the session file sits under `HOME=/workspace/.home/.claude` | `runTurn`, `task.session_started` |
| 4 | Registration of the `greenhouse-agent` MCP server, with the environment it reads | `--mcp-config /opt/greenhouse-agent/mcp.json`; the server reads `SIGNAL_FILE`, `TASK_ID` and `CLAUDE_SESSION_ID` from its environment, with working defaults for the first two | `orchestrator/sandbox/mcp-server/mcp.json`, `server.js` |
| 5 | Per-turn accounting: tokens by component, cost, and the session's current context length | `assistant` events' `message.usage` (deduplicated by message id), `result.total_cost_usd` (cumulative, so charged as a delta), `sessionContext()` over the same usage object | `addUsage`, `sessionContext` in `orchestrator.ts` |
| 6 | Which model actually ran, for the task row and the commit trailer | the `system`/`init` event's `model`; written to `task.resolved_model` and to `.agent/model.json` for the `prepare-commit-msg` hook | `recordModelInfo`, `orchestrator/src/model-name.ts`, `sandbox/hooks/prepare-commit-msg` |
| 7 | Rate-limit detection with a time to retry at | an errored `result` with `api_error_status` 429 or the word "limit" in it; the reset time parsed out of the CLI's own wording ("resets 6pm (UTC)") | `rateLimitFromResult`, `parseResetClock` |
| 8 | An event stream the activity feed is distilled from | `assistant` / `user` / `result` events; `tool_use` and `tool_result` content blocks; base64 `image` blocks for a visual `Read` | `orchestrator/src/activity.ts`, `ActivityPane.tsx` |
| 9 | A credential minted on the host and injected into the container at creation | `claude setup-token` on the host, scraped from its TUI output; `CLAUDE_CODE_OAUTH_TOKEN` in a mode-600 env file | `beginTokenSetup`, `tokenForTask`, `ensureContainer` |
| 10 | Usage limits for the sidebar | an undocumented Anthropic endpoint read with a full-login account's token, refreshed by the same OAuth flow the CLI uses | `orchestrator/src/claude-usage.ts`, `UsageBars.tsx` |
| 11 | A pinned CLI version in the image, and a freshness check with an update action | `CLAUDE_CODE_VERSION` build argument, `settings.claudeCodeVersion`, npm registry lookup, `podman run --entrypoint claude … --version` | `Containerfile`, `claude-version.ts`, `getInstalledClaudeVersion`, `ClaudeCodeUpdate.tsx` |
| 12 | Files the agent finds at home: skills, a persistent memory directory, an instructions file | skills copied into `~/.claude/skills` by the entrypoint; the per-project memory directory bind-mounted over Claude Code's own auto-memory path (or `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`); the repo's `CLAUDE.md` read by the CLI itself | `entrypoint.sh`, `MEMORY_MOUNT_DEST` in `orchestrator.ts` |

Two absences matter as much as the twelve presences. Greenhouse configures **no
permissions** (the sandbox is the boundary, so `--dangerously-skip-permissions`
is unconditional), and it writes **no agent settings file** at all: no
`~/.claude/settings.json`, no `.mcp.json` in the clone, no hooks, no output
style. The only per-request configuration that reaches the CLI is three flags
(model, effort, and the inline `--settings '{"fastMode":true}'` for the fast-mode
picker entry). That is what makes a second agent tractable: there is no
sprawling configuration passthrough to reproduce, only the twelve rows above.

Everything else the request lifecycle depends on is already agent-neutral. The
turn prompts are user messages built by `prompts.ts`, so they reach any agent the
same way. The MCP server speaks stdio MCP, which both CLIs implement. The
`turn.json`, `requests.json` and `model.json` files sit on the bind mount and are
read by the MCP server and the git hooks, not by the CLI. The sandbox guarantees
G1 to G7 in [`container-sandbox.md`](./container-sandbox.md) are enforced by
mounts and hooks. Attachments are copied out of the container by path. Freezing
between turns is `podman pause`, which freezes whatever process is inside.

## 2. Codex, as it stands

Codex CLI is a Rust binary shipped through npm as `@openai/codex` (a platform
package per architecture, `codex` on `PATH`). Its state directory is
`$CODEX_HOME`, `~/.codex` by default. The facts in this section are the ones a
driver would depend on; each is tagged *verified* (exercised in this container),
*docs* (read from OpenAI's documentation or the CLI's own `--help`), or
*unverified* (needs a credential or a real turn).

### 2.1 Two ways to drive it

**`codex exec`** (*verified*) is the one-shot mode. The prompt arrives on stdin
(`codex exec -`) or as an argument, `--json` turns stdout into a JSONL stream, and
the events are `thread.started` (with `thread_id`), `turn.started`, `item.started`
/ `item.updated` / `item.completed`, `turn.completed` with a `usage` object
(`input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`,
`output_tokens`, `reasoning_output_tokens`), `turn.failed`, and `error`. Item
types are `agent_message`, `reasoning`, `command_execution` (with `command`,
`aggregated_output`, `exit_code`, `status`), `file_change` (a list of `{path,
kind}`), `mcp_tool_call` (`server`, `tool`, `arguments`, `result`, `error`,
`status`), `web_search`, `todo_list` and `error`. A later turn is `codex exec
resume <thread-id>`, a new process each time. The official TypeScript SDK,
`@openai/codex-sdk`, is a wrapper over exactly this command (`exec
--experimental-json`, prompt on stdin, `resume <id>` positional). What `exec` has
no way to do is the second row of §1: nothing can be written into a running
turn, and the only interrupt is killing the process.

**`codex app-server`** (*verified*) is the long-lived mode, and the one every
first-party Codex surface uses. It is newline-delimited JSON-RPC over stdio
(`--listen stdio://`, the default; `unix://` and `ws://` also exist), with the
`"jsonrpc"` member omitted on the wire. A client sends `initialize` with
`clientInfo`, then an `initialized` notification, and from there the protocol is
built from three nouns:

- a **thread** is the conversation (`thread/start` with `cwd`, `model`,
  `approvalPolicy`, `sandbox`; `thread/resume {threadId}`; `thread/fork`;
  `thread/read`; `thread/list`; `thread/archive`);
- a **turn** is one user input and all the agent's work on it (`turn/start
  {threadId, input, effort, model?}`; `turn/steer {threadId, input,
  expectedTurnId}`; `turn/interrupt {threadId, turnId}`);
- an **item** is one unit of that work (`item/started`, `item/completed`, plus
  delta streams such as `item/agentMessage/delta` and
  `item/commandExecution/outputDelta`).

The notifications a driver reads are `turn/started`, `turn/completed` (whose
`turn.status` is `completed`, `interrupted` or `failed`, with `turn.error` on
failure), `thread/tokenUsage/updated`, `account/rateLimits/updated`, `error`,
`thread/status/changed`, `thread/settings/updated` and
`mcpServer/startupStatus/updated`. The server can also send *requests* to the
client (`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`,
`item/tool/requestUserInput`), none of which fire under `approvalPolicy: "never"`
but all of which a driver must answer if they ever do. `codex app-server
generate-ts --out <dir>` writes the exact TypeScript types for the running
version, which is how the shapes quoted below were read.

What was exercised here, in this order, with `CODEX_HOME` pointed at a scratch
directory and no credential: the `initialize` handshake; `model/list`, which
answered from the bundled catalogue without network; `account/read`, which
answered `{account: null, requiresOpenaiAuth: true}`; `account/rateLimits/read`,
which refused with "codex account authentication required"; `thread/start` with
`sandbox: "danger-full-access"` and `approvalPolicy: "never"`, which created a
thread, wrote its rollout file under `$CODEX_HOME/sessions/2026/09/07/`, and
**started this repository's real `greenhouse-agent` MCP server from the
`[mcp_servers]` table** (two `mcpServer/startupStatus/updated` notifications,
`starting` then `ready`); `turn/start`, which produced `thread/status/changed`,
`turn/started`, an `item/started` and `item/completed` for the `userMessage`, and
then `error` notifications with `willRetry: true` and `codexErrorInfo:
{responseStreamDisconnected: {httpStatusCode: 401}}` as it retried the model
request five times; and `turn/steer` with a wrong `expectedTurnId`, which was
refused with "expected active turn id `nope` but found `<the real id>`". One
naming detail worth recording: `thread/start`'s `sandbox` takes the config-file
spelling (`"danger-full-access"`), while `turn/start`'s `sandboxPolicy` takes an
object (`{"type": "dangerFullAccess"}`); the first attempt used the wrong one and
was refused.

The comparison a driver cares about:

| | `codex exec --json` | `codex app-server` |
|---|---|---|
| process lifetime | one per turn | one per task, many turns |
| a second message mid-turn | none | `turn/steer`, acknowledged, precondition on the active turn id |
| interrupt | kill the process | `turn/interrupt`, the turn ends as `interrupted` |
| resume after a restart | `codex exec resume <id>` | `thread/resume {threadId}` |
| token usage | `turn.completed.usage`, once per turn | `thread/tokenUsage/updated` as the turn runs, with `modelContextWindow` |
| rate limits | the failure text | `account/rateLimits/read` and `…/updated`, typed |
| fork for a side question | `codex exec fork` | `thread/fork` in the same process |
| official client | `@openai/codex-sdk` | the VS Code extension, the desktop app, the web surface |

`ClaudeSession` is, in these terms, an app-server client that happens to speak
stream-json. The Codex driver is the same class shape over JSON-RPC.

### 2.2 The sandbox, and running as root

Codex has its own sandbox (Seatbelt on macOS, Landlock plus seccomp or bubblewrap
on Linux) and an approval policy that decides when it asks before acting. Inside
a container neither is wanted: the Landlock and bubblewrap paths need kernel
capabilities a nested container may not have (*docs*, and the app-server printed
"could not find bubblewrap on PATH … will use the bundled bubblewrap" here), and
Greenhouse's position is already that the container is the boundary. The
equivalent of `--dangerously-skip-permissions` is `sandbox_mode =
"danger-full-access"` with `approval_policy = "never"`, or the single flag
`--dangerously-bypass-approvals-and-sandbox` on `exec`, whose own help text says
it is "intended solely for running in environments that are externally
sandboxed", which is what a task container is.

Running as container root is fine (*verified*): `codex exec --json
--dangerously-bypass-approvals-and-sandbox` as root started a thread and a turn
and failed only at the model request for lack of a credential (exit code 101).
Claude Code needs `IS_SANDBOX=1` to accept the bypass flag as root; Codex needs
nothing. Codex does set `CODEX_SANDBOX` and `CODEX_SANDBOX_NETWORK_DISABLED` in
the environment of commands it runs, which a project's scripts may read.

### 2.3 Credentials

Codex has two credential kinds (*docs*; the flag names *verified* against
`codex login --help`):

- **A ChatGPT plan login.** `codex login` opens a browser and stores the result
  in `$CODEX_HOME/auth.json`; `codex login --device-auth` does the same through a
  device code, for a machine with no browser; `codex login --with-access-token`
  reads an access token from stdin. The file holds access and refresh tokens,
  the CLI refreshes them itself and writes the result back, and OpenAI's own
  documentation says to treat the file as a password and, for Docker, to copy it
  into the container. Usage is billed against the plan's limits, which is what
  the sidebar's usage bars show for Claude today.
- **An API key.** `CODEX_API_KEY` in the environment (the SDK sets exactly this),
  or `codex login --with-api-key` reading it from stdin. Billed at API rates; no
  refresh, no file, no rate-limit windows to draw. Not part of the proposal: the
  review chose the subscription (§5, item 2).

`forced_login_method = "chatgpt" | "api"` in `config.toml` pins one kind. The
app-server also exposes `account/login/start` with the same kinds
(`{type: "apiKey", apiKey}`, `{type: "chatgpt"}`, `{type: "chatgptDeviceCode"}`,
`{type: "chatgptAuthTokens", accessToken, chatgptAccountId}`), so a host-side
login flow could be driven over the protocol instead of scraping a TUI, which is
what `beginTokenSetup` and `beginLogin` do for Claude today.

What matters for the sandbox is that the app-server does not have to own the
credential. `account/login/start` also takes `{type: "chatgptAuthTokens",
accessToken, chatgptAccountId}`, tokens the client supplies, and when the access
token is about to expire the server sends the *client* a request,
`account/chatgptAuthTokens/refresh`, and expects `{accessToken, chatgptAccountId,
chatgptPlanType}` back (*verified* from the generated types). The refresh itself
is a request to `https://auth.openai.com/oauth/token` with the CLI's own public
client id, both plain strings in the binary (*verified*), which is the same
route `claude-usage.ts` takes for a Claude login: its token endpoint and client
id were read off the Claude Code binary the same way. So the refresh token can
stay on the host, in `accounts.json`, and only short-lived access tokens ever
enter a container (§4.3). What is not verified is whether that login kind is
accepted from a client that is not one of OpenAI's own; §6's first step settles
it, and names the fallback if it is refused.

### 2.4 Usage limits and rate limits

`account/rateLimits/read` (*verified* as far as the auth refusal, the shape from
the generated types) answers a `RateLimitSnapshot`: `primary` and `secondary`
windows, each `{usedPercent, windowDurationMins, resetsAt}` with `resetsAt` in
epoch seconds; a `credits` object (`hasCredits`, `unlimited`, `balance`); a
`planType`; and a `rateLimitReachedType`. Community write-ups show the primary
window at 300 minutes and the secondary at 10080, which are the same five-hour
and weekly windows the Claude usage bars draw. `account/rateLimits/updated` is
the streamed form, sent as sparse updates during a turn. There is no per-model
weekly bar, so the third bar `UsageBars.tsx` draws for Claude has no Codex
counterpart.

A rate-limited turn fails with `turn.status: "failed"` and a `turn.error` whose
`codexErrorInfo` is one of a closed set that includes `usageLimitExceeded`,
`rateLimitExceeded`, `serverOverloaded`, `contextWindowExceeded`, `unauthorized`
and `{responseStreamDisconnected: {httpStatusCode}}` (*verified*, the enum and
one live member of it). The retry-at time is not on the error; it is on the
rate-limit snapshot. Compare Claude, where the orchestrator parses "resets 6pm
(UTC)" out of prose.

### 2.5 Models, effort, and a fast mode

`model/list` (*verified*, offline) answered six models: `gpt-6-astra` (the
default), `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.5` and
`gpt-5.2`. Each names its `supportedReasoningEfforts`: `low`, `medium`, `high`
and `xhigh` for all of them, plus `max` and, for the three newest, `ultra`
("maximum reasoning with automatic task delegation"). Each names a
`defaultReasoningEffort` (`low` for Astra and Sol, `medium` for the rest), a
`displayName` ("GPT-6-Astra"), `inputModalities` (`text`, `image`), and
`serviceTiers`: `priority` on most, `ultrafast` on Sol. The `fast_mode` feature
flag is stable and on, and `turn/start` takes a `serviceTier` field, so Codex has
a counterpart to the `opus (fast mode)` picker entry: a service tier rather than
a settings flag. Nothing in Greenhouse would hardcode this list; a driver asks
`model/list` and caches the answer, which also keeps a new model from waiting on
a Greenhouse release.

Model identity for the trailer comes from `thread/start`'s reply, whose `thread`
object has `model` and `reasoningEffort` (*verified*: `"model": "gpt-6-astra"`),
and the display name from the catalogue.

### 2.6 MCP registration

Codex reads MCP servers from `config.toml`, a `[mcp_servers.<name>]` table with
`command`, `args`, an `env` table, `startup_timeout_sec`, `tool_timeout_sec`
(default 60 seconds) and `enabled_tools` / `disabled_tools`. `codex mcp add
greenhouse-agent --env SIGNAL_FILE=… --env TASK_ID=… -- node
/opt/greenhouse-agent/server.js` wrote exactly that (*verified*), and the same
table can be handed on the command line as `-c` overrides, which is what the SDK
does. Two things differ from Claude Code. Codex does **not** hand the server its
own environment; the `env` table (or an `env_vars` allowlist) is the whole
environment, so `SIGNAL_FILE`, `TASK_ID` and a session id have to be listed
there rather than inherited. And a repo-level `.codex/config.toml` is only read
when the project is trusted (`[projects."<path>"] trust_level = "trusted"`, which
`codex mcp add` wrote for the working directory on its own). The tool names the
model sees follow the `mcp__<server>__<tool>` convention (*docs*, from the hooks
matcher examples), the same one Claude Code uses, so the prompts' tool names
need no change. Every MCP tool call shows in the stream as an `mcpToolCall` item
with `server`, `tool`, `arguments`, `result` and `error`.

Per-tool timeout is the one setting to look at: `ask_human` and
`submit_for_review` return at once, but `find_requests` over a large index and
the attachment pre-validation of a 15 MB file both run inside the default 60
seconds comfortably. Nothing the server does today waits on the host.

### 2.7 Instructions, skills, memories, hooks, attribution

**Instructions file.** Codex reads `AGENTS.md`, not `CLAUDE.md`: the global
`$CODEX_HOME/AGENTS.md` first, then the repository root's, then nested ones on
the way down to the working directory, with `AGENTS.override.md` taking
precedence in any directory (*docs*). Two config keys matter here and both are
present in this version's `config/read` output (*verified*):
`project_doc_max_bytes` (the default is 32 KiB, and this repository's
`CLAUDE.md` is 45 KB, so it would be cut) and `project_doc_fallback_filenames`,
a list of names to read in a directory that has no `AGENTS.md`. The fallback
key could point Codex at a `CLAUDE.md`, and the decision in review (§5, item 3)
is not to do that: a project that wants to be worked by Codex writes its own
`AGENTS.md`, the file every other Codex user of that repository reads too, and
Greenhouse generates nothing in its place. A project with only a `CLAUDE.md`
runs under Codex with no project instructions, and this repository would add an
`AGENTS.md` of its own when the Codex driver lands.

**Skills.** The `SKILL.md` format is the same one; Codex discovers
`$CODEX_HOME/skills` (personal), a repository's `.codex/skills` and
`.agents/skills`, and a bundled `.system` set (*verified* from the binary's own
path strings; `.claude/skills` is not among them). The three skills the sandbox
image seeds are portable as files, with one caveat: the Excalidraw skill's
`SKILL.md` names `~/.claude/skills/excalidraw/validate.py` by absolute path in
several places and needs a path that holds for both homes.

**Amended as built.** That caveat shipped unfixed and a Codex task's validator
command pointed at a file that was never there, since the entrypoint seeds
`~/.codex/skills`. The `SKILL.md` now names `/opt/agent-skills/excalidraw/validate.py`,
the baked-in copy both entrypoints copy from, which resolves under either home.

**Memories.** Codex has a native memories feature (`[features] memories`,
stable but off by default in this version, *verified* from `codex features
list`). It is global to a `$CODEX_HOME`, not per project, and it is produced by
a background extraction job that runs after a thread has been idle for hours
and stores its results in SQLite (`memories_1.sqlite` appeared in the scratch
home). None of that fits a container that is paused the moment a turn ends and
destroyed on adoption, and it would not read or write the per-project Markdown
directory the app already shows in Project settings. §4.11 keeps that directory
as the one store and leaves Codex's own feature off.

**Hooks.** Codex has lifecycle hooks with the same event names and JSON contract
as Claude Code's (`PreToolUse`, `PostToolUse`, `SessionStart`, `Stop`, and so
on), enabled by default, read from `$CODEX_HOME/hooks.json` or `config.toml`.
Greenhouse configures no hooks for either CLI, so nothing to port; the
observation matters only because [`configuration.md`](./configuration.md) §5
considers exposing them one day, and the shape would be shared.

**Commit attribution.** Codex adds its own co-author line: a `commit_attribution`
config key whose default is `Co-authored-by: Codex <noreply@openai.com>`,
applied by telling the model to write the trailer when it commits, not by a git
hook (*docs*; the strings are in the binary, *verified*). The sandbox's
`prepare-commit-msg` hook skips a message that already has any
`Co-Authored-By:` line, so under Codex the generic "Codex" credit would win over
the exact model name the hook is there to add. The generated `config.toml`
should set `commit_attribution = ""` and leave the trailer to the hook, which
then needs the address to write: `noreply@openai.com` for a Codex model,
`noreply@anthropic.com` for a Claude one (§4.13).

### 2.8 Where the state is

Everything Codex persists is under `$CODEX_HOME` (*verified* by listing the
scratch home after one thread): `config.toml`, `auth.json` when logged in, the
rollout files under `sessions/YYYY/MM/DD/rollout-<timestamp>-<thread-id>.jsonl`,
and a set of SQLite databases (`state_5.sqlite` with a `threads` table,
`thread_history_1.sqlite`, `memories_1.sqlite`, `logs_2.sqlite`, and others). A
thread resumes from these, so for a task to survive an orchestrator restart the
way it does today, `CODEX_HOME` has to be on the bind mount:
`CODEX_HOME=/workspace/.home/.codex`, set on the `podman exec` beside `HOME`.
Codex refuses to place its helper binaries under a `CODEX_HOME` inside `/tmp`
(*verified*, a warning rather than a failure), which the bind-mount path avoids.

Threads a client stops subscribing to are unloaded after thirty minutes of
inactivity (*docs*). Under `podman pause` the process makes no progress, but
its clocks do when it is thawed, so the first `turn/start` after a long review
may find the thread unloaded and need a `thread/resume` first. The driver
should treat "thread not loaded" as a resume, not a failure, and the real-turn
step in §6 should time a thaw after an hour.

### 2.9 Release cadence

Ten Codex releases shipped between 2026-08-26 (0.150.0) and 2026-09-04
(0.153.4). The pin-plus-auto-update mechanism Claude Code got in
`claude-version.ts` applies unchanged (same npm registry endpoint, package
`@openai/codex`), but at this cadence the automatic rebuild would run most days,
and each rebuild invalidates every project's derived image. The decision in
review is that the update behaviour follows Claude Code's as it stands: pinned,
checked every five minutes, and rebuilt automatically by default (§4.5).

## 3. The proposal: one agent driver, two implementations

The change is a boundary, not a rewrite. The orchestrator keeps owning the
scheduler, the turn rows, the signal watcher, the prompts, the review and the
git operations. What it stops owning is the five Claude-specific things it does
between "a turn is due" and "the turn ended": how the process is spawned, how a
prompt goes in, how events come out, how a second message and an interrupt are
delivered, and how the container is prepared for that process. Those move behind
an interface; `ClaudeSession` and `claudeArgs` become its first implementation
with their behaviour unchanged, and a `CodexSession` over JSON-RPC becomes the
second.

The sketch below is deliberately close to what `ClaudeSession` already exposes,
because the orchestrator's `runTurn` loop, nudges, `endTurnSoon`, `sendMessage`
and `killSession` are written against exactly these operations today:

```ts
type Vendor = 'claude' | 'codex';

// Everything about one CLI that the orchestrator otherwise hardcodes.
interface AgentDriver {
  vendor: Vendor;
  // The process: spawned once per task into its container, kept alive between turns.
  spawn(args: { container: string; task: TaskRow; resume: boolean }): AgentSession;
  // What the container needs before that process can exist.
  imageBuildArgs(settings: Settings): Record<string, string>;      // CLAUDE_CODE_VERSION / CODEX_VERSION
  containerEnv(task: TaskRow, credential: Credential): string[];   // CLAUDE_CODE_OAUTH_TOKEN / CODEX_API_KEY, CODEX_HOME
  homeFiles(task: TaskRow, project: ProjectRow): HomeFile[];       // ~/.claude/skills, $CODEX_HOME/config.toml
  memoryMount(project: ProjectRow): { dest: string } | { env: string[] };
  // What the app shows and lets the human pick.
  models(): Promise<ModelChoice[]>;                                 // static list / model/list
  efforts(model: string): string[];
  modelDisplayName(id: string): string | null;
  coauthorEmail: string;
  installedVersion(image: string): Promise<string | null>;
  latestVersion(): Promise<string>;
  usage(account: Account): Promise<Usage>;
}

// One task's live process. ClaudeSession already has exactly this surface.
interface AgentSession {
  readonly alive: boolean;
  readonly turnInFlight: boolean;
  runTurn(prompt: string, opts: { onEvent: (e: AgentEvent) => void; logFile: string }): Promise<TurnOutcome>;
  injectMessage(prompt: string, body: string): boolean;
  scheduleTurnEnd(graceMs: number): void;
  interruptTurn(killAfterMs: number): void;
  kill(): void;
}

// The stream, normalised. runTurn's onLine handler reads these instead of raw CLI events.
type AgentEvent =
  | { kind: 'model'; id: string }
  | { kind: 'usage'; input: number; output: number; cacheRead: number; cacheWrite: number; context: number | null }
  | { kind: 'cost'; usd: number }                     // Claude only; Codex reports no money
  | { kind: 'activity'; item: ActivityItem }
  | { kind: 'rateLimited'; resetAt: number | null; message: string };
```

`TurnOutcome` stays what it is (`result`, `exited`, `interrupted`,
`unreadInjections`), with `result` generalised to "did the turn end on an error,
and what did the agent say", which is all `runTurn`'s classification reads from
it. The raw per-turn log (`turn-<id>.stream.jsonl`) stays raw and per driver;
`distillLog`, which backfills old activity from it, dispatches on the task's
`vendor` column.

Where the choice is stored: on the **account**, as settled in review. An
account has a `vendor` (`claude` or `codex`), and a request runs under one
account (`task.account_id`, which exists today), so choosing the account is
choosing the CLI; there is no separate agent picker. The task row still gets a
`vendor` column, copied from the account at creation the way `resolved_model`
is recorded, because an account can be removed later while the task's on-disk
thread stays one CLI's and cannot be handed to the other. The defaults move
with the vendor: an account holds its own default model and default effort,
and whatever else only means something for its vendor (a service tier, say),
the request form pre-fills from the chosen account, and the global model and
effort settings leave Configuration → Agent settings, since a default that
depends on the vendor cannot sit above the accounts. The default account
(`defaultAccountId`, which exists today) is what a request gets when it names
none, so "which agent by default" is a setting the human already has.

## 4. Front by front

Each front says what exists, what Codex offers, what changes, and what is
uncertain. The fronts follow the order a request meets them.

### 4.1 The turn loop

`runTurn` in `orchestrator.ts` builds `claudeArgs`, spawns through `spawnPodman`,
reuses `liveSessions`, and classifies the outcome. Under the driver it asks
`driver.spawn()` for the session, hands `onEvent` a normalised stream, and keeps
every other line: the nudge loop (`MAX_NUDGES`), the signal-file drain before
classification, `sawTerminal` off the lifecycle, the rate-limit branch, the
abandon branch, the interrupt branch, and the freeze-in-`finally`. Two lines
change meaning. The stray-process reaper does `pkill -f <session_id>`, which
works because the session id is on Claude Code's command line; a Codex
app-server's command line holds no thread id, so the reaper keys on the
per-task process name it spawned instead (`codex app-server` under that
container's exec). And the "already in use" self-heal, which turns a failed
`--session-id` spawn into a `--resume`, is Claude-only and moves into that
driver.

For Codex the session is spawned as `podman exec -i -e HOME=/workspace/.home -e
CODEX_HOME=/workspace/.home/.codex -w /workspace/repo <container> codex
app-server`, followed by `initialize` / `initialized`, then either `thread/start
{cwd, model, approvalPolicy: "never", sandbox: "danger-full-access"}` on a first
spawn or `thread/resume {threadId}` after a restart. The thread id is what
`task.session_id` stores; Codex generates its own (UUIDv7), so the column is
written from the `thread/start` reply rather than chosen up front, and
`session_started` keeps its meaning. Each turn is one `turn/start {threadId,
input: [{type: "text", text}], effort}`; the turn is over at the
`turn/completed` notification for that turn id, and `turn.status` says whether
it completed, was interrupted, or failed (with `turn.error`). A `system`/`init`
event has no counterpart and none is needed: the model id is in the
`thread/start` reply.

What is not known until a real turn runs: whether a Codex agent stops on its own
after calling a terminal tool the way the prompts ask, or continues and needs the
`endTurnSoon` interrupt every time (the tool's `end_turn` note is text to the
model either way); and whether `turn/completed` reliably arrives after a
`turn/interrupt` while an MCP tool call is in flight.

### 4.2 The sandbox image and the entrypoint

The `Containerfile` gets a second install step with its own build argument,
`ARG CODEX_VERSION=` and `npm install -g "@openai/codex${CODEX_VERSION:+@$CODEX_VERSION}"`,
guarded by an `INSTALL_CODEX` argument like `INSTALL_CLAUDE`. Both CLIs go into
the one base image rather than two images, because every project's derived
image and the LSP container build on it and one base keeps the cache story
where it is. The Codex package is a 250 MB static binary; the image grows by
that once. `ensureImage` takes both pins, and every caller that passes
`claudeVersion` today (`ensureContainer`, `lsp.ts`, the Codebase image path)
passes `codexVersion` beside it, for the same reason each of them passes the
first: a build with a different pin reinstalls the CLI under the running one.

The entrypoint seeds `/opt/agent-skills` into `$HOME/.claude/skills` today. It
seeds the same files into `$HOME/.codex/skills` too; both copies are idempotent
and cost nothing when unused. The generated `$CODEX_HOME/config.toml` is
written by the orchestrator at container creation (a `homeFiles` entry), not by
the entrypoint, because it holds per-task values:

```toml
[projects."/workspace/repo"]
trust_level = "trusted"

sandbox_mode = "danger-full-access"
approval_policy = "never"
commit_attribution = ""    # the prepare-commit-msg hook credits the exact model (§4.13)

[mcp_servers.greenhouse-agent]
command = "node"
args = ["/opt/greenhouse-agent/server.js"]
startup_timeout_sec = 20

[mcp_servers.greenhouse-agent.env]
SIGNAL_FILE = "/workspace/repo/.agent/signals.jsonl"
TASK_ID = "<task id>"
GREENHOUSE_SESSION_ID = "<task id>"
```

The MCP server reads `CLAUDE_SESSION_ID` for the `session_id` field on each
signal; a neutral `GREENHOUSE_SESSION_ID` read first, with the Claude variable as
the fallback, keeps both CLIs writing the same envelope. The `IS_SANDBOX=1`
variable stays (Claude needs it, Codex ignores it). `CLAUDE_CODE_DISABLE_AUTO_MEMORY`
is set only when the task's vendor is Claude; for Codex the memories feature is
simply not enabled (§4.11).

The MCP server directory is snapshotted per orchestrator process and bind-mounted
read-only (`mcpServerDir`); nothing about that changes, and the `mcp.json` in
it stays for Claude.

### 4.3 Credentials and accounts

`accounts.json` holds Claude accounts of two kinds, told apart by `type`
(`setup-token`, the default, and `login`). Every account gains a `vendor`
(absent means `claude`, the way an absent `type` means setup-token) and, per the
review decision, the defaults that depend on it: `defaultModel`, `defaultEffort`,
and for Codex a service tier where the model offers one. A Codex account is one
kind, `codex-login`: the ChatGPT subscription login, which the review chose as
the economical option and the only one to build. It holds what the CLI's own
`auth.json` holds after `codex login` (an access token, a refresh token, the
ChatGPT account id, the plan type, the last refresh time) and is minted on the
host the way `beginLogin` mints a Claude login: `codex login` with
`CODEX_HOME` pointed at a scratch directory, so the host user's own `~/.codex`
is never read or written, then the scratch `auth.json` is read into the account
and the directory deleted. Like the Claude CLI's flows it opens the browser
itself, on an OAuth authorize page whose redirect it receives on a local server
at `localhost:1455`, and prints that page's URL to stderr for a browser that did
not open; there is no TUI to scrape, and the Configuration section shows the URL
as a fallback link the way it shows the setup-token one today. The CLI's
`--device-auth` flow, which prints a verification URL and a one-time code to
type on it and opens no browser, was the first build and was replaced at review
by the browser flow: a human at a desktop app expects the browser to open, and
has no code to type this way.

How the credential reaches the container is where Codex differs from Claude,
and the sandbox decides it. A Claude task runs under a setup-token, an
inference-only credential that is safe to place in a container's environment,
while a Claude login account is deliberately never baked into one. Codex has no
inference-only token, so the equivalent discipline is to keep the **refresh
token on the host** and hand the container only **access tokens**: the driver
logs the in-container app-server in with `account/login/start {type:
"chatgptAuthTokens", accessToken, chatgptAccountId}` right after `initialize`,
and answers the server's `account/chatgptAuthTokens/refresh` requests by
refreshing host-side (a request to the OAuth token endpoint with the CLI's
public client id, the pattern `claude-usage.ts`'s `refreshLogin` already
follows for a Claude login) and returning the new access token. One refresher,
one copy of the refresh token, no `auth.json` in any container, and no race
between a container's copy of the credential and the host's. Refreshed tokens
are written back to `accounts.json` as they are for a Claude login account
today. `isRunnable` and `defaultAccountId` learn that a `codex-login` account
is runnable where a Claude `login` account is not, because for Codex this is
the credential a task runs under.

If step 0 in §6 finds that the app-server refuses client-supplied tokens from
a client that is not OpenAI's own, the fallback is one `auth.json` per account
written into `$CODEX_HOME` at container creation (mode 600, the route OpenAI's
documentation gives for Docker), with the host reading usage through that same
file rather than a second copy, and the question of refresh-token rotation
between copies measured before it ships.

The account picker on the new-request form lists every runnable account,
whichever vendor, and is the first choice on the form (§4.6). The host needs
the `codex` binary for the device-auth flow, as it needs `claude` for the
token flow; `prerequisites.ts` gains a `codex` row, and the welcome screen's
rule becomes "at least one account is signed in" rather than one particular
CLI being required.

### 4.4 Usage limits

`refreshUsage` polls `claude-usage.ts` per login account and the sidebar draws
the buckets. For a Codex account the source is `account/rateLimits/read`, asked
over a host-side `codex app-server` started with a scratch `CODEX_HOME`, logged
in with `chatgptAuthTokens` from the account's stored tokens (refreshed
host-side first when the access token is near expiry, exactly as
`accessTokenFor` does for a Claude login), asked once, and closed. `Usage`'s
`session` and `week` buckets map onto `primary` and `secondary` with
`usedPercent / 100` and `resetsAt * 1000`, and `weekScoped` stays null. The
`credits` balance is new information with no bar; a line under the bars is
enough. The `usage:updated` payload is already per account and already
labelled, so the component's change is a vendor label on each entry. The
host-side probe needs the host `codex` binary; an install without it shows a
"no usage data" line for that account rather than failing.

### 4.5 CLI version and update

`claude-version.ts`, `getInstalledClaudeVersion` and the `claudeUpdate` state on
the orchestrator are one CLI's instance of a pattern: read the pin from
settings, ask the registry for `latest`, ask the image what it has
(`podman run --rm --entrypoint <bin> <image> --version`), rebuild when they
differ. Parameterised by `{settingsKey, package, binary, buildArg}` the same
code serves both, and `ClaudeCodeUpdate.tsx` renders twice under one section
renamed to "Agent CLIs", each card with its own automatic-update switch. The
`claude:updated` event and the `claudeUpdateStatus` / `updateClaudeCode` commands
gain an agent argument or a sibling pair; either way the app protocol changes,
which is ours to change (the Greenhouse API is not involved).

The review settled the behaviour: the same as Claude Code's. `codexAutoUpdate`
defaults on like `claudeAutoUpdate`, the pin moves to npm's `latest` whenever
the five-minute check finds one, and the image rebuilds then. At Codex's
cadence (§2.9) that is a rebuild most days, which podman's layer cache keeps to
the install step and the steps after it. One difference remains: the `codex
--version` output is `codex-cli 0.153.4`, a different shape from `2.1.263
(Claude Code)`, so the version regex is per driver.

### 4.6 Model, effort, fast mode, and the new-request form

`getConfig()` returns one `models` list and one `efforts` list, and the form
pre-fills both from `settings.model` and `settings.effort`. Under the decision
in review the account comes first: the form's account picker is the first
choice, the model and effort dropdowns show the options for the chosen
account's vendor, and both pre-fill from that account's `defaultModel` and
`defaultEffort`; switching the account switches the dropdowns and their
pre-fill. Claude's options stay the hardcoded `opus`, `sonnet`, `haiku`,
`fable` and the fast-mode entry with the effort ladder `low` to `max`; Codex's
come from `model/list` (cached, refreshed with the version check), each model
with its own effort ladder and its service tiers. `getConfig()` therefore
answers the choices per vendor, and the model and effort pickers leave
Configuration → Agent settings for each account's own row under Configuration →
Accounts, where an account edits its defaults beside its label. `settings.model`
and `settings.effort` are migrated into the default account's fields on first
launch and marked `@deprecated` per the convention; the `effectiveModel` and
`effectiveEffort` helpers read the task's account instead. The fast-mode
picker entry becomes Claude's `--settings` flag on one side and a `serviceTier`
on the other, each offered as its vendor's own option rather than as a
pseudo-model shared across vendors.

`model-name.ts`'s `modelDisplayName` parses `claude-<family>-<version>` ids; for
Codex the display name is the catalogue's `displayName`, and the function takes
the driver's answer. `FAST_MODE_MODEL` and `claudeModelArgs` move into the Claude
driver untouched.

### 4.7 The activity feed

`activity.ts` distills Claude's `assistant` / `user` / `result` events into
`text`, `tool`, `result` and `done` items. The Codex driver distills app-server
notifications into the same four kinds, which is what keeps `ActivityPane.tsx`
and the timeline unchanged:

| App-server item or notification | Activity item |
|---|---|
| `item/completed` with `agentMessage` | `text` (the message) |
| `item/started` with `commandExecution` | `tool` named `Bash`, text is the command |
| `item/completed` with `commandExecution` | `result`, text is `aggregatedOutput`, error when `exitCode` is non-zero |
| `item/completed` with `fileChange` | `tool` named `Edit`, text is the changed paths |
| `item/started` / `item/completed` with `mcpToolCall` | `tool` named `mcp__<server>__<tool>`, then `result` from `result` or `error` |
| `item/completed` with `webSearch` | `tool` named `WebSearch`, text is the query |
| `item/started` with `reasoning` | no item, as Claude's thinking blocks produce none; the driver reports the phase as a `thinking` AgentEvent with no size, which the app shows as a pending "Thinking…" row at the tail of the peek box until the next item lands, as it shows Claude's `thinking_tokens` estimates with their count |
| `turn/completed` | `done`, error when `turn.status` is `failed` |

Two Claude-specific features need their own answer. The **visual image read**
(a `Read` of a picture, whose bytes arrive in the stream as a base64 block and
are kept in the workspace by `storeActivityImage`) has a Codex counterpart in
the `imageView` item, which names a `path` but does not include the bytes.

**Amended as built.** The picture is fetched with `podman cp`
(`storeActivityImageFile`), not read off the `/workspace` bind mount as
originally planned here. The paths real turns name are the deciding fact: an
agent looks at a picture it has just written outside the clone
(`/tmp/shot.png`), which no host path corresponds to, so the bind-mount rule
would have skipped the common case. Reading the mount host-side is also the
weaker of the two: `podman cp` resolves the path inside the container's mount
namespace, so a symlink planted in the workspace cannot make the orchestrator
read a host file the agent has no access to and write its bytes back into the
workspace, which the container has read-write. Because the copy is a process
and the rest of the turn's stream is arriving meanwhile, the driver reports the
`Read` step immediately and the picture as a second step once the copy lands.
That is the same two steps a Claude turn produces, and the pair `ActivityPane`'s
`mergeImageReads` already folds into one row, pairing them by path rather than
by `tool_use_id`. Codex's
subagents (`multi_agent` is on) are child threads with a `parentThreadId`; their
`thread/tokenUsage/updated` notifications name their own thread id, so the
driver counts only the task's thread, which is what `parent_tool_use_id` does
for Claude today.

### 4.8 Token accounting, cost, context, and rate limits

`thread/tokenUsage/updated` gives `total` and `last`, each a
`TokenUsageBreakdown` (`inputTokens`, `cachedInputTokens`,
`cacheWriteInputTokens`, `outputTokens`, `reasoningOutputTokens`), plus
`modelContextWindow`. The driver emits one `usage` event per notification from
the delta of `total` since the last one, mapping `inputTokens` to
`input_tokens`, `cachedInputTokens` to `cache_read_tokens`,
`cacheWriteInputTokens` to `cache_creation_tokens`, and `outputTokens +
reasoningOutputTokens` to `output_tokens`, so `tokens_used` keeps its definition
(input, output and cache writes; cache reads excluded) and the existing columns
hold. `context_tokens` is `last.inputTokens + last.cachedInputTokens`, the same
"the whole prompt of the latest request" the Claude side computes.

**Cost has no source.** Codex reports tokens and never money, and a ChatGPT
plan has no per-token price. Settled in review (§5, item 4): `cost_usd` stays
blank for Codex tasks, left at zero in the column, and the readout hides the
cost line for them rather than printing $0.00.

**Rate limits** arrive as a failed turn whose `codexErrorInfo` is
`usageLimitExceeded` or `rateLimitExceeded`, with `willRetry` on the interim
`error` notifications. The reset time comes from the latest
`account/rateLimits/updated` snapshot (`resetsAt` of whichever window is at 100
percent) or, failing that, `RATE_LIMIT_DEFAULT_BACKOFF_MS`. `parseResetClock`
stays Claude-only. The BLOCKED lifecycle, `blocked_until` and the requeue are
unchanged.

### 4.9 Messages into a running turn, and interrupts

The Claude path is the measured one in
[`intermediate-messages.md`](./intermediate-messages.md): a user message written
mid-turn is delivered at the next tool result, or runs as a turn of its own if
no tool call follows, and `FOLLOW_ON_GRACE_MS` tells the two apart after the
fact. Codex's `turn/steer` is the same delivery with two differences that make
the driver simpler: the request is acknowledged (or refused, when the turn it
names is no longer active, which is the fallback-to-queued case), and the
steered input joins the active turn by definition, so there is no second
`turn/completed` to wait for and no follow-on grace. `injectMessage` returns
true on an acknowledged steer and false on a refusal. What the human is told
in `injected_message.njk` ("it was handed to you alongside the result of the
tool call you just made") is Claude's delivery; the Codex driver renders a
variant that says it arrived "at your next step" (§4.12).

`turn/interrupt` ends the turn with `turn.status: "interrupted"`, which maps onto
`TurnOutcome.interrupted` exactly, and the SIGKILL backstop stays in both.

### 4.10 Side questions and deep dives

A side question is a turn with `reason='side_question'` on the task's own
session, gated by `turn.json` to the one terminal tool it may call. That gating
is the MCP server's and the host's, so it holds under Codex as it stands. The
[`deep-dive-spike.md`](./deep-dive-spike.md) option of running a dive on a fork
of the work session (`claude --resume … --fork-session`) has a cheaper Codex
form, `thread/fork` inside the already-running app-server, with the dive's turns
on the forked thread id and the work thread untouched; the app-server hosts
many threads in one process, so a fork is a request rather than a second
process. Nothing here needs building for parity; it is noted because it is the
one place Codex's protocol is ahead.

### 4.11 Memories and skills

The per-project memory directory is a plain directory of Markdown notes with a
`MEMORY.md` index, bind-mounted at Claude Code's auto-memory path so Claude's
own memory feature writes it, and read back by `ProjectMemoriesModal.tsx`. For
Codex the same directory is mounted at a neutral path
(`/workspace/.home/memory`) and the agent is told about it in the prompt, which
already happens: `memories.njk` describes the directory as "your persistent
memory directory" without naming a mechanism, and only the path is Claude's.
The Codex driver's memory mount is that path, its `homeFiles` write nothing for
memories, and the prompt names the path explicitly for Codex where Claude's
auto-memory instructions name it for Claude. The modal's reading side is
untouched, because the on-disk format is the one it already reads. Codex's own
memories feature stays off (§2.7); one shared store per project, whichever agent
wrote to it, is the point of the feature.

Skills are the entrypoint's second copy (§4.2) plus the path fix in the
Excalidraw skill.

### 4.12 Prompts and the instructions file

The turn prompts are user messages and reach both agents unchanged in
delivery. Their text names Claude Code in three places (`workspace.njk`'s
sentence explaining that `$HOME` is where Claude Code keeps its session and
config state, `injected_message.njk`'s delivery sentence, and the
`memories.njk` comment), and it names Claude Code tool
behaviour in a few more (`turn-discipline.njk`'s "a background subagent you
dispatch does not report back", which is true of both). `buildPrompt` gains an
`agent` variable and the three sentences become conditionals; nothing else in
the templates depends on the CLI.

The instructions file is the project's own `AGENTS.md` (settled in review, §5,
item 3), and Greenhouse generates nothing in its place. The global
`$CODEX_HOME/AGENTS.md` stays available to the orchestrator for a sentence of
its own, outside the repository and outside anything an agent could commit,
should a Codex-specific standing note ever be needed.

### 4.13 Commit attribution

`recordModelInfo` writes `.agent/model.json` as `{id, name}`, and
`prepare-commit-msg` writes `Co-Authored-By: <name> <noreply@anthropic.com>`.
The file gains an `email` field from the driver (`coauthorEmail`), the hook reads
it with the same `sed` it uses for `name` and falls back to the Anthropic address
when absent, so a container from before the change keeps working. With
`commit_attribution = ""` in the generated Codex config (§2.7) the hook is the
only writer of the trailer for both agents, and a Codex commit reads
`Co-Authored-By: GPT-6-Astra <noreply@openai.com>`.

### 4.14 The app: text, icons, welcome screen, prerequisites

Every user-visible string that says Claude is in the inventory below; none is
structural. Configuration's first two sections, "Claude login" and "Claude
Code", become "Accounts" (one list, with a vendor label and the default model
and effort on each row) and "Agent CLIs" (two version cards); the model and
effort pickers leave "Agent settings" (§4.6). The status-bar banner "No valid Claude token" becomes "No agent
signed in". The welcome screen's "Claude sign-in" row becomes one row per agent
with "at least one" as the rule. The new-request form's "Claude account" label
becomes "Account", and the model and effort dropdowns beside it follow the
chosen account (§4.6). Project settings' "Let Claude remember things about
this project" and the memories modal's "Notes Claude has written" say "the
agent". `RequestDetail`'s model badge tooltip says which CLI reported the
resolved id, and the request row gets a small mark for its vendor so a mixed
inbox reads at a glance; the icon set has no Claude or Codex glyph today, and a
letter mark would do.

### 4.15 Persistence

One new nullable column, `task.vendor`, copied from the account at creation,
with the existing token columns reused as §4.8 maps them. `resolved_model`
holds a Codex id as happily as a Claude one. `accounts.json` gains `vendor`
(absent means Claude, like `type` absent means setup-token), `defaultModel` and
`defaultEffort` on every account, and the `codex-login` kind's token fields.
`settings.json` gains `codexVersion` and `codexAutoUpdate`; its `model` and
`effort` are migrated into the default account and deprecated. `rows.ts` and
`test/row-types.test.ts` follow the schema as they always do.

### 4.16 The Greenhouse API

`create_request` lands a draft with a project, a title and text; model, effort
and account are not among its fields today, so the API does not have to learn
about vendors for a Codex install to work: a draft created through it runs
under the default account like any other. If it should let a client choose (a
launcher that files "this one under the Codex account"), that is one optional
`account` field on one verb, and [`greenhouse-api.md`](./greenhouse-api.md) §5
says adding to the table is a contract change to ask about first. It was not
part of the review's decisions and stays open (§5, item 1).

### 4.17 Documentation

`design/README.md`'s second principle, "All AI runs through Claude Code", becomes
"All AI runs through one of the supported agent CLIs, in a per-task container,
driven by a small MCP server". `mcp-contract.md` §1 and §2 describe the Claude
process and stay accurate as the Claude driver's description; a paragraph
pointing at this document covers the second driver. `container-sandbox.md` §7
(credential injection) and §8 (the egress allowlist, which lists Anthropic hosts
and is not implemented yet) each gain the OpenAI counterpart
(`api.openai.com`, and the ChatGPT auth hosts for a login refresh).
`configuration.md` §0 is revised as noted at the top. `README.md`'s
prerequisites table lists both CLIs as "one of these, for signing in", and
`app/README.md`'s "Claude login" section is retitled.

### 4.18 Tests and harnesses

The orchestrator tests that pin Claude behaviour keep passing untouched once
`ClaudeSession` is the Claude driver; `send-message.test.ts` drives it over a
fake child process and becomes the template for a `CodexSession` test that
feeds recorded JSON-RPC lines the same way. The recording is the deliverable of
§6's first step: a verbatim app-server stream of one real turn, kept under
`orchestrator/test/fixtures/` the way real Claude stream logs are used today,
so the Codex distiller and accounting are tested against a real stream rather
than a hand-written one. `prerequisites.test.ts` asserts the probe list;
`claude-version-pin.test.ts` becomes parameterised; the app's
`ClaudeLogin.test.tsx`, `ClaudeCodeUpdate.test.tsx` and `WelcomeScreen.test.tsx`
follow the renamed components; and `run-real-turn.sh` gets a Codex sibling.

### 4.19 What does not change

The container sandbox and its mounts, the four git hooks (with the one-field
addition in §4.13), the MCP server and every tool in it, the signal file, the
turn and request index files, the scheduler and concurrency slots, pause and
thaw, the review view and comment migration, the attachment copy-out and every
attachment kind, the checks runner, the LSP container, the Live Revision and live
demos, the `scc` statistics, the GitHub PRs page, the Greenhouse API's verb
table, and the database beyond one column. That list is the reason this is a
document about a boundary rather than about a second product.

## 5. Decisions, as settled in review

The first draft of this document put five questions to the human. All five
came back answered, and the sections above apply the answers; this section
records them so a reader meets the settled form.

1. **The vendor is a property of the account, not a picker of its own.** An
   account has a vendor, and choosing the account for a request chooses the
   CLI; the model and effort dropdowns show that vendor's options and pre-fill
   from that account's own defaults, which replace the global model and effort
   in Configuration → Agent settings (§3, §4.3, §4.6). The task row keeps a
   copy of the vendor so a removed account cannot orphan a running thread.
   The optional `account` field on the API's `create_request` was not part of
   this decision and stays open for when a client needs it (§4.16).
2. **The ChatGPT subscription login is the Codex credential**, chosen as the
   most economical option; the API-key kind is not built. The refresh token
   stays on the host and containers receive access tokens through the
   app-server's client-supplied login, with the host answering its refresh
   requests (§2.3, §4.3); the first real turn in §6 confirms that login kind
   is accepted, and names the fallback if it is not.
3. **Projects write their own `AGENTS.md`.** No fallback to `CLAUDE.md` is
   generated and no instructions file is synthesised; a project that wants to
   be worked by Codex adds the file every other Codex user of it reads (§2.7,
   §4.12). This repository adds one when the driver lands.
4. **Cost stays blank where Codex reports none** (§4.8).
5. **The version pin and the automatic update follow the Claude Code
   mechanism as it stands**: pinned in settings, checked every five minutes,
   moved to `latest` and rebuilt automatically by default (§2.9, §4.5).

## 6. Order of work

**Step 0, measure before building.** A `run-real-turn-codex.sh` beside
`run-real-turn.sh`, using a real credential, driving one app-server thread
through the sandbox image with the generated config above and recording every
JSON-RPC line. It answers, in one afternoon: whether the agent stops after a
terminal tool; the exact `turn/completed` and `error` sequence for an
interrupt, for a steer, and for a usage limit; what `thread/tokenUsage/updated`
reports across a `thread/resume` (does a resumed thread re-pay its prefix the
way Claude's `--resume` does, or does `cachedInputTokens` stay high); what a
thaw after an hour under `podman pause` does to the loaded thread; whether the
app-server accepts `chatgptAuthTokens` from a client that is not OpenAI's own
and sends `account/chatgptAuthTokens/refresh` when the access token nears
expiry; and, only if that login kind is refused, what an `auth.json` copied
into the container does to the host copy after the CLI refreshes it. Its
recording becomes the test fixture.

**Step 1, the boundary.** Extract `AgentDriver` and `AgentSession`, move
`ClaudeSession`, `claudeArgs`, `claudeModelArgs`, `modelDisplayName`,
`claude-usage.ts` and `claude-version.ts` behind it, add `task.vendor` (always
`claude`) and `account.vendor`, and change no behaviour: every existing test passes, and the
reference install runs as before. This step is worth its own request and review.

**Step 2, the Codex driver.** `CodexSession` over JSON-RPC, the image install
step and pins, the generated config, the subscription account kind with its
host-side refresh, the vendor on accounts and the per-account defaults, the
activity mapping, the accounting mapping, and the prompt conditionals.
End state: a request filed under Codex reaches `AWAITING_REVIEW` with its
commits credited to the exact model.

**Step 3, parity.** Usage bars from `account/rateLimits/read`, the second
version card and auto-update switch,
the memory path and skills copy, the attribution email, the renamed sections
and welcome screen, the request-row mark.

**Step 4, the edges.** Documentation (§4.17), the API field if decided, the
Codex `run-real-turn` script committed, `thread/fork` for deep dives if wanted.

## 7. What was verified, and how

| Fact | Source |
|---|---|
| `codex` installs from npm as `@openai/codex` 0.153.4, runs on Debian 12 as root, `codex --version` prints `codex-cli 0.153.4` | installed and run in this container |
| `exec` and `app-server` flags, `login` flags (`--device-auth`, `--with-api-key`, `--with-access-token`), `mcp add --env` | the CLI's own `--help` |
| app-server handshake, `model/list` catalogue and effort ladders, `account/read` and `account/rateLimits/read` refusals without auth, `thread/start` reply shape and sandbox spelling, `turn/start` event sequence, `error` notification shape, `turn/steer` precondition, the real `greenhouse-agent` server starting under a Codex thread | driven over stdio here |
| the protocol's type shapes (`RateLimitSnapshot`, `TokenUsageBreakdown`, `CodexErrorInfo`, `ThreadItem`, `UserInput`, `SandboxPolicy`, `AskForApproval`, the method lists) | `codex app-server generate-ts` on this version |
| `$CODEX_HOME` contents after one thread; the `/tmp` helper-binary refusal; the bubblewrap warning | observed here |
| `project_doc_fallback_filenames`, `project_doc_max_bytes`, `AGENTS.override.md`, `commit_attribution`, the default attribution trailer, `CODEX_SANDBOX*`, `CODEX_API_KEY`, skills paths | strings in the binary, plus `config/read` |
| feature flag states (`hooks` on, `memories` off, `fast_mode` on, `multi_agent` on, `steer` graduated) | `codex features list` |
| `account/login/start` taking client-supplied tokens (`chatgptAuthTokens`), and the server's `account/chatgptAuthTokens/refresh` request with its `{accessToken, chatgptAccountId, chatgptPlanType}` answer | the generated types |
| the OAuth token endpoint `https://auth.openai.com/oauth/token`, the CLI's public client id, and the `auth.json` field names (`refresh_token`, `chatgpt_account_id`, `last_refresh`) | strings in the binary |
| `codex exec --json` event and item schemas, the SDK's spawn line | the SDK's `events.ts`, `items.ts` and `exec.ts` on GitHub, main branch |
| auth file handling in Docker, device auth, `forced_login_method`, sandbox platform notes, MCP env forwarding, hooks contract, AGENTS.md discovery order, memories extraction, thread unload after 30 minutes, rate-limit window durations | OpenAI's documentation and community write-ups; not exercised |
| anything past the first model request: a completed turn, token usage numbers, a steer delivered, an interrupt completing, a rate limit, a refresh, and whether client-supplied tokens are accepted from a third-party client | **not verified**; step 0 in §6 |

## 8. Inventory of Claude-specific code

Grouped by the fronts above, for whoever does step 1. Line numbers are as of
the commit this document was written at.

- **Turn loop and session:** `orchestrator/src/claude-session.ts` (whole file);
  `orchestrator.ts` `claudeArgs` (5206), the `system`/`init` read (5315), the
  `assistant` usage read (5321), the cumulative-cost delta (5328), the
  `pkill -f <session id>` reaper (5386), the "already in use" self-heal (5417),
  the `claude exit` / `claude error` failure strings (5507); `podman.ts`
  `spawnPodman` (158); `TERMINAL_SIGNAL_GRACE_MS` and `endTurnSoon`.
- **Credentials:** `token.ts` (the `sk-ant-oat01-` prefix and TUI scraping),
  `accounts.ts` (the two kinds), `beginTokenSetup` and `beginLogin`
  (4963, 5025), `tokenForTask`, the `CLAUDE_CODE_OAUTH_TOKEN` env file (6218),
  the "no Claude token configured" error (6134).
- **Usage:** `claude-usage.ts` (whole file), `refreshUsage`, `UsageBars.tsx`.
- **Version:** `claude-version.ts`, `getInstalledClaudeVersion` (podman.ts
  252), `refreshClaudeUpdate` / `claudeCodeVersion` / `updateClaudeCode` /
  `installClaudeCode` (4744 to 4861), the `claudeVersion` argument at every
  `ensureImage` call (orchestrator.ts 2137 and 6161, lsp.ts 850), `settings.ts`'s
  `claudeCodeVersion` and `claudeAutoUpdate`, `ClaudeCodeUpdate.tsx`, the
  `claude:updated` event and the two commands in `bin/server.ts`.
- **Model and effort:** `model-name.ts` (whole file), `getConfig()`'s two lists
  (2372), `settings.ts` defaults, `recordModelInfo` (5620), the request form's
  pickers, `RequestDetail.tsx`'s model badge.
- **Activity:** `activity.ts` (whole file), `ActivityPane.tsx`'s `READ_TOOL`
  pairing, `storeActivityImage`.
- **Rate limits:** `rateLimitFromResult` and `parseResetClock` (218 to 261).
- **Sandbox:** `Containerfile` (`INSTALL_CLAUDE`, `CLAUDE_CODE_VERSION`, the
  skills comment), `entrypoint.sh`'s skills copy, `mcp-server/mcp.json`,
  `server.js`'s `CLAUDE_SESSION_ID`, `hooks/prepare-commit-msg`'s address,
  `MEMORY_MOUNT_DEST` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY` (6239 to 6248),
  `IS_SANDBOX=1` (6254), the Excalidraw skill's absolute paths.
- **Prompts:** `prompts/subprompts/workspace.njk`, `memories.njk`,
  `prompts/injected_message.njk`.
- **App text:** `ClaudeLogin.tsx`, `ConfigSettings.tsx` section labels,
  `App.tsx` banner and tooltip (2136, 2429), `WelcomeScreen.tsx` (23),
  `DraftDetail.tsx` account labels,
  `ProjectSettingsModal.tsx` (229), `ProjectMemoriesModal.tsx` (13, 105),
  `ConversationComposer.tsx`'s context tooltip, `icons.tsx` comments,
  `styles.css`'s `.claude-update` family.
- **Docs and scripts:** `README.md`, `app/README.md`, `sandbox/README.md`,
  `design/README.md`, `mcp-contract.md`, `container-sandbox.md`,
  `configuration.md`, `run-real-turn.sh`, `.greenhouse/live-revision/Containerfile`
  (installs the Claude CLI for the in-app token flow).
- **Tests:** `claude-version-pin`, `co-author-trailer`, `fast-mode-model`,
  `model-effort-defaults`, `session-context`, `rate-limit-reset`,
  `usage-scoped-limit`, `account-default`, `prerequisites`, `send-message`,
  `activity-image`, `delete-mid-turn`; the eleven tests that stub
  `getInstalledClaudeVersion`; the app's `ClaudeLogin`, `ClaudeCodeUpdate`,
  `UsageBars`, `WelcomeScreen`, `ConfigSections` tests; the
  `harness-claude-update`, `screenshot-claude-login`, `harness-account-visibility`,
  `harness-context-size` and `harness-usage-hold` capture harnesses.

## 9. As built

The driver landed as the proposal describes, with the boundary (§3), the Codex
`app-server` session (§2.1, §4.1), the subscription account with a host-side
refresh (§4.3), the activity and token mapping (§4.7, §4.8), the sandbox image
step (§4.2), the prompt conditionals (§4.12) and the attribution email (§4.13).
A request filed under a Codex account reaches `AWAITING_REVIEW` with its commit
credited to the exact model.

### 9.1 What §7 left unverified, now confirmed

All against a live ChatGPT Plus subscription on Codex 0.153.4:

- **A Codex agent stops on its own after a terminal MCP tool.** `submit_for_review`
  is followed by one short `agentMessage` and then `turn/completed` (status
  `completed`) with no interrupt, the same shape as Claude. `endTurnSoon`'s
  grace interrupt is the backstop, not the common path.
- **Client-supplied tokens are accepted from a third-party client.**
  `account/login/start {type:"chatgptAuthTokens", accessToken, chatgptAccountId}`
  logs the in-container server in, and the server sends the client
  `account/chatgptAuthTokens/refresh` (`reason:"unauthorized"`) when the access
  token is expired. So the §2.3 primary path holds and the §4.3 `auth.json`
  fallback was not needed.
- **`turn/steer` / `turn/interrupt`** behave as §2.1/§4.9 describe: a steer is
  acknowledged and joins the active turn, refused once the turn is no longer
  active ("no active turn to steer"); an interrupt ends the turn `interrupted`.
- **`thread/tokenUsage/updated.total` is cumulative for the loaded thread** and
  resets to a turn's own usage after a `thread/resume` in a fresh process, which
  is why the driver deltas from the previous total per live session. Codex's
  `inputTokens` includes cached reads, so the uncached share is
  `inputTokens − cachedInputTokens − cacheWriteInputTokens` (§4.8).
- **`turn/start` on a not-loaded thread fails "thread not found"** (code -32600),
  so a resume must `thread/resume` first; a resume of a lost thread falls back to
  a fresh `thread/start` rather than wedging the task (§2.8, §4.1).
- **Rate limits** arrive as `turn/completed` status `failed` with `codexErrorInfo`
  `usageLimitExceeded`/`rateLimitExceeded`; the reset time comes from the latest
  `account/rateLimits/updated` window that is at 100 percent, else the default
  backoff (§4.8). Usage limits (§4.4) read from
  `https://chatgpt.com/backend-api/wham/usage` host-side with the account's access
  token, the same shape `account/rateLimits/read` returns.

The one path still unexercised against the live credential is the **OAuth token
refresh HTTP call itself** (`refreshCodexTokens`): running it would rotate the
human's refresh token, so it is implemented to the CLI's own request shape (read
off the binary, §2.3) and covered by a mocked-fetch unit test. The stored access
token is valid for days, so a real turn never needed it.

### 9.2 Where the code differs from the proposal

- **The vendor is derived from the account's `type`, not a separate `vendor`
  field.** A `codex` account runs Codex, every other kind runs Claude (§4.3's
  `vendor` reduces to that). The task row still gets a `vendor` column (§4.15).
- **Model choices are the catalogue as a constant, not a live `model/list`.**
  §4.6/§2.5 preferred asking `model/list` and caching it; the driver ships the
  verified 0.153.4 catalogue as `FALLBACK_CODEX_MODELS` and `getConfig` serves it
  per vendor, matching how Claude's list is already hardcoded. Refreshing it from
  a running `model/list` is deferred (§9.3).
- **Both CLIs install into the one base image unconditionally.** As §4.2 chose;
  a Claude-only install pays the Codex binary's ~250 MB once. Because there is no
  Codex auto-update yet, the pin never moves on its own, so the install layer
  builds once and caches, the daily-rebuild cost §2.9 warned of does not arise.

### 9.3 Deferred (each its own follow-up)

- **The Codex version card and automatic update** (§4.5). The image pins Codex
  (`settings.codexVersion`, resolved once from npm and cached) and installs it,
  but Configuration → Agent CLIs still shows only Claude Code's card, and there
  is no automatic bump. The Claude version machinery was left untouched to avoid
  a rename across its tests and harnesses; generalising it to both CLIs is the
  follow-up.
- **A live `model/list` refresh** of the Codex catalogue (§9.2).
- **The optional `account` field on the API's `create_request`** (§4.16, §5 item
  1), untouched, as the review left it.
- **`thread/fork` for deep dives** (§4.10), Claude's path is unchanged; the
  Codex fork is a nicety, not parity.
- **Documentation beyond this file and `AGENTS.md`**, `container-sandbox.md`
  §7/§8 and `configuration.md` §0 still describe the Claude-only world; §4.17's
  full sweep is a follow-up.
