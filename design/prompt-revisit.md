# The prompt revisit: one objective, facts over rules, one copy of the mechanics

An audit of the instructions Greenhouse hands its agents
ended with a claim: most of the turn prompt is patches. A rule would get added
where an agent had misbehaved, written as a prohibition rather than as the fact
the agent had been missing, and nothing ever retired one. Of the fifty commits
that had touched the prompt, two removed a clause that had stopped earning its
place. The audit predicted that stating the objective, the costs and the
authority boundary once would let much of the remaining text stand on its own or
disappear. This document records the rewrite that tested that claim, and what
it measured.

## What the turn prompt now says first

Two paragraphs were added at the top of the standing block
(`orchestrator/prompts/subprompts/objective.njk`), and everything after them was
rewritten to lean on them instead of re-arguing them.

The first states the objective and the costs. Every instruction in the prompt
serves one goal: spend the human's time and attention well, over the life of
their codebase rather than just this request. The costs are stated as facts
because the agent cannot observe any of them from inside its container: a
clarifying round trip parks the work for hours, review takes attention per file
touched, a defect caught costs a further round trip and a defect missed lives in
the codebase. It ends with the rule that makes the rest smaller: where an
instruction states its reason, the reason is the rule.

The second is the authority boundary, which no cost argument crosses: extending
a contract rather than using one (a config file, a protocol field, a lifecycle
state, an extension point), integrating into the human's repository, and
settling review threads are the human's decisions at any price. This is the
single home of the contract-extension list; the "ask first" step in
`reasons/initial.njk` now points back at it instead of carrying its own copy.
The triggers that step carries (a request that is really a question, a change
that would extend a contract) are unchanged; [`asking-first.md`](./asking-first.md)
is still their retro.

## Facts carrying rules

The audit's two example clauses read, before: "Never rasterize an SVG you
already have" and "Don't attach it as well". Both are now stated the way the
audit suggested, fact first: an SVG renders directly in the review and stays
sharp when the human zooms, so a rasterized copy of one is strictly worse; the
human already has the real widget in the comment, so a screenshot of it beside
it is a dead image inviting a click. The artifact paragraph itself became a
ladder (change kind, artifact kind) instead of one 890-word block, and the
mechanics of attaching each kind moved out of the prompt entirely, which is the
next section.

Alongside this, two things the audit found missing were added. Work turns now
ask for verification (`subprompts/verification.njk`): run whichever of the
project's own checks the change could plausibly break before submitting, and
say plainly what could not be verified. Before, the word "test" appeared once
in a work turn, in a sentence about Docker, and only the rebase turn asked for
anything to be run. And each turn's reply instruction now states that reply's
job (open the review; say what moved since the human last looked; say whether
the rebase was clean) instead of a sentence count. The audit measured the old
"1 to 3 sentences" cap producing 85-word medians by sentence inflation; a size
number invites compliance with the number, so none of the new instructions
carries one.

## One copy of the attachment mechanics

The MCP tool list repeated a 529-word note about attachments in six free-text
field descriptions, 70% of the whole list. The note is now stated once, on
`submit_for_review`'s `reply` (the field artifacts most often land in), and the
other five fields carry a one-sentence pointer at it. The whole `TOOLS` array
reaches the model in a single `tools/list` reply, so the cross-reference is
readable at the same moment as the field that carries it. The descriptions of
`ask_human` and `suggest_task` were also rebalanced: the audit found 18 words
on the tool that ends a turn against 145 on the free one, and agents filing
suggestions eagerly; `ask_human` now says when it is the right call and
`suggest_task` says what it is not (a place to set down part of the request, or
to dodge a decision the request needs).

The display facts the note states (the widget's 828px box, the height clamp,
the size ceilings) are declared independently in the in-container server, the
host's `attachments.ts` and the renderer's `WidgetCard.tsx`, with nothing
holding them together; `orchestrator/test/display-facts.test.ts` now parses all
three, plus the conversation column's stylesheet, and fails naming the two
sides the moment one moves alone.

## Measured

Rendered with this repo's own settings, per turn, words before and after:

| Turn | Before | After |
|---|---|---|
| `initial` | 2,687 | 2,637 |
| `review_batch` | 2,539 | 2,499 |
| `clarify_answers` | 2,350 | 2,300 |
| `rebase` | 2,358 | 2,308 |

Roughly 540 words of the old text stopped earning their place, and nearly all
of the room went back out: to the objective (~230 words) and verification
(~115 words) paragraphs, and to about 150 words of nuance the first review of
this very change asked for (the stop-scope of the authority boundary, widgets
as parameter panels, where words belong versus a linked doc). That is the
accumulation mechanism the audit described, observed on the rewrite that was
meant to counter it; the difference is supposed to be that what came back is
facts and purpose statements rather than numeric caps and bare prohibitions.
The tool list is where the raw size moved: from 4,547 words (29,161 chars) to
2,193 (15,563), paid once per session instead of the note six times.

What this does not measure is behaviour. The audit said the same of itself: no
clause was ever removed with its effect observed, and that is still true here.
The wording changes are argued from the audit's findings, not from a
counterfactual. The two levers the audit rated above rewording were left
untouched on purpose: the tool contract (which tools are terminal is a protocol
decision, not a prompt one), and the missing feedback loop. An agent still
cannot see its reply, its comments or a linked doc as the human sees them; the
widget's screenshot-your-bundle check is still the only place it sees its own
output. Every display fact remaining in the tool note is a substitute for that
loop, and retiring them means building it, which is its own request.

## Follow-up: the reply is not a report

The human running this install then reported the opposite failure of the one the
verification paragraph fixed. Agents were verifying, and then narrating: a reply
would recount the diff hunk by hunk and list every command it had run with what
each one reported. Both are already available to the reader, the first in the
diff itself and the second in the trust the human extends to the agent and to
the project's CI, so the reply spent attention on what the reader had assumed
anyway.

Three edits, on 2026-08-27, redirect that. `subprompts/verification.njk` gained
a second half: leave the checks that passed out of the reply, because silence
about verification reads as "it was verified", and write down instead what could
not be verified, why not, and what would settle it. `reasons/initial.njk`'s step
3 says not to walk the human through the change file by file, since the diff is
in front of them. Those two take text out of the reply, so
`subprompts/commit-history.njk` names where the explanation goes instead: each
commit's message gets a body giving the reason for the change and what the diff
cannot show, which the human reads in the review beside that commit's own diff.
The four work turns grew by 129 words each, and `initial` by 168.

This inherits the earlier section's caveat about behaviour: the wording is argued
from what the human observed in the replies, and nothing here measures the
replies written after it.
