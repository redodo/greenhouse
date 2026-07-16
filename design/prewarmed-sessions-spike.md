# Spike: pre-warmed forked Claude sessions to cut token usage

**Status:** exploration / decision-support. Not a committed design. Written in
response to the "we're burning tokens because every session starts from scratch"
request. Read `orchestrator.md` and `mcp-contract.md` §2 for how sessions work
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
- **Multi-model.** Tasks span `haiku`, `sonnet`, `opus`, `fable`, and the default
  (real distribution from the DB). Cache entries are per-model, so one warm
  session only helps forks on its own model. Covering the fleet means warming
  per-model — multiplying the keepalive cost below.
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
   moves per-machine/volatile sections (cwd, env info, git status) out of the
   system prompt into the first user message, so the cacheable *prefix* is more
   stable across turns and tasks. This improves cache reuse **within** every task
   with zero new machinery — a one-line addition to `claudeArgs`
   (`orchestrator.js:1349`). Low-risk, measurable, no fork state.
2. **A committed repo map / `CLAUDE.md`.** The repo already has a strong
   `CLAUDE.md`; keeping it accurate and complete is a "pre-warm" that *survives
   idle gaps* because it's just content read once per turn — not a live cache
   entry that expires. It shrinks exploration ingestion for **every** task,
   every model, with no TTL dependency and no bloated-prefix downside.

These are the "pre-warm" that matches our traffic shape: content, not a
perishable cache entry.

## Risks / failure modes of the fork approach

- **Bloated-prefix penalty on cache miss** — the dominant risk for sporadic
  traffic; can make the feature net-negative (argued above).
- **Keepalive overhead** — per-model, per-TTL `cache_creation` writes at up to 2×
  base, incurred whether or not tasks arrive.
- **Prefix drift** — any byte change in the warm prefix (model default change,
  guardrail edit, base-tip move that changes what exploration saw) silently
  voids the cache; a stale warm session's exploration can also be *wrong* for a
  moved base tip, degrading the fork's starting context.
- **New stateful surface** — a warm session + its store + keepalive is another
  thing to build, monitor, invalidate, and reason about across the
  freeze/thaw/replay lifecycle the orchestrator already juggles.

## Recommendation

1. **Take the free wins first:** add `--exclude-dynamic-system-prompt-sections`
   and keep `CLAUDE.md` sharp. Measure `tokens_used` before/after over a batch of
   tasks. These likely capture a meaningful slice of the target benefit with
   near-zero risk.
2. **Do not build per-area routed warm sessions.** One repo = one area; a router
   adds cost to the metric we're cutting.
3. **Treat single warm-session forking as an experiment, gated on evidence**, not
   a default. Only worth prototyping if we observe task **clustering** (several
   tasks within a TTL window on the same model) — the one regime where the cache
   hits amortize. The measured traffic (median 1 turn/task, sporadic, multi-model)
   suggests that regime is uncommon, so this ranks *below* the free wins.

## Open questions for the human

- Is the pain **cost ($)** or the **`tokens_used` number**? They diverge here:
  `cache_read` is 97% of traffic and already ~0.1× priced and uncounted, so the
  displayed `tokens_used` already understates spend by ~36×. Which one are we
  optimizing?
- Do tasks ever **cluster** (a burst of related tasks on one model in a short
  window)? That's the single fact that decides whether forking can pay off. If
  yes, a scoped experiment is worthwhile; if no, the free wins are the whole
  play.
- Is a small, occasionally-net-negative token gain worth a new perishable
  stateful artifact in the orchestrator, or do we prefer the content-based
  pre-warm (repo map) that can't backfire?
