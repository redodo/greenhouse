# Advisor configuration per request (spike)

Claude Code can give the working model a second, stronger model to consult: the
"advisor". This note records what the CLI does with it, measured against Claude
Code 2.1.296 with this project's own OAuth login, and what a per-request advisor
setting in Greenhouse could look like. Option A of §4, with the activity row, is
built; §6 records what was built and where it differs from the proposal.

## 1. What the advisor is

The advisor is a server-side tool. When it is enabled, Claude Code sends the
`advisor-tool-2026-03-01` beta header and declares a tool named `advisor` of type
`advisor_20260301`, and appends an "Advisor Tool" section to its own system
prompt that tells the working model when to call it (before substantive work,
when stuck, before declaring done). The tool takes no input. When the working
model calls it, the API forwards the whole conversation to the advisor model and
returns that model's reply to the working model inside the same API response.

There are three ways to turn it on, all scoped to the session:

| Way | Form | Notes |
| --- | --- | --- |
| CLI flag | `--advisor <model>` | Accepted, but hidden from `claude --help`. |
| Settings key | `advisorModel` in any settings source, including `--settings '{"advisorModel":"opus"}'` | Listed in the CLI's settings schema as "Advisor model for the server-side advisor tool." |
| Control request | `{"type":"control_request","request":{"subtype":"apply_flag_settings","settings":{"advisorModel":"opus"}}}` on stdin | Works on a running `-p --input-format stream-json` process. `advisorModel: null` turns it off. |

`/advisor` in an interactive session is the same setting; it writes
`advisorModel` to the user's settings file. Greenhouse runs `claude -p`, where
slash commands are not available, so one of the three forms above is what it
would use.

## 2. What was measured

Each run used a throwaway `HOME`, the OAuth token from the running agent, and
`--debug-file` to read the CLI's `[AdvisorTool]` log lines.

**It is available on this account.** `--model sonnet --advisor opus`: the log
says "Server-side tool enabled with claude-opus-5-5 as the advisor model", the
stream has a `server_tool_use` block named `advisor` followed by an
`advisor_tool_result` block, and the answer uses the advice. The CLI enables it
only when all of these hold: the provider is first-party (an Anthropic OAuth
token or API key, which is what Greenhouse uses), experimental betas are not
disabled, `CLAUDE_CODE_DISABLE_ADVISOR_TOOL` is unset, and a server-side feature
flag is on for the account (or `CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL=1`
is set). The flag is per account, so another account may not have it.

