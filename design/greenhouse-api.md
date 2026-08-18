# The Greenhouse API

**Status: built.** `orchestrator/src/api-server.js` serves it,
`orchestrator/test/api-server.test.js` pins it and `orchestrator/bin/api-probe.js`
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

**It lives as long as the app does.** The orchestrator server is the app's child
(see `CLAUDE.md`'s process topology), so quitting Greenhouse takes the socket with
it, while a client started separately outlives it. A client must therefore treat
*connected* as a state that can end at any moment, and an absent socket as a
supported state rather than an error.

![A client's call over the socket](./greenhouse-api-session.svg)

## 3. The verbs

| Verb | Args | Answers |
| --- | --- | --- |
| `hello` | `{api?}` | `{api, verbs}` — refuses a client naming another `api` |
| `list_projects` | — | `[{id, name}]` |
| `list_requests` | `{projectId?, since?, limit?}` | `[request]`, newest first — **every project** unless one is named, and only what changed at or after `since` |
| `get_request` | `{id}` | `request` |
| `create_request` | `{projectId, title, text}` | the new `request` |
| `update_request` | `{id, title?, text?}` | the updated `request` |
| `submit_request` | `{id}` | the started `request` — a DRAFT only |
| `request_activity` | `{id, limit?}` | `{id, lifecycle, steps}` |
| `delete_request` | `{id}` | `{id, deleted}` |

A `request` is a **projection**, never a task row:

```json
{ "id": "0a9b87c6", "projectId": "5773fc98", "title": "tidy up the sidebar",
  "text": "…", "lifecycle": "DRAFT", "baseBranch": "main",
  "createdAt": 1786988059851, "updatedAt": 1786988059851 }
```

`text` is the request **as it was filed**, in every lifecycle: the row's
`request_text` while it is a DRAFT, and the conversation's opening message after
that (`Orchestrator#filedRequestText`). A client that shows a request at all wants
it in every lifecycle — "started" reading as "blank" is the bug that made this
more than the DRAFT-only field it began as.

A `step` in `request_activity` is one entry of the same distilled feed the app's
activity peek box renders (`orchestrator/src/activity.js`), newest last:

```json
{ "kind": "tool", "tool": "Bash", "text": "npm test", "error": false }
```

`kind` is `text` (the agent's own prose — a *thought*), `tool`, `result` or `done`.
`limit` defaults to 12 and is capped at 200: this is a tail, not a log — an
unbounded one would put a task's entire tool log on a socket.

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
(`node --experimental-sqlite scripts/bench-list-requests.js`, which is also the
reproduction):

| Call | Before | After |
| --- | --- | --- |
| `list_requests {}` | 80 ms | 6.4 ms |
| `list_requests {limit: 20}` | 45 ms | 5.9 ms |
| `list_requests {since}`, 3 requests moved | — | 0.022 ms |
| `list_requests {since}`, nothing moved | — | 0.013 ms |

The whole-list numbers come from the same change: the projection is one SQL
statement selecting the seven columns it answers with — plus the filed text, which
used to be a `getTask` (whole row, running-turn subqueries) *per request* — instead
of `SELECT *` over every task in the install and a per-row read after it.

`api` is **0**. It is bumped only for a breaking change to those shapes, and both
ends refuse a mismatch rather than guessing — adding a verb, or filling a field in
that was empty, is not one.

## 4. Why creating is safe, and deleting is the sharp edge

`create_request` lands a **saved DRAFT**: it appears in the app's Draft section,
nothing is queued, no container starts, no agent turn happens, and the human still
presses send with the text in front of them. `update_request` can only touch a
draft at all — a started request's text is immutable, and `updateDraft` refuses
with "task is not a draft".

So seven of the nine verbs cannot do anything a human would not undo with a click.
Two are sharp, in different ways.

`delete_request` is `deleteTask`: it takes the container and the workspace with it,
and it is final. The mitigation cannot live here — a socket cannot ask "are you
sure" — so it is on the client, which is expected to make deleting a deliberate
act rather than a keypress.

`submit_request` is `startDraft`: it spends money. A container starts, a turn runs,
tokens go. Nothing is destroyed and the human can abandon it, so it is not the same
kind of sharp as deleting — but it is the one verb whose cost is not zero. What
keeps it narrow:

- **DRAFT only.** An already-started request is refused by lifecycle, before
  `startDraft` is called at all.
- **No text, no turn.** `startDraft` throws on an empty `request_text`, so a blank
  request cannot start an agent.
- **The client makes it an act.** Same expectation as deleting: a confirmation, a
  gesture, something the human meant.

There is no confirmation *in the app* for either. If one is wanted, it belongs on
`submit_request`'s and `delete_request`'s own paths here rather than in a client we
do not control.

## 5. What is deliberately absent

Abandoning, adopting, merging, commenting, reviewing, anything about containers,
tokens, usage, checks or config, any verb taking or returning a filesystem path,
and any subscription. A client that wants to know whether something changed asks
again, with `since` (§3) so the ask is a delta; against a local SQLite query that
is cheaper than a protocol for it would be.

Adding a verb here is a contract change. That is the point of this table being in
a design doc rather than only in `apiVerbs()`.

## 6. Writing a client

Two properties are worth building in from the start:

- **Keep the calls at the edge.** A client whose own logic records *what the user
  did* and drains it through one place that opens the socket is a client that can
  be tested, and run, with nothing listening. The absence of Greenhouse is a
  supported state (§2), and that is where it is either cheap or expensive.
- **Keep your own world.** Anything the API does not answer — where a request sits
  in your UI, what you have shown the user, your own ordering — is yours to store.
  Greenhouse has nowhere to put it and never will. The one place the two have to
  agree is the id: a created request comes back with a real one, which replaces
  whatever placeholder the client was holding.

And check `hello` before trusting the rest. It is one round trip, and it turns "an
API I do not understand" into a message instead of a mystery.
