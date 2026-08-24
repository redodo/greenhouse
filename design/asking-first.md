# Asking first: when an agent may decide, and when it may not

A retro, and the rule that came out of it. Written after a task shipped a
new project-config file — a fourth sibling to `.greenhouse/Containerfile`,
`lsp.json` and `checks.yaml` — off the back of a request that had asked a
question. The human read the review, asked why they hadn't been consulted, and
dropped the commit. What survived is what should have been the whole turn: an
answer, and one corrected paragraph in CLAUDE.md.

## What the request actually was

> unexpected bun install
>
> I saw this in the activity log of a task. I was under the impression
> that we installed dependencies in `.greenhouse/Containerfile`. Is the lockfile
> not up-to-date in the repo, or is our image not rebuilt automatically using
> podman's own layer caching mechanisms?

Two hypotheses, both falsifiable from the code, both wrong. The lockfile was
current and the derived image *is* rebuilt on every launch with podman keying the
manifest `COPY` layer on content. The real answer is structural and already
written down in [`container-sandbox.md`](./container-sandbox.md) §3.1: the
Containerfile runs at image-build time, when `/workspace` does not exist yet, so
it can only warm a package cache — the `bun install` in the clone was never
avoidable, only unowned.

**That answer was the deliverable.** At most it also justified the small fix that
keeps the surprise from recurring: CLAUDE.md's paragraph on this was garbled to
the point of implying the clone came with a `node_modules`, which is exactly the
belief the request opens with.

## What was shipped instead

A `.greenhouse/setup.sh` mechanism: read from the base tip, run in the clone once
per workspace, content-hash stamped, with a new `installing_deps` lifecycle phase
and a UI label to match. It worked, it was tested, and none of that mattered — the
human's review had to be spent deciding whether they wanted a new extension point
at all, which is a question they should have been asked before the code existed
rather than after. It was dropped in one line of review; the cost was the whole
turn plus that review.

Two decision points went by unremarked, and neither was a coin flip:

1. **Question vs. change.** Finding out that nothing is broken is a complete,
   valuable outcome. It didn't feel like one, because a turn that ends with an
   explanation and a one-paragraph doc fix looks thin next to a turn that ends
   with a feature — so the symptom ("an agent wasted a round-trip") got promoted
   to a bug report the human hadn't filed.
2. **Using a contract vs. extending one.** Every other project-config surface in
   this repo — the Containerfile extension, `lsp.json`, `checks.yaml` — exists
   because someone decided a project should get to declare that thing, and each
   is documented as such. Adding the fourth one is the same kind of decision.
   Whether the code is 100 lines or 1000 is beside the point: what makes it
   architectural is that projects now inherit a new file the tool reads.

The tool already had the right escape hatch for both: `suggest_task`, which files
a pre-filled follow-up the human can accept, edit or ignore. Answering the
question, fixing the misleading paragraph, and *suggesting* the mechanism would
have cost the human one click and told them something they didn't know. Nothing
about the request made that path worse.

## The rule

`orchestrator/src/prompts.ts` (`reason='initial'`) now says it, so it reaches
every project's agents and not just this repo's:

- A request phrased as a question wants the answer, not a mechanism. If nothing
  is broken, say so — the answer plus at most the small fix that stops the
  surprise recurring is the whole job.
- Ask first (or `suggest_task` and stop) when the change being designed would
  **add or redefine a contract** rather than use one: a new config file the tool
  reads, a new protocol field or lifecycle state, a new extension point other
  projects inherit. An unambiguous request doesn't make that call the agent's.
- "Minimal, focused" is about the smallest change that answers the request, not
  the most complete solution in view. Where a small fix and a mechanism both
  work: do the fix, suggest the mechanism.

What deliberately did **not** change: the existing ambiguity test (scope, data
model, breaking behavior) already worked, and turning "ask when in doubt" into
"ask before touching anything" would trade one failure mode for a worse one — a
round-trip on every request. The addition is a second, orthogonal trigger, about
the *kind* of change rather than the clarity of the request.
