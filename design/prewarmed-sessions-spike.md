# Spike: pre-warmed forked Claude sessions to cut token usage

**Status:** exploration / decision-support. Not a committed design. Written in
response to the "we're burning tokens because every session starts from scratch"
request. Read [`orchestrator.md`](./orchestrator.md) and [`mcp-contract.md`](./mcp-contract.md) §2 for how sessions work
today; this doc builds on them.

## The idea (as posed)

Keep a **pre-warmed** Claude Code session that has already explored the codebase,
and **fork** it for each new task instead of starting every task's session from
scratch. The two questions asked:

1. Does forking from a session that carries *more* exploration than the task
   needs hurt token usage — and does caching offset that?
2. Should there be per-area pre-warmed sessions (which would need a
   request → router → session step)?

The short answers, argued below from measured data: **(1)** it depends entirely
on prompt-cache hits — a hit is ~free, a miss is *strictly worse* than exploring
from scratch, and this workload (sporadic, human-driven, multi-model) produces
mostly misses; **(2)** no — for a single self-hosted repo there's one "area", so
no router is needed, and a router would be premature complexity for a benefit the
cache economics don't reliably deliver.

## `--fork-session` is real

Claude Code's CLI supports it (verified against the installed `claude --help`):

```
--fork-session   When resuming, create a new session ID instead of reusing the
                 original (use with --resume or --continue)
```

So mechanically: `claude --resume <warm-session-id> --fork-session` replays the
warm session's message history and continues it under a *new* session id, leaving
the warm session untouched and reusable. That is exactly the primitive the
request asks for. The rest of this doc is about whether it pays off here.

## What actually costs tokens today (measured)

Before designing anything, I measured the real state dir (`/context/.adoption`,
109 tasks with turns, 11 retained turn stream logs). Two findings reframe the
whole question.

### Finding 1 — the initial turn *is* the task

- Median turns per task: **1** (mean 1.9). Most tasks are one-shot.
- The `initial` turn is a median of **100%** (mean 71%) of a task's counted
  tokens. Reason counts: 120 `initial`, 62 `review_batch`, 8 `clarify_answers`,
  7 `rebase`.
- Median `initial`-turn `tokens_used`: **~71K**; median task total **~108K**.

So the exploration-heavy first turn is where the money goes, and pre-warming
targets exactly it. Good — the idea is aimed at the right place.

### Finding 2 — the counted metric is almost entirely *first-time ingestion*

Aggregated token traffic across the 11 stream logs (assistant-message `usage`):

| bucket | tokens | share of all traffic |
|---|--:|--:|
| `input` | 4,068 | 0.0% |
| `output` | 7,529 | 0.0% |
| `cache_creation` | 1,926,153 | 2.7% |
| `cache_read` | 70,706,127 | **97.3%** |

`tokens_used` = `input + output + cache_creation` (see
`orchestrator.js:1407-1412` and the comment at `:1364-1372`; `cache_read` is
deliberately excluded). Two consequences:

- **`cache_read` is 36.5× the counted total** and is excluded from `tokens_used`
  (and priced at ~0.1× base). Re-reading context on every agentic step is already
  nearly free and already off the books.
- **Counted tokens are ~99% `cache_creation`** (1.93M of 1.94M; raw `input` is a
  rounding error). In other words, what we "burn" is the **one-time ingestion of
  each unique chunk of context** — the system prompt, each file the agent reads,
  each tool result — the first time it enters the window. Everything after is a
  cache read.

This is the crux. **The only thing a warm fork can save is re-paying
`cache_creation` for context that's shared across tasks** (the system prompt +
repo exploration). And it can only save it *if the Anthropic prompt cache still
holds that prefix when the fork runs.*

## How a fork saves — and when it doesn't

A forked task inherits the warm session's message history as its cacheable
prefix, then appends its own task-specific turn *after* it (consistent with
prompt-cache prefix rules — stable content first, volatile content last).

