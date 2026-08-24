# What opening a request costs

Opening a request had grown slow enough to notice on the requests that matter
most: the ones a reviewer has been round with a few times, answering each round
with screenshots. This is where that time went, what the fix in
`app/src/renderer/src/markdown.tsx` recovers, and what is left for anyone who
wants the rest of it.

Everything below was measured headlessly with
[`app/scripts/bench-open-request.sh`](../app/scripts/bench-open-request.sh) — a
throwaway Xvfb display, the real production bundle, and Chromium's own timings
over the Chrome DevTools Protocol, the same mechanism `bench-startup.sh` uses.
Figures are the median of six opens with a warm-up discarded, taken both against
the bench's own fixture and against a copy of this repo's real
`~/.greenhouse` (108 MB, 370 requests, eight projects).

## Where the time goes

A conversation in this install is mostly base64. A human's pasted screenshot
stays an inline `data:image/png;base64,…` URI in the message body
([`mcp-contract.md`](./mcp-contract.md) §7 copies out an *agent's* screenshot,
not a human's), so a request that was reviewed with pictures carries them in its
messages. Across this project's 370 requests the message bodies run about 2 KB at
the median and 33 KB at the 75th percentile, but 190 KB at the 90th and 1.85 MB
at the top — and past the median, **99% of every byte is that base64.**

Opening such a request asks the renderer to parse it as Markdown. A single
1.85 MB message costs marked about 18 ms to tokenize, essentially all of it spent
walking the base64 with the setext-heading and table rules. That would be
tolerable once. It was happening four to thirteen times per open, because
`Markdown` called `mdToHtml` straight from its render body: **every re-render of
a message re-parsed that message from source.**

Two things re-render a conversation several times over during one open, and both
are working as intended:

- **Switching panes costs the request being left.** `App` renders the detail
  pane off `useDeferredValue(selected)` so the sidebar highlight stays instant.
  The urgent pass therefore re-renders the *outgoing* `RequestDetail` — with its
  whole timeline — before the deferred pass swaps in the new one, and a
  concurrent render that gets interrupted does it again. Leaving a 1.85 MB
  request cost two full re-parses of it before the new request was even
  rendered.
- **Five answers land after the pane mounts.** The conversation, the activity
  feed, the project, the accounts config and the review's tab badges each arrive
  on their own round trip and each sets state. Every one of those was another
  parse of every message.

The rest of an open is smaller and none of it is anomalous. On the orchestrator
side one open is six commands, served FIFO on a single thread: `getReview` is
the expensive one at ~26 ms (six `git` subprocesses, of which `resolveBaseTip`
is 9 ms and the diff itself 5 ms), `getConversation` and `getActivity` are ~7 ms
of SQLite each, and the rest are ~1 ms. Shipping a 1.9 MB conversation over the
two process hops to the renderer adds ~30 ms.

## The fix

`mdToHtml` is now memoized on exactly the inputs it reads — the source, whether
any extension is openable, the resolved request references, a suggestion's base
lines, and a document's own embedded images. A re-render that changes none of
them reuses the HTML.

For that memo to hold, `useRequestRefs` had to stop handing back a fresh object
each time it resolved: it now keeps its token scan memoized on the source and
returns the map it already had when the answer has not changed. That also
removes a re-render of its own — the common case is a message whose hex-looking
tokens are not requests at all, and until now learning that re-rendered (and
re-parsed) the message anyway.

## What it recovers

Against this install's own requests, click until the conversation is on screen:

![Before and after, six opens each, on one millisecond scale](./request-open-cost.svg)

| conversation | main window | | popout window | |
|---|---|---|---|---|
| | before | after | before | after |
| 1 KB | 75 ms | 74 ms | 227 ms | 231 ms |
| 685 KB | 166 ms | **119 ms** | 279 ms | 272 ms |
| 1.85 MB | 184 ms | **158 ms** | 334 ms | 325 ms |

The request's own header lands sooner still, which is what makes a click feel
answered: for the 685 KB request it goes from 108 ms to 49 ms, and for the
1.85 MB one from 76 ms to 41 ms.

Underneath, the Markdown parsed per open falls from 6.8 MB over 66 parses to
0.7 MB over 8 for the 685 KB request, and from 5.6 MB over 47 parses to 1.8 MB
over 15 for the 1.85 MB one — one parse per message, plus the handful of review
comments the timeline also renders.

On the bench's own fixture, whose heavy pair is a 1.8 MB conversation switched to
from another of the same weight:

| fixture | before | after |
|---|---|---|
| `bench-light-a` (10 KB) | 91 ms | 93 ms |
| `bench-medium-a` (47 KB) | 90 ms | 94 ms |
| `bench-heavy-a` (1.8 MB) | 218 ms | **161 ms** |

A light conversation is unchanged, because there was never anything there to
save: it was already one cheap parse per message.

## The popout is a different problem

A popout barely moves, and the measurements say why. Of the ~330 ms it takes to
show a heavy request, roughly 90 ms is the entry bundle's own evaluation, another
~90 ms is the route chunk that follows it — `RequestWindow` pulls in
`RequestDetail`, and through it `markdown` and `highlight`, 2.5 MB of JavaScript
whose `registerLanguage` calls alone are ~12 ms — and only the last third is the
request's data and its render. There is no outgoing pane to re-render, so the
saving that the main window gets is not there to get.

Two things would move it, and both are bigger decisions than this change:

- **Ask for the request while the bundle is still evaluating.** The popout knows
  its request id from the URL hash before it has parsed a line of
  `RequestWindow`, yet the first `getTask` goes out at ~64 ms and the
  conversation at ~85 ms. Prefetching at module scope would overlap those round
  trips with the parse, worth perhaps 30 ms — but it needs a cache with an answer
  for the events that arrive between the prefetch and the mount, which
  `useConversation` currently cannot miss because it subscribes before it
  fetches.
- **Keep pasted screenshots out of the message body.** Storing a human's paste in
  the attachments store the way an agent's is stored would take the base64 out of
  the row, out of the two IPC hops, and out of marked entirely. That is a change
  to how a request is stored, with existing rows to migrate, and it is the single
  largest thing left in this measurement.
