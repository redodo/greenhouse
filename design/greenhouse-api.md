# The Greenhouse API

**Status: built.** `orchestrator/src/api-server.ts` serves it,
`orchestrator/test/api-server.test.ts` pins it and `orchestrator/bin/api-probe.ts`
drives it by hand. Nothing in this repo consumes it — it exists for the tools
*around* an install, which are not ours and are not shipped with it.

## 1. What it is for

One thing: letting a program that is *not* the Greenhouse app work with an
install's requests — a launcher, a status bar, a dashboard, an editor plugin, a
script that files the same request every Monday.

**A client is not expected to think in projects.** `list_requests` answers across
every project the install holds, and each request carries the `projectId` it
belongs to; naming one narrows the answer, and nothing requires a client ever to.
The single place a project *has* to be named is `create_request`, because a new
request has to land somewhere.

It is **not** a remote API, not a public extension point, and not a second front
door to the orchestrator. It is local to one machine and one uid, versioned so a
released client cannot be confused by an older Greenhouse, and small enough that
the whole of it fits in the table below.

## 2. Transport

A unix domain socket, mode **0600**, at `~/.greenhouse/api.sock`
(`config.apiSocket`; `GREENHOUSE_API_SOCKET` moves it, and setting it to the empty
string serves nothing at all). The framing is the app's own newline-JSON:

```
in  : {"id":<n>,"cmd":"<verb>","args":{...}}
out : {"type":"reply","id":<n>,"ok":true,"data":...}
      {"type":"reply","id":<n>,"ok":false,"error":"..."}
```

**The socket's mode is the authorization.** Connecting takes write permission on
it, so it is this uid or nobody: there is no token to leak, and — unlike a
loopback port — nothing else on the machine, a page in a browser included, can
reach it by accident. It is also one less port next to the preview range and the
Live Revision's.

**It is off until the human switches it on.** A fresh install serves no socket at
all: nothing that ships with Greenhouse opens one, so an install running none of
the tools this exists for is better served by no socket than by one nobody
connects to. The switch is a checkbox in Configuration → Development
(`settings.apiEnabled`, default false), and it is live in both directions:
`serveApiWhileEnabled` in `api-server.ts` hears each settings save on the
orchestrator's `config:updated` and starts listening, or closes the socket and
removes its file, there and then. Neither direction costs a restart, and
`GREENHOUSE_API_SOCKET=''` still says "no API here" whatever the checkbox says.