- **On a cache hit** (same model, byte-identical prefix, within TTL): the whole
  warm prefix is served as `cache_read` — cheap and *excluded from
  `tokens_used`*. The fork pays `cache_creation` only for its new content (its
  request + its own new file reads + its diff). This is the win, and it's a real
  one: the shared exploration's ingestion is paid **once** on the warm session
  and amortized across every fork that hits the cache.
- **On a cache miss** (TTL expired, different model, or any prefix drift): the
  fork pays full `cache_creation` for the **entire** warm prefix — including all
  the exploration this particular task didn't need. That is **strictly worse than
  exploring from scratch**: same task-specific work, plus a bloated inherited
  prefix on top. This is precisely the failure the request worried about, and the
  data says it's the *expensive* direction, not a wash.

So the question in (1) — "does extra exploration in the warm session hurt?" —
resolves to: **only when the cache misses, and then it hurts a lot.** Caching
doesn't merely "offset" the bloat; caching is the *entire* mechanism, and its
absence inverts the sign.

### Why misses dominate *this* workload

Anthropic's prompt cache is **short-lived (5-minute default TTL, 1-hour max),
per-model, and prefix-exact** (see the caching notes the app already relies on;
`--fork-session` doesn't change cache lifetime — the cache lives API-side, keyed
on the rendered prefix). Against that, our traffic is:

- **Sporadic and human-driven.** Tasks are filed when a human thinks of one. Gaps
  between task creations routinely exceed an hour, so a session pre-warmed "in
  advance" has usually lost its API-side cache entry by the time the next task
  forks it. The fork then eats the bloated-prefix penalty above.
- **Multi-model (and multi-effort).** Tasks span `haiku`, `sonnet`, `opus`,
  `fable`, and the default (real distribution from the DB). Cache entries are
  per-model, so one warm session only helps forks on its own model. Effort is a
  second fragmentation axis: it isn't separately documented as a cache key, but
  the closest documented analog — toggling `thinking` — preserves the *tools +
  system* cache tier while **invalidating the *messages* tier**, and the message
  history is exactly what a fork reuses. The CLI passes `--effort` per task
  (`orchestrator.js:1354`), so treat effort as at least messages-tier-invalidating
  until proven otherwise. Covering the fleet means warming per (model, effort) —
  multiplying the keepalive cost below.
- **Clustered wins are rare.** The amortization only pays when *several* tasks
  fork the same warm prefix inside one TTL window. If only one task forks before
  the entry expires, you've paid the exploration `cache_creation` on the warm
  session *and* had the fork read it — roughly break-even at best, net-negative
  once keepalive overhead is included.

Keeping the entry alive means **keepalive pre-warm requests** — e.g. a
`max_tokens: 0` prefill (or any cheap re-read) on the warm prefix, per model,
just under the TTL. On a 1-hour TTL that's a `cache_creation` write at **2× base
price every hour, per warmed model**, whether or not any task shows up. For
mostly-idle, human-paced traffic that is pure overhead the large majority of the
time.

## Question 2 — per-area sessions / a router

**Recommendation: don't.** Two reasons, and they agree with the instinct in the
request:

1. **There's one area.** Greenhouse is a single self-hosting repo. A single warm
   session that has explored the repo layout (`app/`, `orchestrator/`,
   `design/`) serves every task. The natural cache key is **(repo, base-tip,
   model)**, not (area). No `request → router → session` hop is needed because
   there's nothing to route *between*.
2. **A Claude-based router is a new per-task LLM call** — latency and tokens
   added to the very metric we're trying to cut, plus a new failure mode
   (mis-route → cache miss → the bloated-prefix penalty). The routing complexity
   only becomes interesting for large monorepos or multi-repo fleets, which this
   isn't. If that day comes, revisit; today it's premature.

## If we did build it — the smallest viable wiring

Sketch only, to show the change is contained, not to greenlight it.

