# Messaging an agent that is already working

The reply box under a request stays open while the agent works, and what it
sends then is neither an answer to a question nor a review reply: the agent did
not ask for it. This document says how that message reaches the agent, what was
measured about Claude Code's own handling of it, and which parts of the turn
machinery had to change to use that handling.

![How a message sent mid-turn reaches the agent](./intermediate-message-delivery.svg)

## 1. The three deliveries

`ConversationComposer` in `update` mode renders two buttons, and both call
`Orchestrator#sendMessage` (`orchestrator/src/orchestrator.ts`). Both append
the message to the conversation immediately. What differs is how it gets to the
agent, and there are three answers:

* **Injected** is what **Send** does whenever a turn is really streaming in a
  live process (`ClaudeSession#turnInFlight`). The message, wrapped in
  `orchestrator/prompts/injected_message.njk`, is written to that session's
  stdin while the turn is still running. Claude Code hands it to the agent at
  the next tool result. No turn of its own is enqueued, and nothing stops.
* **Queued** is the fallback when there is nothing to inject into: the container
  is still building, the task is queued or blocked, or the orchestrator
  restarted since the session was spawned, so no live process exists. The
  message becomes a turn with `reason='human_message'`, rendered from
  `prompts/reasons/human_message.njk`, which the scheduler starts when it can.
* **Interrupt & send** ends the running turn first, by writing a
  control-protocol interrupt (`{type:"control_request",request:{subtype:
  "interrupt"}}`) to the session's stdin and arming a SIGKILL backstop 5 seconds
  later (`TERMINAL_SIGNAL_GRACE_MS`), then delivers the message as a queued
  turn. The process survives the interrupt, so that turn reuses the warm
  session. The button only appears while a turn is streaming, and the prompt
  tells the agent its previous turn stopped wherever it happened to be and that
  nothing was rolled back.

## 2. What Claude Code does with a message written mid-turn

The injected delivery depends on behaviour of the CLI that is not documented, so
it was measured. Four runs against **claude 2.1.247** (model `haiku` to keep
them cheap; what is under test belongs to the CLI, not to the model), driving
the process exactly the way `ClaudeSession` does:

| Run | Turn 1 asked for | Second message written at | What happened |
| --- | --- | --- | --- |
| 1 | two `sleep 15` Bash calls, then reply `ALPHA` | 12.0s, during the first sleep | Delivered when the first tool result came back at 18.1s. The agent skipped the second sleep and replied `BRAVO`. **One** `result` event for the whole thing, at 19.5s, `num_turns=2`. |
| 2 | a 500-word essay, no tools | 12.0s, one second after turn 1's `result` | Ordinary next turn: its own `system`/`init`, its own `result`. |
| 3 | a 500-word essay, no tools | 3.0s, while the essay was being generated | Nothing happened until turn 1's `result` at 11.1s. The message then ran as a turn of its own, announced by a `system`/`init` at that same tenth of a second, and produced its own `result`. |
| 4 | `sleep 10`, `echo one`, `echo two`, then reply `ALPHA` | 5.0s, during the sleep | Delivered at the first tool result (13.0s); the agent ran the remaining two Bash calls and answered both prompts in one reply. No `user` event for the injected text appears anywhere in the output stream. |

Three facts come out of that, and the implementation uses all three:

1. A message written to a busy session **is** delivered, at the next tool
   result, without an interrupt and without ending the turn. Run 4 shows the
   agent continuing with its remaining tool calls afterwards, which is the
   normal case here: turns in this app make many tool calls, so the wait is
   usually seconds.
2. If the agent makes **no** further tool call, the same write waits for the
   turn's `result` and then runs as a turn of its own, which the CLI announces
   with a fresh `system`/`init` event (0.1s after the result in runs 2 and 3).
3. There is **no** event marking the first case. The injected text is never
   echoed back on the output stream, so "the agent has read it" is not directly
   observable.

## 3. What that costs the turn model

A turn is one stream-json user message ending at the one `result` event it
produces, and the turn row, the per-turn cost delta, the activity grouping and
the freed concurrency slot are all keyed to that result. Fact 2 above means an
injected message sometimes produces a second `result`, and fact 3 means the
orchestrator cannot know in advance which of the two it is getting. Three small
mechanisms in `ClaudeSession` close that gap:

* **The follow-on wait.** When a turn with an injected message ends cleanly, the
  turn is not resolved for a further `FOLLOW_ON_GRACE_MS` (3 seconds, against a
  measured 0.1s). If a `system`/`init` or `assistant` event arrives in that
  window, the CLI has started a turn of its own for the message: it is adopted
  into the running turn, which stays open until the next `result`. If nothing
  arrives, the message was read inside the turn and the turn ends. Either way
  one turn row covers both prompts, exactly as it already does for the extra
  prompt a nudge sends.
* **No terminal end while a message is pending.** `scheduleTurnEnd` is what
  `applySignal` uses to interrupt a turn that does not stop after its terminal
  tool call. It returns without arming anything while an injected message has
  not been accounted for, because the tool result that message is delivered with may
  be the terminal tool's own: ending the turn there would cut the agent off
  part-way through reading it. The agent answers the message and ends the turn
  with a terminal call of its own, which arms the end normally.
* **Redelivery of what was never read.** If the process dies, or the turn ends
  on an error result, the outcome hands back the text of any injected message
  whose delivery was not confirmed, and `runTurn` enqueues each as an ordinary
  `human_message` turn. A message is never lost with the session that held it.

Two smaller consequences are worth knowing. An injected message is stored with
no `turn_id`, unlike an interrupting one: the turn it went into keeps running
and ends with a message of its own, and that is what claims the turn's activity
in the timeline. And the cost of both prompts lands on the one turn, which is
the same accounting a nudged turn gets.

## 4. Losing the race with the agent

The one case injection cannot serve is the human pressing Send in the moment the
agent hands the request back. `sendMessage` now refuses a request that has
reached `AWAITING_REVIEW` or `CLARIFYING` (`HANDED_BACK_MESSAGE`), because the
message the human wrote is now a review reply or an answer to the agent's
questions, which are different composers and different turns.
`ConversationComposer` matches on that error, keeps the text and the attachments
exactly where they are, and says what happened under the box; the pane is about
to re-render as the composer the message actually belongs in.
