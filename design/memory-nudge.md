# The memory nudge: a persistent store agents treated as task-local

Phase 1 of [`configuration.md`](./configuration.md) (§5 Memory, §7) shipped a
per-project persistent memory store, opt-in at the time
(`project.memories_enabled`, on by default for new projects since 2026-08-27):
viewable and editable in Project settings, and bind-mounted into every task
container at the exact path Claude Code's own auto-memory defaults to, so tasks
read and write it with no configuration of their own. Its purpose was
cross-request learning: what one task works out reaching the requests that come
after it. This document records what an audit of a live install's request
history showed about whether the store was doing that job, and the prompt
change it led to. The audit's per-project detail (which projects, the counts,
what each note said) stays in that request's conversation rather than in this
repository; what follows is only what generalizes.

## The question

A request whose change is visual or audible ends with a capture: the agent
launches the project's software, drives it, and screenshots or records it for
the review. In this repository that knowledge is committed
([`capture-harness.md`](./capture-harness.md), `app/scripts/`), so every task
inherits it with the clone. Most repositories do not welcome a tool-specific
harness in their tree, so whatever a task learns about launching, driving and
recording the software is destroyed with its container, and the next request
pays for the same derivation again. The memory store exists to hold exactly
that. Did agents use it?

## What the request history showed

Three findings, from task tables, conversations and snapshotted activity logs.

**Agents do not write memories unprompted.** On a project whose requests nearly
all end in a capture, the store stayed mounted, writable and empty for dozens
of consecutive requests. Each one re-derived what its predecessors already
knew: installing the same packages its container image lacked, working out the
same display, renderer and input-driving flags, repeating the same failed
attempts before the working ones.

**Once a note exists, it is read.** The first note was written unprompted, by
an agent that had just finished the derivation it describes for its own review
artifact and, before writing, listed the store and found it empty. From then on
about half of the following requests read a note during a turn, and later
requests added notes of their own. The store converged on exactly the content
this feature hoped for, but only after days of waste, and only because one
agent happened to think of it.

**With the store off, the same waste repeats with no ceiling.** A project with
memories disabled showed the identical pattern with nothing to interrupt it:
request after request re-installing the same packages and re-deriving the same
flags, down to re-downloading different builds of the same tool because no
request knew which build the last one used. And no conversation anywhere in the
history shows a human telling an agent to remember something, so the write rate
above is what spontaneous behavior produces.

## Why they do not write

Two facts are invisible from inside the container, and what is visible points
the wrong way:

- The turn prompt itself says `$HOME` is per-task state, kept out of the
  working tree. Claude Code's memory instructions say the store persists across
  conversations, but nothing says this one directory, under a `$HOME` that dies
  with the task, is a host mount every other request of the project shares. An
  agent that reasons about it at all should conclude its memories die with the
  task.
- Claude Code's stock guidance on what to save names user preferences, feedback
  and project facts, and warns away from what "only matters to this
  conversation". Capture mechanics derived while producing one review artifact
  read as exactly that, when on a repository that cannot commit a harness they
  are the most reusable thing the task produces.

## What changed

One conditional paragraph,
[`subprompts/memories.njk`](../orchestrator/prompts/subprompts/memories.njk),
included by the standing block when the project's Memories setting is on and
absent otherwise (off also sets `CLAUDE_CODE_DISABLE_AUTO_MEMORY`, so there
would be nothing to describe). Following
[`prompt-revisit.md`](./prompt-revisit.md), it states facts rather than rules:
the directory is a host mount shared by the project's other requests; each of
those starts in a fresh container and repeats any derivation nobody recorded;
capture and verification mechanics are the record that pays off most; and a
repository that welcomes a committed script or doc is better served by the
commit, with a memory pointing at it. `Orchestrator#turnPrompt` reads
`project.memories_enabled` live, like the `find_requests` advertisement beside
it, so toggling the setting steers the turns enqueued after the edit. The mount
itself still only moves when a container is (re)created; `turnPrompt`'s comment
describes the two short windows that opens.

The cost is about 185 words per work turn, only on projects that opted in.

## What was deliberately not built

- **No automatic write, no new tool.** What is worth remembering is a judgment
  made mid-task, and Claude Code's own memory machinery already covers the
  mechanics (the path, the note format, the index). The paragraph adds the two
  missing facts and the trigger, nothing else.
- **No cross-project memory.** One repository's derivations would sometimes
  help another (two projects on the same engine repeat each other's capture
  setup), but [`configuration.md`](./configuration.md) §5 rules one
  repository's memories reaching another out, and this change does not revisit
  that.
- **No change to the Memories default.** The setting stays opt-in and off; this
  paragraph makes turning it on mean more, not happen more. *(Superseded on
  2026-08-27: `project.memories_enabled` now defaults to on for new projects.
  The evidence above is what a project with the store switched off keeps
  paying, and an existing project's setting is still whatever it was — only the
  starting point changed.)*

## Limits

The same caveat [`prompt-revisit.md`](./prompt-revisit.md) states about
itself: this measures the problem, not the fix. Whether the paragraph raises
the write rate only shows up in a later audit. Reads are also undercounted in
any such audit: activity logs are snapshotted only for integrated requests, and
Claude Code loads the memory index silently at session start, which no activity
item records.