- **Warm session per (repo, base-tip, model).** A generic exploration turn
  (system guardrails minus the task-specific bits + "explore this repo and build
  a mental map; do not change anything"), run once to produce a warm
  `session_id`, its `/workspace/.home/.claude` session JSON, and (optionally) a
  primed API-side cache.
- **Fork on task start.** Today the first turn does
  `claude -p --session-id <task-uuid> …` (`orchestrator.js:1349-1358`,
  `session_started` flips to resume after; the session store lives on the
  per-task bind mount at `HOME=/workspace/.home`, `entrypoint.sh:15`). To fork,
  the new task's `/workspace/.home/.claude` would be seeded from the warm
  session's store, and the first turn would run
  `claude -p --resume <warm-session-id> --fork-session …` with the task request
  injected as the *first appended turn* rather than baked into the session's
  opening message. That last part is a real change to `prompts.js`
  (`buildPrompt('initial', …)` currently embeds `task/${task.id}`, the base
  branch, and the request text into the opening message — those must move to a
  post-fork turn so the warm prefix stays byte-stable and cacheable).
- **Model gate.** Fork only when `task.model` matches the warm session's model;
  otherwise fall back to today's from-scratch path.

None of this is large, but it introduces a new stateful artifact (the warm
session + its keepalive) whose payoff is entirely contingent on cache timing this
workload rarely provides.

## Cheaper wins that capture much of the same benefit (recommended first)

Both fall out of Finding 2 (cost = first-time ingestion of unique context) and
neither depends on cache timing:

1. **`--exclude-dynamic-system-prompt-sections`** (confirmed in `claude --help`):
   moves per-machine/volatile sections (cwd, env info, memory paths, git status)
   out of the system prompt into the first user message, so the cacheable *prefix*
   is more stable across turns and tasks. This improves cache reuse **within**
   every task with zero new machinery — a one-line addition to `claudeArgs`
   (`orchestrator.js:1349`).

   *Downsides / caveats* (it's not free-of-tradeoffs, just low-risk):
   - **It's a relocation, not a reduction.** The cwd/env/git-status still occupies
     context-window space — it just moves to the first user message. Zero token
     savings on its own; the entire benefit is cache-locality (a stable, shareable
     system prefix), which only materializes if the *rest* of the prefix and the
     model also match (see cross-session sharing below).
   - **Conditional applicability.** It "only applies with the default system
     prompt (ignored with `--system-prompt`)" — we don't pass `--system-prompt`
     (`orchestrator.js:1349-1358`), so it applies today, but that coupling is worth
     noting if the prompt wiring changes.
   - **Prompt-shape change worth validating.** It shifts machine/git context from
     the `system` role into a `user` message. It's an officially supported flag, so
     low-risk, but anything that leans on the agent's ambient cwd/git awareness
     should get a quick before/after sanity check rather than an assumption — and
     the moved snapshot is captured into that first message, so treat it as
     point-in-time (the agent can always re-run `git status` itself).
2. **A committed repo map / [`CLAUDE.md`](../CLAUDE.md).** Claude Code auto-discovers [`CLAUDE.md`](../CLAUDE.md)
   and injects it into the session's initial context *before* the first user
   message (it's part of the default "CLAUDE.md auto-discovery" that `--bare`
   turns off — confirmed in `claude --help`), so it lands in the cacheable prefix
   with no tool call. The repo already has a strong [`CLAUDE.md`](../CLAUDE.md); keeping it
   accurate and complete is a "pre-warm" that *survives idle gaps* because it's
   just content read once per turn — not a live cache entry that expires. It
   shrinks exploration ingestion for **every** task, every model, with no TTL
   dependency and no bloated-prefix downside. The better [`CLAUDE.md`](../CLAUDE.md) is, the less
   the agent has to explore (and re-read) at all.

These are the "pre-warm" that matches our traffic shape: content, not a
perishable cache entry.

## Risks / failure modes of the fork approach

- **Bloated-prefix penalty on cache miss** — the dominant risk for sporadic
  traffic; can make the feature net-negative (argued above).
- **Keepalive overhead** — per-model, per-TTL `cache_creation` writes at up to 2×
  base, incurred whether or not tasks arrive.
- **Prefix drift** — the container setup pins the *environment-level* prefix
  hard: every task clones the same base from the read-only host `.git`, works in
  `/workspace/repo`, and runs with `HOME=/workspace/.home` (`entrypoint.sh:15,18`,
  `orchestrator.js:1350`), and `--exclude-dynamic-system-prompt-sections` removes
  the last per-machine wobble (cwd/env/git-status). So the human is right that
  most of the prefix is stable. The remaining live drift is **base-tip movement**
  — in an actively self-hosting repo the base advances between tasks, which both
  changes the cacheable prefix *and* can make a stale warm session's exploration
  wrong for the new tip — plus the per-task guardrail/request fields, which we'd
  already be moving out of the opening message (see the wiring sketch). Net: drift
  is smaller than for a typical fleet, but base-tip churn is the one axis the
  container can't pin.
- **New stateful surface** — a warm session + its store + keepalive is another
  thing to build, monitor, invalidate, and reason about across the
  freeze/thaw/replay lifecycle the orchestrator already juggles.

## The goal is subscription usage, which changes the emphasis

The pain isn't the displayed `tokens_used` number or a dollar invoice — it's
**Claude subscription usage limits**: getting more done before hitting the
rolling cap. That reframes which lever matters.

### What's actually documented (with sources)

I over-asserted this in an earlier draft; here is what Anthropic actually
documents, and what it doesn't.

- **API pricing / rate limits:** cache reads are billed at **~10% of the base
  input rate**, and **cache hits are not deducted against API rate limits**
  ([Prompt caching](https://docs.claude.com/en/docs/build-with-claude/prompt-caching),
  [Rate limits](https://docs.claude.com/en/api/rate-limits)). So on the *API*,
  reading cached context is cheap and, for rate-limit purposes, effectively free.
- **Subscription (Pro/Max) usage** is shared across Claude and Claude Code, and is
  driven by "the length and complexity of your conversations, the features you
  use, which Claude model you're chatting with, and the effort level you've
  selected"
  ([How usage and length limits work](https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work),
  [Models, usage, and limits in Claude Code](https://support.claude.com/en/articles/14552983-models-usage-and-limits-in-claude-code)).
  (Note "effort level" is called out explicitly — consistent with the
  effort-fragmentation point above.)
- **The gap:** none of the public subscription docs state *whether or at what
  weight `cache_read` counts toward the Pro/Max cap.* I could not find an
  authoritative source either way. This is the pivotal unknown, and it flips the
  conclusion, so I'm not going to assert a number.

### Why the unknown flips the conclusion

- **If the subscription meter mirrors the API** (cache reads ~0.1× or excluded):
  then reading cached context is cheap/free, and the winning move is to **maximize
  cache hits** — reuse the static prefix across sessions, keep sessions warm,
  batch related work. In this world forking's core trick (turn a fresh
  ingestion into a cache read) is a *real* win, and the only downside is the
  bloated-prefix-on-*miss* penalty.
- **If the meter counts cache reads at (or near) full weight:** then `cache_read`
  volume dominates (Finding 2: it's 36× the counted total), and the winning move
  is the opposite — keep the working context *small* and turns *short*, and a
  bloated inherited prefix is actively harmful because it's re-read on every step.

**The one move that wins under both branches** is reducing *fresh ingestion* — the
uncached, new tokens — which is what actually grows the context that then gets
re-read. That points at the free wins below regardless of how the meter works.
The metering answer only decides how attractive *forking* is; measure it against
your real usage dashboard before committing to a warm-session pool.

### Correcting the free-wins mechanism

An earlier draft said the free wins "reduce `cache_read` volume" — that's wrong,
and you caught it. More precisely:

- **`--exclude-dynamic-system-prompt-sections`** doesn't reduce reads — it *raises
  the cache-hit rate* on the system prefix by removing the volatile bits
  (cwd/env/git-status) that would otherwise change and force a fresh
  `cache_creation`. It converts creation → read (cheap under either metering
  branch) and, crucially, makes the static prefix **byte-identical across
  sessions** so they can share one cache entry (see next section).
- **A tighter [`CLAUDE.md`](../CLAUDE.md)** is the one that reduces *volume*: less exploratory
  file-reading means a smaller working context, so fewer tokens are both
  ingested *and* re-read on every subsequent step.

## You don't need to fork to share the static prefix

A key realization (raised in review): the prompt cache is **not scoped to a
session** — it's keyed on the rendered prefix bytes + model, org-wide. So if two
*different* tasks render a byte-identical prefix, the second automatically reads
the entry the first wrote, no fork involved. This is exactly what
`--exclude-dynamic-system-prompt-sections` is *for* — its documented purpose is to
"improve cross-user prompt-cache reuse" (`claude --help`). With the container
already pinning cwd/env/`HOME` and [`CLAUDE.md`](../CLAUDE.md) identical across tasks, the
**tools + system + [`CLAUDE.md`](../CLAUDE.md) tier is shared across sessions for free**, within
TTL and same (model, effort).

That narrows what forking uniquely buys to **one thing: sharing the exploration
*message history*** (the file-read tool results), which lives in the messages
tier, not the system prefix. And that is precisely the perishable, per-(model,
effort), bloat-prone part. So the human's instinct is right: the cheap,
robust sharing (static prefix) happens automatically once the prefix is stable;
forking only adds the fragile sharing, for a marginal and metering-dependent gain.

## The highest-value version of "pre-warm" is already in your workflow

You noted tasks *do* sometimes cluster, and that you can keep a draft open longer
and pile related feedback into it. **That batching is the best form of this
idea** — and it beats cross-task forking on every axis that matters for
subscription usage:

- One task = **one continuous session**, so the cache stays hot turn-to-turn (each
  turn re-reads the prior prefix inside the TTL) with no keepalive, no fork
  machinery, and a byte-exact prefix (same model, same effort, same session).
- The repo is explored **once** for the whole batch instead of once per task, so
  the shared exploration's `cache_creation` is paid a single time — the exact
  saving forking chases, but without the perishable warm artifact or the
  bloated-prefix-on-miss risk.
- It's a workflow habit, not orchestrator state: nothing new to build, monitor, or
  invalidate.

So the "keep a warm session and fork it" instinct is right; the cheapest
implementation is *"land related work in one session"* rather than a separate
pre-warmed pool.

## Recommendation

1. **Take the free wins first:** add `--exclude-dynamic-system-prompt-sections`
   (`orchestrator.js:1349`) to raise the cache-hit rate on the static prefix and
   unlock cross-session sharing, and keep [`CLAUDE.md`](../CLAUDE.md) sharp to cut fresh
   ingestion. Both help under either metering branch, with near-zero risk. Measure
   usage before/after over a batch of tasks.
2. **Prefer batching related feedback into one session/draft** over building a
   pre-warmed pool. Same caching benefit, no new state.
3. **Do not build per-area routed warm sessions.** One repo = one area; a router
   adds consumption to the very budget we're trying to stretch.
4. **Treat single warm-session forking as an evidence-gated experiment.** You said
   the overhead is acceptable *if it's net-positive* — agreed, so the only real
   question is the sign. Prototype it only after the free wins, only for the
   clustering regime, and measure weighted consumption (including `cache_read`),
   not `tokens_used`, because that's the metric your subscription cares about and
   it's the one forking can quietly make worse.

## Open questions for the human

- **How does your subscription meter weight `cache_read`?** This is the pivotal
  unknown and I couldn't source it. If ~0.1× / excluded (API-like), the lever is
  *maximize cache hits* (cross-session prefix sharing, warm/batched sessions) and
  forking is genuinely attractive. If it's counted at/near full weight, the lever
  is *shrink the context* and forking's bloated prefix hurts. Worth a quick check
  against your actual usage dashboard before committing to a warm-session pool.
- For the batching path: is it worth a small UI nudge (e.g. surfacing "add this to
  the open draft?" when a new request looks related to a recent one) to make the
  cheap win the default, rather than relying on remembering to do it?
