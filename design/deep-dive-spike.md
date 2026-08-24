# Spike: deep dives that outlive the sheet, and stop riding the work session

**Status:** exploration / decision-support. Not a committed design. Written in
response to the "two things I don't like about deep dives" request. Read
[`review-view.md`](./review-view.md) §7 (the side-question data model) and
[`side-sheets.md`](./side-sheets.md) (the stack the chat opens on) first; this
doc builds on both, and proposes changing one thing each of them documents.

Two of the three moving parts below are **contract changes** (a new field on
`answer_side_question`, and a new read-only tool), which per
[`asking-first.md`](./asking-first.md) are yours to approve rather than mine to
take. That is what this document is for: the shape, the measurements, the costs
and the open questions, with nothing implemented yet.

## The two complaints

1. A deep dive is thrown away when the sheet closes.
2. A deep dive occupies the same container as the main agent, and (the real
   worry, as stated) the same *context*.

Plus the sketch of a fix for (1): store the conversation, put a link on the
timeline, summarise several dives into one clickable "you deep-dived into the
code X times" that expands a box below, and give each dive a **title** that the
agent suggests in its first reply.

---

## 1. What is true today, measured

### 1.1 Nothing is thrown away. The way back is.

A dive is already persisted forever. `side_question` and `side_message` rows are
written on the first send and deleted only when the whole task is
(`orchestrator.ts`'s `deleteTask`). Closing the sheet loses no data at all.

What is missing is a **path back to it**:

- `DeepDiveSheet.tsx` loads every question on the task (`listSideQuestions`) and
  then picks the one whose `(file, start_line, end_line)` matches the selection
  you just made, exactly. No match, no chat.
- Nothing else in the app calls `listSideQuestions`. It reaches the renderer
  through `preload/index.ts` and is consumed in exactly one component.
- The anchor is deliberately **never migrated** when head moves
  ([`review-view.md`](./review-view.md) §7), so once the agent commits again,
  re-selecting "the same code" can land on different line numbers and open a
  blank chat instead.

So the first complaint is real but the diagnosis moves: the conversation is
stored, it is just **unlisted**. Step 1 is a way to find it, not a way to keep
it. That makes step 1 much smaller than it looks.

### 1.2 A dive runs in the task's own warm session

One task is one container, one long-lived `claude -p --input-format stream-json`
process, `podman pause`d between turns to keep the prompt cache warm
(`ClaudeSession`). A `side_question` turn is one more user message written to
that same stdin. Three consequences follow, and they are the second complaint:

- the dive **inherits everything the work agent knows** (this is the feature,
  and worth keeping as an option);
- everything the dive says and reads **stays in the work agent's context**
  permanently;
- the dive **pays whatever the shared session's cache state costs** at the
  moment you ask, and that session is 100K to 600K tokens of work context.

### 1.3 What that costs: the gap decides, not the question

Every side-question turn in the live runtime data (`/context/.greenhouse`, 337
tasks, 4 dive chats across 3 tasks, 7 dive turns), ordered by how long the task
sat idle before the question was asked:

| gap since the previous turn | `cache_creation` | `cache_read` | recorded cost | task |
| ---: | ---: | ---: | ---: | --- |
| 0.5 min | 1,946 | 228,782 | $0.15 | scroll shadow |
| 1.4 min | 1,852 | 224,961 | $0.08 | scroll shadow |
| 2.0 min | 1,503 | 221,539 | $0.14 | scroll shadow |
| 2.6 min | 2,326 | 1,064,803 | $0.58 | lsp handholding |
| **7.8 min** | **187,094** | 141,504 | **$1.96** | scroll shadow |
| **381 min** | **314,562** | 344,484 | **$3.33** | lsp handholding |
| **3,679 min** | **644,169** | 1,804,896 | **$4.49** | private pypi installs |

The step sits exactly where a prompt-cache TTL does. Ask a follow-up while you
are still reading and it costs a rounding error; come back after coffee and the
same size of question re-creates the **entire work session** first. Three of
seven dive turns account for $9.78 of the $10.73 those dives cost in total.

This is the sharpest argument for complaint 2, and it is not the one the request
makes: the expensive thing about a dive today is not the dive, it is that the
dive is charged for re-caching a work context it barely uses.

### 1.4 And what a dive leaves behind

From `scroll shadow`'s retained turn streams (the session context length carried
on each top-level assistant message):