**It lives as long as the app does.** The orchestrator server is the app's child
(see `CLAUDE.md`'s process topology), so quitting Greenhouse takes the socket with
it, while a client started separately outlives it. A client must therefore treat
*connected* as a state that can end at any moment, and an absent socket as a
supported state rather than an error, which is the ordinary case for an install
whose human never asked for an API and not only one that is shut down. A client
the socket is switched off *under* is disconnected rather than left holding a
connection nobody is behind.

![A client's call over the socket](./greenhouse-api-session.svg)

## 3. The verbs

| Verb | Args | Answers |
| --- | --- | --- |
| `hello` | `{api?}` | `{api, verbs, events}` — refuses a client naming another `api` |
| `list_projects` | — | `[{id, name}]` |
| `list_requests` | `{projectId?, since?, limit?}` | `[request]`, newest first — **every project** unless one is named, and only what changed at or after `since` |
| `get_request` | `{id}` | `request` |
| `create_request` | `{projectId, title, text}` | the new `request` |
| `update_request` | `{id, title?, text?}` | the updated `request` |
| `submit_request` | `{id}` | the started `request` — a DRAFT only |
| `rebase_request` | `{id}` | the `request` — asks the *agent* to rebase onto the latest base, which costs a turn |
| `merge_request` | `{id}` | the MERGED `request` — integrates the work into its base branch |
| `adopt_request` | `{id, branch?}` | the ADOPTED `request` — imports the work as a new branch |
| `request_activity` | `{id, limit?}` | `{id, lifecycle, steps}` |
| `read_activity_image` | `{imageId}` | `{imageId, mediaType, bytes, size}` — the picture behind one step, base64 |
| `watch` | `{events?, id?, projectId?}` | `{watching}` — then a frame per thing that happens, until it is stopped |
| `unwatch` | — | `{watching: null}` |
| `delete_request` | `{id}` | `{id, deleted}` |

A `request` is a **projection**, never a task row:

```json
{ "id": "0a9b87c6", "projectId": "5773fc98", "title": "tidy up the sidebar",
  "text": "…", "lifecycle": "DRAFT", "baseBranch": "main",
  "mergeability": "UNKNOWN", "integratedBranch": null, "integratedSha": null,
  "createdAt": 1786988059851, "updatedAt": 1786988059851 }
```

`text` is the request **as it was filed**, in every lifecycle: the row's
`request_text` while it is a DRAFT, and the conversation's opening message after
that (`Orchestrator#filedRequestText`). A client that shows a request at all wants
it in every lifecycle — "started" reading as "blank" is the bug that made this
more than the DRAFT-only field it began as.

`mergeability` is `CLEAN`, `CONFLICTS` or `UNKNOWN`, recomputed against the base
branch's *current* tip after every submission (a dry-run rebase in a throwaway
worktree of the task's clone, never anything in the human's repo). It is what
makes `merge_request` something a client
can decide about rather than only attempt, and it is what a `request` frame has to
say when a refresh recomputed it and nothing else moved.
`integratedBranch`/`integratedSha` are null until the work lands, and afterwards
name where it did: the base branch for a merge, the new branch for an adopt.

A `step` in `request_activity` is one entry of the same distilled feed the app's
activity peek box renders (`orchestrator/src/activity.ts`), newest last:

```json
{ "kind": "tool", "tool": "Bash", "text": "npm test", "error": false, "imageId": "" }
```

`kind` is `text` (the agent's own prose — a *thought*), `tool`, `result` or `done`.
`limit` defaults to 12 and is capped at 200: this is a tail, not a log — an
unbounded one would put a task's entire tool log on a socket.

A **visual image read** — the agent looking at a screenshot or a frame rather than
reading a file — is the one step whose result is a picture instead of text. Its
`text` is the path of the picture (it used to be the empty string, which is what a
result with no text distills to), and its `imageId` names the picture itself; every
other step's `imageId` is `""`.

That id is **the picture's content address, not a path**: the `<sha256>.<ext>`
tail of the `attachment://act/…` URL the orchestrator kept the bytes under
(`storeActivityImage`), with no scheme, no request and no directory.
`read_activity_image` takes it back and answers the bytes:

```
read_activity_image {imageId: "3f6a…c1.png"}
  -> {imageId: "3f6a…c1.png", mediaType: "image/png", bytes: "iVBORw0…", size: 20416}
```

**One round trip per picture a client actually shows**, which is the whole reason
the bytes are not on the step: the tail is 12 steps by default and a picture is
~100 KB to a few MB, and this is a surface that must never re-send megabytes
(see `watch` below). A client that only renders a feed never calls it.

The id is what keeps this inside §5. It is stable (the same picture is one file
however many reads looked at it), it survives Greenhouse's storage moving, and
there is nothing in it for a client to walk. It also scopes the verb by shape:
only `storeActivityImage` names a file `<64 hex>.<ext>`, so nothing else
Greenhouse stores — a request's or a reply's screenshots, named `{uuid}.{ext}` —
is reachable through it.

**A picture lasts as long as the request that read it, and not longer.** It is
kept in that request's own workspace, which Adopt and Merge wipe along with the
container and the clone, so an id stops answering once its request is integrated
(or deleted) — that is the same moment the app's own feed stops showing it. Read
one while the agent is working, which is when a step's picture is worth having;
a client that wants to keep one keeps the bytes. An id that names nothing — gone,
or never ours — is an error, not empty bytes.

### Streaming with `watch`

Every other verb *samples*; `watch` **follows**. A client that calls it keeps its
connection open, and everything happening in the install arrives on it as its own
unsolicited frame — the same `{type:'event', name, data}` shape the app's own
protocol streams, so a reply and a frame are told apart by `type` and nothing else
about the framing changes:

```
-> {"id":1,"cmd":"watch","args":{}}
<- {"type":"reply","id":1,"ok":true,"data":{"watching":{"events":[…],"id":null,"projectId":null}}}
<- {"type":"event","name":"request","data":{"id":"0a9b87c6","projectId":"5773fc98",
     "title":"tidy up the sidebar","lifecycle":"WORKING","baseBranch":"main",
     "mergeability":"CLEAN","integratedBranch":null,"integratedSha":null,
     "createdAt":1786988059851,"updatedAt":1786988061204}}
<- {"type":"event","name":"activity","data":{"id":"0a9b87c6","projectId":"5773fc98",
     "step":{"kind":"tool","tool":"Bash","text":"npm test","error":false}}}
```

Five kinds of frame, which is the whole vocabulary (`hello` lists it under
`events`, and `STREAM_FRAMES` in `api-server.ts` is the whole of the mapping from
the orchestrator's own events onto it):

| Frame | `data` | Sent when |
| --- | --- | --- |
| `activity` | `{id, projectId, step}` | the agent working on a request takes a step |
| `request` | the `request` projection **without** `text` | a request is filed, started, commits, moves lifecycle, is rebased, is merged or adopted, has its mergeability recomputed… |
| `request_deleted` | `{id, projectId}` | a request is deleted |
| `project` | `{id, name}` | a project is created or renamed |
| `project_deleted` | `{id}` | a project is deleted |

- **The stream says nothing the verbs cannot already answer.** It carries the
  API's own world — requests, projects, and the activity of the agents working on
  them — as it happens; it is not a second, wider read surface. So there is no
  frame for containers, tokens, usage, checks or config: those are absent from the
  verbs on purpose (§5), and a subscription is not the way to add them.
- **A `request` frame leaves the text out.** It is immutable once the request is
  filed and can be megabytes of pasted screenshots, so re-sending it on every
  commit is the one thing this stream must not do; `get_request` answers it once.
  Everything that actually *moves* is in the frame.
- **The filters narrow, and compose.** `events` picks which kinds to send (all by
  default); `id` follows one request — its activity, its moves, its deletion, and
  nothing that isn't about it, its project's own frames included; `projectId`
  follows one project's requests and that project. Neither `id` nor `projectId`
  means the whole install, the same widening default `list_requests` has (a client
  holds an install, not a project). Calling `watch` again *replaces* the filter, so
  following whatever the human just picked is one call rather than a reconnect.
- **`request_deleted` is the one thing polling could never tell a client**: a
  `since` delta has no row left to answer with (see below). Its `projectId` is
  whatever this connection last saw the request under — the row is gone by the time
  the frame is built — so a request never streamed before is reported with a null
  one.
- **There is no backfill.** `watch` streams what happens after it is called;
  `list_requests` and `request_activity` answer what happened before it. A client
  showing a feed calls both on the same connection — the tail once, the stream from
  then on — and an `activity` frame's `step` is deliberately the same shape
  `request_activity` answers with so the two concatenate.
- **A step is not a lifecycle change, and a `request` frame is not a message.**
  Lifecycle arrives as a `request` frame; the conversation (the agent's replies,
  the human's clarifications) has no verb here and so no frame either.
- **It ends from either side**: `unwatch` (keeping the connection for ordinary
  calls), the socket closing, or Greenhouse quitting — which for a client is the
  same *connected-is-a-state* rule as §2, now with a stream attached to it.
- **A client that stops reading is dropped**, not queued for: one megabyte of
  unwritten frames and the connection goes, the same ceiling the inbound buffer
  has. Nothing a client does may grow the heap of the process that is also the
  app's server.

![How something that happens reaches a watching client](./greenhouse-api-streaming.svg)

Cost, against the polling it replaces: following one agent by asking
`request_activity` every 500 ms is ~2 calls/s, each a task read plus an
`activity.jsonl` tail, and still shows a step up to half a second late; following a
whole install adds a `list_requests {since}` on top. Watching is one listener per
event in the table shared by every watcher, a `JSON.stringify` per frame, and a
frame reaches the client as the orchestrator writes it. A `request` frame is built
from the `task:updated` payload with no query of its own.

### Polling with `since`

A client that follows an install asks `list_requests` again and again, and almost
every answer is the one it already had. `since` is the watermark that makes that
cheap: the newest `updatedAt` the client holds, and requests below it are not
answered at all.

```
list_requests {}                     -> every request, each with its updatedAt
list_requests {since: 1786988059851} -> only the ones that moved at or after that
```

It is **inclusive**, so the one request whose `updatedAt` *is* the watermark comes
back on every poll. Exclusive would be one row leaner and would silently lose a
request updated in the same millisecond as the watermark; re-sending a row the
client can match by id is the cheaper mistake. `since` composes with `projectId`
and `limit` rather than replacing them, and junk (a non-number) is ignored the way
a junk `limit` is.

Two things a delta cannot tell a client, both deliberate:

- **A deleted request has no row to answer with.** A client that has to know what
  is gone re-lists without `since` (or notices the `get_request` failure).
- **An in-app edit to a draft does not bump `updated_at`.** `updateDraft` leaves it
  alone on purpose — autosaving a draft's text must not reshuffle the app's
  sidebar under the cursor — so a draft's text can change without appearing in a
  delta. `update_request` here goes through the same call, so it is the client's
  own edits too.

The cost, measured over a synthetic 350-request / 37 MB install
(`node --experimental-sqlite scripts/bench-list-requests.ts`, which is also the
reproduction):

| Call | Before | After |
| --- | --- | --- |
| `list_requests {}` | 80 ms | 6.4 ms |
| `list_requests {limit: 20}` | 45 ms | 5.9 ms |
| `list_requests {since}`, 3 requests moved | — | 0.022 ms |
| `list_requests {since}`, nothing moved | — | 0.013 ms |

The whole-list numbers come from the same change: the projection is one SQL
statement selecting only the columns it answers with — plus the filed text, which
used to be a `getTask` (whole row, running-turn subqueries) *per request* — instead
of `SELECT *` over every task in the install and a per-row read after it.

`api` is **0**. It is bumped only for a breaking change to those shapes, and both
ends refuse a mismatch rather than guessing — adding a verb, or filling a field in
that was empty, is not one.

## 4. Why creating is safe, and which verbs are sharp

`create_request` lands a **saved DRAFT**: it appears in the app's Draft section,
nothing is queued, no container starts, no agent turn happens, and the human still
presses send with the text in front of them. `update_request` can only touch a
draft at all — a started request's text is immutable, and `updateDraft` refuses
with "task is not a draft".

So eight of the fifteen verbs only read, and two more cannot do anything a human
would not undo with a click. **Five are sharp**, in three different ways: two
spend money, one erases, and two write into the human's own repository.

`delete_request` is `deleteTask`: it takes the container and the workspace with it,
and it is final. The mitigation cannot live here — a socket cannot ask "are you
sure" — so it is on the client, which is expected to make deleting a deliberate
act rather than a keypress.

`submit_request` is `startDraft` and `rebase_request` is `rebaseWithAgent`: they
spend money. A container starts (or thaws), a turn runs, tokens go. Nothing is
destroyed and the human can abandon the result, so this is not the same kind of
sharp as deleting — but it is not free either. What keeps `submit_request` narrow:

- **DRAFT only.** An already-started request is refused by lifecycle, before
  `startDraft` is called at all.
- **No text, no turn.** `startDraft` throws on an empty `request_text`, so a blank
  request cannot start an agent.
- **The client makes it an act.** Same expectation as deleting: a confirmation, a
  gesture, something the human meant.

### The two that write into the repository

`merge_request` and `adopt_request` are the only verbs here that reach outside
Greenhouse's own state and into the human's actual git repository — the same two
buttons the review view ends at, and the whole point of the request having been
filed. They differ exactly as they do in the app (`CLAUDE.md`, "The sandbox
contract"): **adopt** creates a *new* branch at the work's tip and never touches
the base; **merge** rebases the work onto the base tip and fast-forwards the base
branch onto it, advancing it.

Three guards apply to those two and to `rebase_request` alike, because all three
drive the clone the agent is still working in (`integrableRequest` in
`api-server.ts`) — and a fourth to merging alone:

- **Something has to have been handed over.** `head_commit` is only set by
  `submit_for_review`, so a queued or still-thinking request has nothing to
  integrate and is refused by that rather than by lifecycle guesswork.
- **Not already integrated, not abandoned.** Adopt and Merge destroy the container
  and the clone on their way out, so a second call has nothing to work with; an
  abandoned request is one the human put down, and picking it back up is the app's
  Unabandon rather than a verb here.
- **No turn running.** Merge rebases inside the clone's live working tree — the
  same tree an agent mid-turn is editing — and a rebase queued behind another turn
  would run against a request that has since moved. This is the same "the agent is
  working" that disables all three buttons in the review.
- **Merge is gated on `mergeability`.** `CONFLICTS` is refused with "rebase_request
  first", the same gate the app's Merge button is disabled by. A check stale in the
  *other* direction (CLEAN, but the base has moved since) is caught by the real
  merge, which asks the agent to rebase and reports that as the error.

Beyond those, both lean on git rather than on a check of ours: adopt refuses a
branch name that already exists instead of clobbering it, and merge is a
fast-forward only — it refuses a dirty working tree at base, and cannot produce a
merge commit or discard anything already on the branch.

**Force apply to base is deliberately not here.** It is the app's third
integration action, and the one that force-overwrites the base branch with work
that isn't a descendant of it — discarding whatever is on base. That is a thing to
do with the diff in front of you, not through a socket.

![Where merging and adopting go, and where they are stopped](./greenhouse-api-integration.svg)

There is no confirmation *in the app* for any of these. If one is wanted, it
belongs on these verbs' own paths here rather than in a client we do not control.

## 5. What is deliberately absent

Abandoning, force-applying, commenting, reviewing, anything about containers,
tokens, usage, checks or config, and any verb taking or returning a filesystem
path.

**`read_activity_image` (§3) is the closest call there, and it stays on the right
side of that last one.** A client that wants the picture the agent looked at could
have been handed the file it is stored in — same machine, same uid, almost no code
— and that is the one thing this list rules out; a path is a foothold in Greenhouse's
storage and turns where we keep things into part of the contract. What it takes and
answers instead is a content id and the bytes, which name nothing on disk. The
alternative that avoided a verb entirely — the bytes inline on every step, behind
an opt-in — was refused for the other rule: this surface samples and streams, and
must not re-send megabytes.

**Subscriptions were on that list, and `watch` (§3) is now here.** A client that
mirrors an install renders it *as it happens* — a worker's screen, a status bar, a
board of requests — and polling for that is both late and, at a useful interval,
the most expensive thing such a client does. What did not change is the *surface*:
the stream's five frames are projections of what the verbs already answer, so
watching tells a client nothing it could not have asked for. `list_requests
{since}` stays, for catching up and for a client that would rather poll.

**Adopting and merging were on that list too, and are now here (§4).** A client
could file a request, watch the agent work it and see it reach AWAITING_REVIEW,
and then had to hand the human back to the app for the last click — which made
"integrate this" the one part of a request's life the surface could not express.
What kept them off the list was the sharp edge, and that is real: they are the
only verbs that write outside Greenhouse's own state. So they are narrowed by
§4's guards rather than made safe by absence, and the third integration action —
**Force apply to base**, the one that *discards* commits on the base branch — is
still absent, along with abandoning (reversible, but the app's own call to make)
and the review surface (comments, threads, checks) that has no projection here at
all.

Adding a verb here — or a frame to the stream's vocabulary — is a contract change.
That is the point of these tables being in a design doc rather than only in
`apiVerbs()` and `STREAM_FRAMES`.

## 6. Writing a client

Two properties are worth building in from the start:

- **Keep the calls at the edge.** A client whose own logic records *what the user
  did* and drains it through one place that opens the socket — and whose view of
  the install is fed from one place that reads replies and `watch` frames alike —
  is a client that can be tested, and run, with nothing listening. The absence of
  Greenhouse is a supported state (§2), and that is where it is either cheap or
  expensive.
- **Keep your own world.** Anything the API does not answer — where a request sits
  in your UI, what you have shown the user, your own ordering — is yours to store.
  Greenhouse has nowhere to put it and never will. The one place the two have to
  agree is the id: a created request comes back with a real one, which replaces
  whatever placeholder the client was holding.

And check `hello` before trusting the rest. It is one round trip, and it turns "an
API I do not understand" into a message instead of a mystery.