**The advisor must be at least as capable as the working model.** The CLI's
model catalogue gives each model version an advisor rank, and the advisor's rank
must be at least the working model's (equal is allowed, so Opus can advise
Opus). In 2.1.296 the current versions rank Haiku 5.5 at 4, Sonnet 5.5 at 6,
Opus 5.5 at 7 and Fable 5.1 at 9; older versions rank lower, and a model with
no rank cannot be advised at all. The aliases the CLI offers as advisors are
`fable`, `opus` and `sonnet`. `--model opus --advisor sonnet` runs with no advisor; the
only record is a debug-log line ("claude-sonnet-5-5 cannot advise
claude-opus-5-5"). Nothing on stdout or stderr says so, and the `system`/`init`
event does not report whether the advisor is on. `--model sonnet --advisor fable`
was enabled on this account. The CLI also has a consent step and a "bills to
usage credits" message for a Fable advisor on some accounts; that path needs an
interactive terminal, so a `-p` session on such an account would run without the
advisor.

**It can be turned on between turns of a running process.** A stream-json
session started without an advisor answered "No" to "do you have an advisor
tool". After an `apply_flag_settings` control request with `advisorModel:
"opus"` (answered with `control_response` `success`), the next user message
called the advisor. The CLI's own `/advisor` text says a changed advisor model
applies after `/clear` or `/compact`, while turning it on or off applies
immediately; only the on case was measured here.

**The advice is not readable.** The `advisor_tool_result` content is
`{"type":"advisor_redacted_result","encrypted_content":"..."}`. Greenhouse can
record that the agent consulted its advisor, but not what the advisor said.

**Every call bills the whole conversation, uncached, at the advisor's price.** A
run that called the advisor twice reported these iterations in the `result`
event's `usage.iterations`:

| iteration | model | input | cache read | cache write | output |
| --- | --- | ---: | ---: | ---: | ---: |
| message | sonnet | 2 | 10,977 | 6,986 | 26 |
| advisor_message | opus | 19,543 | 0 | 0 | 388 |
| message | sonnet | 2 | 17,963 | 309 | 54 |
| advisor_message | opus | 19,880 | 0 | 0 | 265 |
| message | sonnet | 2 | 18,272 | 245 | 70 |

The conversation was nearly empty, so the roughly 19,500 input tokens are the
system prompt and tool definitions. In a Greenhouse task whose context has grown
to 150,000 tokens, each call is 150,000 uncached input tokens at the advisor
model's rate. The working model decides how often to call it.

## 3. What Greenhouse does today with these events

- **Cost is already correct.** `ClaudeSession` charges the delta of the `result`
  event's `total_cost_usd`, and that total includes the advisor model's cost
  (`modelUsage` lists both models).
- **Token counts leave the advisor out.** The `usage` event is built from each
  `assistant` message's `usage`, which covers the working model only. The
  advisor's tokens appear only in `result.usage.iterations`.
- **The activity log does not show the call.** `distillEvent` in `activity.ts`
  handles `tool_use` blocks; a `server_tool_use` block is ignored.
- **The model is fixed at filing time.** `model` and `effort` are task columns,
  chosen in the new-request form, editable only while the request is a draft
  (`updateDraft`), and resolved by `resolveAgentChoice` from the request, then
  the account default, then `settings.json`. `claudeModelArgs` turns the stored
  model into CLI arguments, including `--settings '{"fastMode":true}'` for
  `opus (fast mode)`.
- **Codex has no counterpart.** The setting would apply to Claude accounts only.

## 4. What the configuration could look like

### A. Per request, set at filing time, like model and effort (smallest)

- A nullable `task.advisor` column (`null` means off), added through a migration
  in `chain()` and `rows.ts`, and a matching `advisor` field on the app's `Task`.
- An "Advisor" field next to Model and Effort in the new-request form: an
  unlabelled checkbox to the left of a dropdown. The checkbox starts unchecked,
  which stores `null`, and the dropdown is disabled until it is checked. The
  dropdown lists the aliases whose rank is at least the chosen model's. With the
  aliases resolving as they do in 2.1.296: `haiku` and `sonnet` allow Sonnet,
  Opus and Fable; `opus` and `opus (fast mode)` allow Opus and Fable; `fable`
  allows Fable. Hiding the invalid choices matters because the CLI drops an
  invalid pair without telling anyone. Greenhouse has no copy of the rank
  table, so this list would be a small table in the app that has to be
  updated when a new model changes the order, and an explicit model id typed
  into the model field would get the full list. The picker is hidden for a
  Codex account.
- `claudeModelArgs` takes the advisor and merges it into the single `--settings`
  object it already builds for fast mode (`{"fastMode":true,"advisorModel":"opus"}`),
  rather than relying on the hidden `--advisor` flag. Because the column is
  read on every launch, a resumed process (`--resume`) gets the same advisor.
- Shown as one more property in the request header, after model and effort,
  only when the request has an advisor.

### B. A, plus defaults

The same resolution `resolveAgentChoice` does for model and effort: the
request's pick, else the account's `defaultAdvisor`, else an `advisor` key in
`settings.json` that defaults to off. This adds a settings key and an account
field on top of A.

### C. A, plus changing it on a running request

Because `apply_flag_settings` works on a live process, the header property
could be a control rather than a label: change it, store it on the row, and send
the control request before the next turn (or relaunch, which reads the column).
Greenhouse does not let the model or effort change after filing today, so this
would be the first agent setting that does.

### Related, independent of A to C

- An activity row for the `server_tool_use` named `advisor` ("Consulted the
  advisor"), so the human can see how often it was called. The advice text
  cannot be shown.
- Adding the `advisor_message` iterations to the token counts, if the request's
  token display should include them.

## 5. Recommendation

Start with A. It matches how model and effort already work, its only new
contract is one task column and its protocol field, and the cost behaviour in
§2 argues for an explicit per-request choice that defaults to off rather than a
global default that applies the cost to every request. Add the activity row with
it, because without it there is no way to tell from Greenhouse whether the
advisor was ever called. B and C can follow if A is used.

## 6. What was built

Option A, with the activity row:

- `task.advisor` (migration `0007_add_task_advisor`), `null` for no advisor and
  for every request filed before the column existed. The app's `Task` and
  `DraftPatch` have a matching `advisor` field. `startDraft` stores `null` for a
  Codex request, so a pick left on a draft whose account later became a Codex
  account is dropped.
- The new-request form's Advisor field, next to Model and Effort and hidden for
  a Codex account. The table of valid advisors per model is `ADVISORS_FOR_MODEL`
  in `app/src/renderer/src/accounts.ts`. Checking the box selects Opus when it
  can advise the chosen model, else Fable. When the model changes to one the
  picked advisor cannot advise, the dropdown switches to a valid one and the
  draft saves it.
- `claudeModelArgs` adds `advisorModel` to the `--settings` object.
- The request header shows `advisor: <model>` after effort, and the compact
  header's chip lists it on hover.
- `distillEvent` turns a `server_tool_use` block named `advisor` into a tool
  row, "consulted the advisor model".

Not built: B (defaults), C (changing it on a running request), and adding the
advisor's tokens to the token counts.