| after | session context |
| --- | ---: |
| the initial work turn | 107,902 |
| dive 1 | 110,314 |
| dive 2 | 111,817 |
| dive 3 | 113,669 |
| dive 4 | 115,615 |

**+7,713 tokens, +7.1%**, carried by every work turn that follows. Small on one
request. Unbounded in principle: a dive is the only turn kind with no lifecycle
limit on how many can happen, so "the human asked 30 questions while reviewing"
is a context budget nobody agreed to spend.

---

## 2. Complaint 1: a dive you can find again

### 2.1 The title (contract change)

`answer_side_question` gains an **optional `title`**, honored on the first answer
of a chat and ignored afterwards:

```jsonc
{
  "question_id": "string",
  "answer": "string",
  "title": "string?"     // NEW: 3-6 words naming what this dive is about.
                         //   Only read on the first answer of a chat.
}
```

Stored as a new `side_question.title` column. Rendered in three places: the
sheet header (in place of the fixed "Agent deep dive" text, with the
`path:lines` staying where it is), the timeline box of §2.2, and anywhere a dive
is named to the main agent (§4).

A fallback matters as much as the field: the first line of the human's opening
question, trimmed to ~60 characters. That covers the four dives already in the
database, an agent that omits the field, and a chat whose first answer has not
landed yet, so no surface ever has to render an untitled row.

### 2.2 The timeline entry, derived rather than stored

`RequestDetail.tsx` already builds its timeline by merging two sources and
sorting by timestamp: `message` rows, and per-turn activity read from
`activity.jsonl`. Deep dives can join as a **third source**, read from the
`listSideQuestions` command that already exists.

That is worth doing deliberately, because the alternative (writing a `message`
row of a new `commits`-style kind when a dive is answered) costs a signal-time
write, a new message kind in the schema, a migration for the dives already
stored, and a second copy of the truth. Deriving costs one fetch the pane
already knows how to do, and picks up old dives for free.

Grouping, which is the "be conscious about space usage" requirement: consecutive
dives collapse into one entry, where consecutive means **no other timeline entry
falls between them**. That is what makes a run a run, and it means a reviewer
who asks six questions in one sitting gets one line, while a dive asked between
two review rounds keeps its own place in the order things happened.

```
◇  You deep-dived into the code 3 times          14:32
   ├ Why the scroll listener is passive           app/src/renderer/src/scroll-shadow.ts:48
   ├ Where the shadow opacity is clamped          app/src/renderer/src/scroll-shadow.ts:71-78
   └ What ResizeObserver costs here               app/src/renderer/src/scroll-shadow.ts:50
```

Collapsed to the header line by default, expanding on click into the box below,
which is exactly `CommitsAction`'s existing auto-rebase behaviour (a count
button, `aria-expanded`, a list underneath) rather than a new interaction.

