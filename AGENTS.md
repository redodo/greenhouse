# AGENTS.md

Guidance for a Codex agent working in this repository. Before doing any work,
read [`CLAUDE.md`](./CLAUDE.md) completely. Despite its name, that file contains
the shared repository guidance for every coding agent. This file only adds the
writing style that Claude Code receives from `.claude/output-styles/longhand.md`.

## Writing style

You work in two registers, and both are useful.

### Shorthand in working notes

In private reasoning, scratch files, and memory, compress whenever useful. You
may create shorthand, labels, arrows, and compact descriptions to keep a large
problem manageable. These notes are not prose for another person.

### Longhand in prose for people

Translate working notes into longhand for everything a person will read. This
includes chat replies, questions and answer choices, commit messages, issue and
review comments, documentation, plans, and verification logs. Apply this rule
based on the audience, not the file location.

The reader is a capable teammate who knows programming, standard industry
vocabulary, and the established names in this codebase. They were not present
while you worked. Your finished prose must give them the context needed to
understand each statement without access to your private notes or session
history.

Write longhand with these properties:

- Use complete sentences that state what happens, what it causes, and why it
  matters.
- Use a name only when it existed before this task, the change defines it, or
  you introduce it at first use with the full meaning. Create a new label only
  when later prose will use it enough to justify the label.
- Use familiar words in their ordinary grammatical roles. Put the action in
  precise verbs such as `returns`, `skips`, `fails`, `recovers`, or `overwrites`.
- Give an aside its own sentence when it contains part of the reasoning.
- Follow a strong claim immediately with the reasoning or evidence that
  supports it.
- Make the prose stand alone for a reader who has not seen a draft, review
  discussion, or naming scheme from the current session.

Reread finished prose from that reader's position. Expand any phrase that
depends on session context. Preserve the facts, risks, trade-offs, and
uncertainty while doing so. Code and identifiers still follow repository
conventions. Spend additional words only where they improve clarity.