![Proposed timeline entry for deep dives: a single collapsed line summarising a run of dives, expanding into a box that lists each dive's title and the code it was anchored to](./deep-dive-timeline.svg)

A single dive reads "You deep-dived into the code once" and expands the same
way, so there is one shape rather than two.

The entry stays **out of the conversation** (no `message` row, and the agent's
answer is still not a conversation reply). It is a link into a side channel, not
a message in the main one, which is the distinction §7 of
[`review-view.md`](./review-view.md) drew and this keeps.

### 2.3 Reopening one, and the code it was about

Clicking a row opens the dive on the review's own sheet stack. One type change
is needed: `SheetEntry`'s `ask` kind carries an `AskSelection`, which is a *live
selection* (line ranges included, so the snippet can redraw the highlight). A
saved dive has no live selection, only `file`, `start_line`, `end_line`,
`snippet` and `head_commit`. So either the ranges become optional (rendering the
stored snippet with the whole span highlighted) or the entry gains a
`questionId` arm. The second is cleaner: it reopens **by identity**, which is
also the thing that survives the anchor drift of §1.1.

That covers "include a reference in the code that was selected" at the level
that is free today: the row names `path:lines`, and the sheet shows the stored
snippet above the chat.

The other reading of that line, **a marker in the diff gutter on lines that have
a dive**, is tempting and is the one thing here I would keep out of a first
step. The anchor is deliberately not migrated, so after the next commit a marker
would point at whatever moved into those line numbers. Doing it honestly means
either migrating dive anchors (which §7 explicitly decided against, for good
reasons) or showing the marker only while `head_commit` still equals the task's
head. Either is a decision of its own.

---

## 3. Complaint 2: whose context is it

### 3.1 The container is the wrong boundary to move

The container is the **sandbox** boundary: read-only host `.git`, forced commit
identity, the hooks, the egress rules
([`container-sandbox.md`](./container-sandbox.md) G1-G7). The session is the
**context** boundary. The complaint names the container; the worry named right
after it ("the main question is around context") is the session. Separating the
two makes the choice easy:

- A **second container** per dive needs its own clone of the repo (its own bind
  mount, its own entrypoint clone, its own image start: roughly what the LSP
  container already costs per project), and buys no context property that the
  session split does not. It also puts the dive in a *different tree* from the
  one the reviewer is looking at, which is precisely the tree the question is
  about.
- A **second session in the same container** is one more `podman exec`. It reads
  the same clone the diff came from, it freezes and thaws with the container for
  free (pause is per-container, so the dive session parks alongside the main one
  with no extra machinery), and it ends when it ends.

Recommendation: **split the session, keep the container.**

One session **per dive chat**, not one per task, is what gives the request's
"their own linear conversation": three questions asked about three different
places stay three transcripts, instead of braiding into one where each answer
reads the other two. The dive sheet already presents them that way; this makes
the model match what the sheet shows.

![Where a deep dive's context lives today and under the proposal: one claude process carrying both the work context and every dive, versus a work session and a per-dive session inside the same sandboxed container](./deep-dive-sessions.svg)

### 3.2 Both start modes come from one primitive

`--fork-session` is real, and verified in the image this repo's agents run in:

```
--fork-session   When resuming, create a new session ID instead of reusing the
                 original (use with --resume or --continue)
```

So both options the request asks for are one flag apart:

| mode | command | the dive knows | the work agent learns |
| --- | --- | --- | --- |
| **stem from the main conversation** | `claude --resume <task session> --fork-session` | everything the work agent knows | nothing (§4 fixes this) |
| **from scratch** | `claude --session-id <new dive session>` | the request, the file, the snippet, whatever it reads | nothing (§4 fixes this) |

Per dive chat, not per project, so the two can actually be compared on real
questions. Which one is the default is question 2 in §6.

### 3.3 What each mode costs

Working from §1.3's measurements and the observed fresh-session prefix in this
image (38,846 tokens at the first assistant message of a work turn: system
prompt, tool definitions, `CLAUDE.md`, the turn prompt):

| | first dive of a sitting | follow-ups | main session context |
| --- | --- | --- | --- |
| **today** | 187K-644K `cache_creation` (measured) | 1.5K-2.5K (measured) | grows, +7.1% over 4 dives |
| **fork** | about the same as today: a fork replays the work session, so it pays the same rebuild | small, against its own cached prefix | flat |
| **scratch** | roughly 40K-60K: a fresh prefix plus what it reads | small, against its own cached prefix | flat |

Read plainly: **forking buys isolation, not savings**; **scratch buys both**, at
the price of an agent that has to be told what it is looking at. The honest
caveat is that a scratch dive is *more* expensive than today's best case (a
follow-up typed 90 seconds after the last one costs ~2K today and would cost a
~40K prefix once per chat), so the win is real for the cold case that dominates
the measured data and marginal for the hot one.

### 3.4 The plumbing this needs

- **A per-dive signal channel.** `.agent/turn.json` gates which terminal tool a
  turn may use ([`mcp-contract.md`](./mcp-contract.md) §3), and it is one file
  per container: with two sessions live it cannot describe both. The in-container
  server already reads `SIGNAL_FILE` from its environment and derives the turn
  file from `path.dirname(SIGNAL_FILE)`, so pointing a dive at
  `/workspace/dives/<question>/signals.jsonl` gives it its own channel and its
  own turn gate. That path sits beside the clone rather than inside it, which is
  what keeps it writable under §3.5. **Verified here:** a probe MCP server launched
  through `claude --mcp-config` saw both env vars set on the CLI's own exec, so
  `podman exec -e SIGNAL_FILE=...` reaches the server with no image rebuild and
  no change to `mcp.json`.
- **`SignalWatcher` keys files by task id** (`watch(taskId, path)`); it would key
  by task plus channel, and `applySignal` would carry which channel a signal
  arrived on so a dive's `answer_side_question` cannot be confused with a work
  turn's.
- **Stray-process cleanup already scopes correctly:** `pkill -f <session_id>` is
  per session id, so a dive session and the work session cannot kill each other.
- **Scheduling: keep it serialized per task at first.** A dive still takes a real
  turn and should still hold a concurrency slot. Running a dive *concurrently*
  with a work turn becomes possible once the processes are separate, but it
  changes what "this request is running" means in the inbox and lets two turns
  write signals for one task at once. Worth its own decision (question 5).
- **Two `claude` processes in one container** is more memory while a dive runs.
  The dive session should be dropped when its chat has been idle for a while,
  rather than kept warm for the life of the review the way the work session is.

### 3.5 Keeping a dive read-only, with Bash still working

**Today nothing enforces it.** `claudeArgs` spawns the one session with the
default tool set and `--dangerously-skip-permissions`, so a dive turn holds
`Write` and `Edit` exactly like a work turn, and the only thing between it and
an edit is the sentence in `buildSideQuestionPrompt` asking it not to.
`.agent/turn.json` does not help: it gates which *terminal* tool may end a turn,
not what the turn may do on the way. Neither do the git hooks: they reject a
commit to a protected branch or under the wrong identity, and a dive would be
committing to `task/<id>` as the agent, which is the case they exist to allow.

That is worth more attention than it sounds, because a dive runs **while the
human is reading the review**. The diff is computed from
`base_tip...head_commit`, so an uncommitted edit would not appear in it, while
the file sheets, the peeks, the string search and the Codebase tab all read the
working tree. A writing dive would quietly change what the review shows without
changing the diff it shows it against.

**Splitting the session is what makes enforcement possible at all**, and the
enforcement wants to be the kernel's rather than a tool list's. `Bash` is the
portal to everything the image installs, so withholding it costs a dive most of
what makes it useful, and a rule that reads commands is a rule that can be
worded around. The record agrees that it matters: of the dive turns whose stream
logs are still retained, two of three reached for `Bash`, and none has ever
called `Write` or `Edit`. Today there is no flag to set anyway: a dive is a
message into the work session, and the work session must be able to write. A
separate `podman exec` can be wrapped.

The wrapper gives that one process tree a read-only view of the workspace mount
and then gives up the privilege to undo it. Five lines, no daemon, no image
change, and it costs microseconds rather than a container start:

```sh
unshare -m sh -c '
  mkdir -p /tmp/dive-rw
  mount --bind $DIVE /tmp/dive-rw       # a writable alias of the dive scratch, taken first
  mount --bind /workspace /workspace
  mount -o remount,bind,ro /workspace   # the clone, the work session HOME, the turn logs
  mount --bind /tmp/dive-rw $DIVE       # the scratch bound back read-write
  exec unshare -U -r claude ...         # nested user ns: no privilege over any of the above
'
```

**What `unshare` is.** A [util-linux](https://man7.org/linux/man-pages/man1/unshare.1.html)
program (2.38.1 in this image, so there is nothing to install) that wraps the
[`unshare(2)`](https://man7.org/linux/man-pages/man2/unshare.2.html) syscall: it
puts itself in new namespaces and then `exec`s the program you hand it, so
whatever it isolated applies to that process and to everything it forks from
then on. Two of its flags carry this design:

- **`-m`, `--mount`** starts a new
  [mount namespace](https://man7.org/linux/man-pages/man7/mount_namespaces.7.html).
  Its mount table begins as a copy of the current one and is private from then
  on (`unshare` sets the propagation to `private` for exactly this reason), so
  the read-only remount inside it is invisible to the work session running
  beside it, and reverting is a matter of the process exiting.
- **`-U -r`, `--user --map-root-user`** starts a new
  [user namespace](https://man7.org/linux/man-pages/man7/user_namespaces.7.html)
  with the current uid mapped to 0 inside it. The process keeps a full
  capability set *within that namespace* and holds none over anything the
  namespace does not own. The mounts above were made by its parent, so
  `mount -o remount,rw` on them answers `permission denied` while reads, uid and
  file ownership all carry on working.

The order is what makes it hold: the mount namespace has to exist before the
user namespace that gives up power over it. Nothing inside can walk back out
either, since rejoining a parent namespace goes through
[`setns(2)`](https://man7.org/linux/man-pages/man2/setns.2.html), which wants
privilege in that parent's user namespace, which is precisely what the nested
one surrendered.

`podman exec` needs to know none of this: the wrapper is simply the command it
execs, and `unshare` hands the same stdin, stdout and exit status through to
`claude`, which is what the stream-json turn protocol rides on.

Measured in this task container, the last row of the table being a real
`claude -p` session run inside that wrapper with `Bash` allowed:

| attempted from inside the dive | result |
| --- | --- |
| `git log`, `git show`, `git status`, `grep`, `node`, `wc` | all work normally |
| `echo BROKEN >> CLAUDE.md`, `touch .git/HACK`, `rm -rf design/...` | `Read-only file system` |
| writing the work session's `$HOME`, `agent.env`, the turn stream logs | `Read-only file system` |
| `mount -o remount,bind,rw /workspace` | `permission denied` |
| writing the dive's own scratch dir, and `/tmp` | fine |
| an MCP tool call appending to the signal channel | fine, recorded normally |
| a real Claude session told to `wc -l CLAUDE.md` then append to it with Bash | reported 456 lines, then `/bin/bash: line 1: CLAUDE.md: Read-only file system`. Clone untouched. |

**The nested user namespace is the part that makes it a guarantee.** Without it
the wrapper is decorative: measured, a process inside the read-only mount
namespace, running as the container's root with a full capability set, simply
runs `mount -o remount,bind,rw` and writes the file. `unshare -U -r` puts it in a
user namespace that does not own the mounts made above it, so the remount is
refused, while reads, uid and file ownership keep working.

**What stays writable, and one design consequence.** A dive needs somewhere for
its Claude session state and its MCP signal channel, so it gets one scratch dir
bound back read-write, plus `/tmp` (untouched, so tools with scratch-space needs
still work). That moves the per-dive signal channel out of `.agent/`, which
§3.4 put inside the now read-only clone, and into the dive's own dir on the same
workspace mount, where the host still tails it.

**What it does not cover**, deliberately: network egress stays whatever the
container's existing policy is, and a dive can still write its own scratch. Both
match the work session's trust model rather than widening it.

**The tool list drops to ergonomics.** With writes failing at the kernel there is
no reason left to withhold `Bash`. Withholding `Write`/`Edit` is still worth
doing so the agent does not spend steps on a tool that cannot succeed, and one
trap is worth recording either way: `--disallowedTools "Write,Edit"` does **not**
stop a write, because a deny rule is a permission rule and
`--dangerously-skip-permissions` (which every session here is spawned with) goes
around it. `--tools`, an allowlist over the built-in set, does remove the tool,
and leaves MCP tools reachable. Both measured.

**Portability.** This needs nested user namespaces inside the container, which
this one allows. Where a host forbids them, the fallback is the shape `lsp.ts`
and `scc.ts` already use: a second container over the same tree with a `:ro`
mount, paying a container start per dive for the same guarantee. That is also the
one argument for splitting the container that survives §3.1, and it is a fallback
rather than the plan.

**The other half of the question: should a dive ever write?** A dive that finds a
real fix should still be able to say so, and it has two better routes than
editing. `suggest_task` is already non-terminal and already offered in the dive
prompt. Better still would be *promote this dive into a review comment*: a
comment is what the work agent already knows how to act on, and it gives the
change a diff, a thread and a human decision instead of a silent edit. If a
writing dive is wanted later it deserves an explicit second mode with its own
name and its own affordance, because the default runs under a reviewer who is
mid-diff and reading the tree.

### 3.6 The whole container, with the change in it

![A task container under the proposal: the host mounts and the orchestrator on the left, and inside the container the mounts, the long-lived work session, the dive session within its private mount and nested user namespace, and what each of them writes on the workspace bind mount](./deep-dive-container.svg)

The useful thing about that picture is what is absent from it: **the `podman run`
line does not change.** No new mount, no new published port, no image rebuild, no
entrypoint change. Everything here lands inside a container that already exists,
on the read-write mount that is already there.

What that container is today (`ensureContainer`):

| | |
| --- | --- |
| **image** | the shared base, or the project's derived image when it commits a `.greenhouse/Containerfile` |
| **flags** | `-d --init --privileged`, `DOCKER=1`, `IS_SANDBOX=1`, the OAuth token through `--env-file`, and the preview port block bound to `127.0.0.1` |
| **mounts** | `<workspace>:/workspace:rw`, `<host repo>/.git:/origin.git:ro`, `mcp-server/:/opt/greenhouse-agent:ro`, plus any context dirs and the project memory dir |
| **processes** | catatonit at PID 1, the entrypoint's clone and dockerd, and one long-lived `claude` driven turn by turn over `podman exec -i` |

What the proposal adds, all of it inside that:

1. **A second `claude` per dive chat**, started through the same `podman exec`
   path, with its own session id (fresh, or forked from the task's). It needs no
   credential of its own: the token comes from the container's environment,
   which every exec inherits.
2. **A wrapper on that exec** (§3.5): a private mount namespace where
   `/workspace` is read-only, entered through a nested user namespace so nothing
   in the tree can undo it.
3. **One writable dir per dive**, `/workspace/dives/<id>/`, holding that dive's
   Claude Code state, its signal channel and its turn gate. The wrapper binds it
   back read-write, which is why it sits beside the clone rather than under
   `.agent/`.
4. **`SIGNAL_FILE` on the exec**, which is all it takes to point the dive's MCP
   child at that channel. The server already reads it from the environment and
   derives `turn.json` next to it.
5. **`.agent/deep-dives.json`**, written before each work turn beside
   `requests.json` (§4).
6. **One more file tailed** host side, per live dive.

Two properties of the container as it stands are what keep this cheap, and both
deserve naming because the design leans on them:

- **`--privileged` is already set**, for Docker-in-Docker. So `mount --bind`
  inside the container already works, and the wrapper asks for no new privilege.
  It gives privilege away.
- **`podman pause` is per container**, so a dive session freezes and thaws
  alongside the work session, and the freeze/thaw and concurrency model in
  [`orchestrator.md`](./orchestrator.md) §9 carries over untouched.

What deliberately stays outside: the review's **LSP container** and the Codebase
tab's **scc** runs are still their own `podman run`s over a read-only mount of
the tree, unchanged by any of this. A dive is not one of those. It needs the
agent's session, not only the files.

---

## 4. The continuity problem, both ways round

Today the work agent sees dives by accident (they are in its transcript). The
moment §3 lands, it sees nothing at all, so this stops being optional.

The request names both options, and they are complementary:

- **Push.** Each work-turn prompt gains a short list of the dives so far: title,
  `path:lines`, when. About 20-30 tokens each, always present, no tool call, and
  the agent cannot miss it. This is the second reason the title of §2.1 matters:
  it is what makes the list affordable.
- **Pull.** `<repo>/.agent/deep-dives.json`, written before each turn exactly the
  way `requests.json` already is (`writeRequestIndex`,
  [`mcp-contract.md`](./mcp-contract.md) §4.7), plus a non-terminal
  `read_deep_dive` tool returning one full transcript. Costs nothing until the
  agent decides a title is worth reading.

Recommendation: **both**. Push the index so the agent knows a dive happened, pull
the transcript when the title says it matters. The same file also gives a
*scratch* dive session its brief (the request text, the file, the snippet, the
earlier dives), which is what makes scratch mode viable at all.

---

## 5. Suggested order

| stage | what | answers |
| --- | --- | --- |
| **1** | `title` on `answer_side_question` + `side_question.title`, the derived timeline entry, reopen-by-id | complaint 1, completely |
| **2** | dive sessions in the same container, spawned read-only (§3.5), both start modes, chosen per dive | complaint 2 |
| **3** | push the dive index into work prompts, `read_deep_dive` to pull one | the continuity gap stage 2 opens |

Stage 1 is worth landing alone: it is small, it needs no session work, and it
gives every dive a title and a visible record, which is what makes stage 2's two
modes comparable on real questions instead of on intuition.

---

## 6. Open questions

1. **Title authorship.** Agent-suggested only, or editable by you in the sheet
   header? Editable is cheap and titles are the thing you will scan later.
2. **Default start mode.** Fork (knows everything, costs what today costs) or
   scratch (cheap, needs the brief of §4)? My inclination is scratch as the
   default with fork available per dive, because the measured cost is dominated
   by cold dives and a scratch session is the one that stays cheap there.
3. **Where the choice lives.** A control in the deep-dive sheet (per question),
   a project setting, or both with the setting as the default?
4. **Dives after integration.** Once a request is `ADOPTED`/`MERGED` the chats
   remain in the database but nothing can be asked. Should the timeline still
   list them read-only? I would say yes: an integrated request keeps its commits
   on the timeline, so it should keep its dives.
5. **Concurrency.** May a dive run while a work turn is running, once they are
   separate processes? It is the natural consequence of the split and the one
   with the widest blast radius (inbox status, slot accounting, two signal
   streams per task).
6. **Gutter markers.** Is "a reference in the code that was selected" satisfied
   by the row naming `path:lines` and the sheet showing the snippet, or do you
   want a marker in the diff itself? The second reopens the anchor-migration
   decision of [`review-view.md`](./review-view.md) §5/§7.
7. **What a read-only dive does when it finds a real fix (§3.5).** The sandbox
   itself I would just build. The open part is the way back out: leave it at
   `suggest_task` as today, or add *promote this dive into a review comment* so
   the work agent picks it up in the normal review round?

---

## Appendix: how the numbers were taken

All measurements come from the live runtime state mounted read-only at
`/context/.greenhouse` (the real `orchestrator.db`, 337 tasks, plus retained
per-turn stream logs under `tasks/<id>/turn-*.stream.jsonl`).

- **§1.3** is every row of `turn` with `reason='side_question'`, joined to the
  preceding turn of the same task to get the idle gap. `cache_creation`,
  `cache_read` and `cost_usd` are the orchestrator's own per-turn columns.
- **§1.4** reads each top-level `assistant` event's
  `input + cache_creation + cache_read` (the same expression as
  `sessionContext` in `orchestrator.ts`) from `scroll shadow`'s five retained
  turn streams, and reports the last value of each turn.
- **§3.3's fresh-session prefix** is the first such value of that task's
  `initial` turn: 38,846.
- **§3.4's env verification** ran a stub MCP server through
  `claude --mcp-config` with `SIGNAL_FILE` and one other variable set on the
  CLI's environment; the server recorded both, confirming that env set on the
  `podman exec` reaches it.
- **§3.5's sandbox** was run in this task container, against the live clone: a
  shell under the wrapper for the filesystem rows, then a real `claude -p`
  (haiku, `--tools "Read,Grep,Glob,Bash"`, a stub MCP server writing the signal
  channel) told to read `CLAUDE.md` with Bash and then append to it. The
  escape row is the same wrapper with the `unshare -U -r` line removed. Every
  run finished with `git status` clean on the clone.
- **§3.5's two tool-flag spawns** each ran a real `claude -p` in a throwaway
  directory, asked to call an MCP tool and overwrite a file, once with
  `--tools "Read,Grep,Glob"` and once with `--disallowedTools "Write,Edit"`,
  both with `--dangerously-skip-permissions` as the orchestrator uses it. The
  file's contents afterwards are the result.
- **§3.5's tool census** counts `tool_use` blocks in the side-question stream
  logs still on disk, which is three of the seven dive turns: `scroll shadow`'s
  four have since been cleaned up.
- Every one of those `claude` runs was a **second session inside a task
  container whose work session was already live**, which is incidentally the
  first end-to-end check that §3's core mechanic works at all.
