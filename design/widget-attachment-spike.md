# Spike: a widget as a Markdown attachment

**Status:** asked, decided, **built**. See §5 for what the review decided and §7
for what shipped. The analysis in §1 to §4 is the spike as written, before those
answers, and §3 is where the review overruled it. Written in response to the
request:

> We currently allow the agent to share a widget with the `serve_widget` tool
> call. I think we can make things more consistent by instead allowing the agent
> to share it simply as an 'image-like' attachment to their comment. Single-file
> html bundles simply become an extension to our Markdown format. […] What do you
> think of this idea? Do we need an explicit protocol in the URI for
> future-proofing? What does this mean for the validations we apply to served
> widgets?

Read [`widget-demos-spike.md`](./widget-demos-spike.md) (what shipped, and why it
shipped as a tool) and [`mcp-contract.md`](./mcp-contract.md) §7 (how a file gets
out of a container and into a message) first.

![Which seams a widget bundle passes through, in each form](./widget-attachment-seams.svg)

---

## The short version

- **Yes, and it was the fourth time rather than the first.** A terminal
  recording already did exactly what the request describes: `![demo](/tmp/demo.cast)`
  is written mid-sentence, copied out of the container like a screenshot, and
  rendered inline as a real React player portalled into a placeholder. Widgets
  reuse that pattern almost verbatim. §2.
- **On the scheme I said no, and the review said yes.** My argument was that
  every other kind is dispatched on the extension alone and the explicitness
  already exists one hop later, in the stored URL's bucket (§3). The review's
  answer is the better one: several future things could take an `.html` as
  input, so the reference has to say which, and since the host writes that word
  into the bucket anyway, the agent may as well write the same word. So a widget
  is `![Sound palette](widget:/tmp/bundle.html)`. §5.
- **The validations barely moved.** Six of the eight checks `serve_widget` made
  were already the shared `checkContainerFile` ones, and the security half of the
  story (the bucket, the `widget:` scheme, the response CSP, the sandbox flags)
  did not move at all. Only two lost their home: `label`, which is the alt text
  now and may be empty, and `height`, which found a new one in `?height=`. §4, §6.
- **`serve_widget` does not survive.** There is one way to attach a widget, and
  the tool, the `widget` table and the strip are gone. A pre-existing row is
  carried into the body of the message it was rendering under. §5, §7.
- **The height has to be declared, and the URL is the only thing that can carry
  it.** The frame cannot measure its own content, and with no row left the stored
  URL is the renderer's only channel, so `?height=` is not a shortcut but the
  mechanism. §6 has the exploration the review asked for, including what the HTML
  side of it could and could not give.

## 1. What a widget travelled through before

Seven seams, from the agent's editor to the frame the human clicks in. The
diagram above is the same list; this is the version with the file names in it.

| # | Seam | Today |
| --- | --- | --- |
| 1 | build | the agent's own toolchain writes one self-contained `.html` |
| 2 | reference | `serve_widget(label, bundle, height?)` |
| 3 | pre-validate, in container | `validateServeWidget` (`mcp-server/server.js`) |
| 4 | copy out, host-side at signal time | `extractWidget` → `storeContainerFile` (`attachments.ts`) |
| 5 | persist | a `widget` row (`db.ts`), keyed to the turn |
| 6 | render | `WidgetStrip` under the message card (`RequestDetail.tsx`) |
| 7 | frame | `widget://{uuid}/index.html?theme=…` (`main/attachment-store.ts`, `WidgetCard.tsx`) |

Seams 1, 4 and 7 would be untouched by the change. Seam 4 already writes exactly
the URL an inline reference would need, into exactly the bucket the frame reads
from, and seam 7 is where the whole security argument of
[`widget-demos-spike.md`](./widget-demos-spike.md) §3 lives. That is the reason
this change is small: it moves the plumbing (2, 3, 5, 6) and leaves the
guarantees alone.

## 2. Is it a good idea?

Yes, and the strongest argument for it is that the pattern is already in the
codebase and already carries the harder case.

**A terminal recording is this feature, for a different payload.** `.cast` is not
an image, not a link chip and not a media element the browser knows: it is a file
that has to be handed to a React component. `markdown.tsx` handles it by emitting
an empty placeholder span (`castHtml`) and letting the `Markdown` component
portal a real `CastPlayer` into each one (`useCastMounts` in `CastPlayer.tsx`).
The comment above that code says why, and it reads like a description of what
this request wants:

> it is *replayed* rather than decoded, so it can't be an element the browser
> knows: what goes into the HTML here is an empty placeholder, and the Markdown
> component portals a real `CastPlayer` into each one.

A widget is the same shape. `WidgetCard` already exists, already takes a stored
`attachment://widget/…` URL, and already does its own lazy mounting; putting it
in a placeholder instead of in a strip is a smaller job than `CastPlayer` was.

**The gains are real, and there are three of them.**

1. *Placement.* This is the one the request names, and it is the one that
   matters: a widget currently lands in a strip below the whole reply, so an
   agent cannot write "here is the palette, and note that the third row is the
   new part" with the palette between the two clauses. Everything else the review
   renders (screenshots, clips, recordings, drawings, doc links) can already be
   placed mid-sentence, so the widget is the odd one out.
2. *One fewer thing to know.* An agent that has just attached a `.svg` and a
   `.cast` by writing them into its reply has to switch mental models to attach a
   widget. The request's phrase "make things more consistent" is exactly right
   about this, and §7 measures the cost of the inconsistency: the natural form is
   currently an error.
3. *One fewer thing to reclaim.* Inline references are garbage-collected for
   free, because `storedAttachmentNames` scans message text for
   `attachment://<bucket>/<name>` and `reclaimAttachments` deletes what nothing
   names any more. The `widget` table needs its own row in
   `ATTACHMENT_REF_COLUMNS` and its own `DELETE` in `deleteTask` to get the same
   treatment. Dropping the table removes both, and removes the class of bug where
   a future table is added and one of those two lists is forgotten.

**The costs are two, and both are about what a row carries that a reference does
not.** A `widget` row holds a `label`, a `height` and a `turn_id`. The alt text
covers the label; the position in the message covers the turn; nothing covers the
height, which is §5's first question. Beyond that, a row is an addressable object
and a reference is not, which is §6.

## 3. Does the URI need an explicit protocol?

> **Overruled in review, and rightly.** The answer below is no; the decision is
> yes, for the reason the last paragraph of this section raises and then
> under-weighs. Read it as the argument that lost, and §5 for the one that won.

**No.** Three reasons, in increasing order of weight.

**The extension is already the discriminator, five times over.** Neither the
in-container validator nor `attachments.ts` looks at anything else. Both are a
chain of extension tests: `.cast` before `.webm|.mp3|.wav` before the image
table, in the image pass; `.excalidraw` before clips before `.md`, in the link
pass. Adding `.html` to that chain is the same edit that added each of the others,
and a scheme prefix would make widgets the only kind that is dispatched
differently, which is a strange price to pay for consistency.

**A prefix is a name the agent has to know, and this repo removed the last one on
purpose.** [`mcp-contract.md`](./mcp-contract.md) §7 records it plainly:

> There is a **single** attachment mechanism: an **absolute** path to a file in
> the container. The agent no longer inlines `data:` base64, and there's no
> `sandbox-file:` prefix.

The in-container validator still carries a targeted rejection for
`sandbox-file:`, precisely because agents kept writing a scheme that had been
taken away. Reintroducing one for widgets would be re-learning that.

**The explicitness already exists, one hop later, where it is actually useful.**
The agent writes a path; the host rewrites it to
`attachment://widget/{uuid}.html`, and *that* URL is where the kind is recorded.
The bucket is the protocol: it is what `WidgetCard.widgetFrameUrl` matches on,
what decides a bundle may be served over `widget:` at all, and what
`main/attachment-store.ts` keys the CSP off. Because the bucket is assigned
host-side it can be changed, split or versioned without touching a single
agent-facing string, which is the property "future-proofing" is asking for. A
scheme in what the agent types would put the same information in the one place we
cannot change without a migration of every stored message.

The honest counter-argument: `.html` is a *general* type in a way `.excalidraw`
and `.cast` are not, so a future "render this HTML as a document, do not execute
it" would collide. That is worth a sentence rather than a scheme. If that day
comes, the discriminator can be the bucket the host assigns (a `doc` HTML bucket
beside the `widget` one) driven by which tool or field the reference arrived in,
and no already-stored message changes meaning.

That last paragraph is where this section goes wrong, and the review said so:
"which tool or field the reference arrived in" is exactly the information a
Markdown attachment does *not* carry. Once `serve_widget` is gone every kind
arrives through the same free-text field, so there is nothing left for the host to
infer a bucket from except the reference itself. The extension cannot do it,
because it is the one extension that is ambiguous. Writing the word is therefore
not redundancy with the bucket; it is the only thing that could ever populate
it.

## 4. What it means for the validations

Every check `serve_widget` makes today, and where each one lands if a widget
becomes an attachment. "Shared" means the check already exists for every
copied-out attachment and would apply unchanged.

| Check | Today | As an attachment |
| --- | --- | --- |
| not a URL / not a reserved scheme | `validateServeWidget`'s `^[a-z]+:` test | shared (`rejectReservedImageSrc`, which also names `data:`, `sandbox-file:` and `attachment:`) |
| ends in `.html` | `validateServeWidget`, with the directory and bare-`.js` hints | becomes the *dispatch*: the extension is what routes it to the widget arm |
| absolute path | `checkContainerFile` | shared, same function |
| the file is really there | `checkContainerFile` | shared, same function |
| it is a file, not a directory | `checkContainerFile`'s `isFile()` | shared, same function |
| ≤ 2 MB | `validateServeWidget`, re-checked after `checkContainerFile`'s 15 MB | one extra arm, exactly as `.cast` does it (`checkContainerCastFile`) |
| copy-out ceiling, host-side | `WIDGET_OPTS.maxBytes` in `extractWidget` | same constant, reached through `extractAttachments` instead |
| `label` non-empty | `validateServeWidget` | **lost**: the alt text may be empty |
| `height` is a number, clamped 180-420 | `validateServeWidget` plus `insertWidget` | **no slot** at the time of writing; §6 found it one, `?height=` on the same URI |

Nothing in the security half of the story is on that list, and that is the point
worth taking away. The bucket, the `widget:` scheme, the response CSP
(`default-src 'none'; connect-src 'none'`), `sandbox="allow-scripts"` and
`allow=""` are all seam 7, downstream of how the reference was written. A bundle
attached inline is served by the same handler, at the same opaque origin, under
the same policy, and is exactly as unable to reach the network, the store or the
parent window as it is today.

Two notes on the two that change:

**An empty label is fine, but the "widget" note is not optional.** The label is
just a name on the card; the anti-spoofing chrome that
[`widget-demos-spike.md`](./widget-demos-spike.md) §3 asks for is the separate
`widget-card-note` that reads "widget", and it must keep rendering when the alt
text is empty. Worth saying out loud because "the label is the caption" makes it
sound like the header is decoration.

**The two hints must survive the move.** `validateServeWidget`'s best line is the
one that names the two mistakes the tool invites, a directory and a bare `.js`
bundle. Under extension dispatch, a `.js` path would stop reaching the widget arm
at all: it would fall through to the image check and come back as "unsupported
image type", which is true and useless. (The scheme the review chose in §5 fixes
this for free: it routes the reference *before* the extension is looked at, so
`.js` and a directory reach the widget arm and get the widget wording.)


## 5. What the review decided

Three answers, and one of them overturns §3.

**`serve_widget` does not survive.** One way to attach a widget, and it is the
Markdown one. The tool, the `widget` table, `WidgetStrip`, the table's entry in
`ATTACHMENT_REF_COLUMNS` and its `DELETE` in `deleteTask` are all gone, and a
pre-existing row is carried into the body of the message it was already rendering
under rather than being left behind (`db.ts`'s `migrateWidgetRowsIntoMessages`).
This is the version that collects the store-lifetime win in §2: a reference in a
message body is reclaimed by the text scan every other attachment is reclaimed
by, so there is no second list to keep in step.

**The agent writes the scheme.** `![Sound palette](widget:/tmp/bundle.html)`. The
reason §3 missed is above: with the tool gone, every kind arrives through the same
free-text field, so nothing but the reference itself can say which of the things
that take an `.html` this one is. The word is the same one the bucket uses, so
what the agent writes and what Greenhouse stores agree, and the host is still free
to split or version the bucket without changing what agents type.

**The height rides on the same URI**, as `?height=`. §6 is the exploration behind
that.

**One slash, and why that is the whole URI.** `widget:/tmp/bundle.html?height=380`
looks short next to `attachment://` and `widget://`, but it is a complete and
ordinary URI: RFC 3986 lets the part after the scheme be a `path-absolute` with no
authority at all, which is exactly the shape of the minimal `file:/etc/passwd`
form. Node's own parser reads it as scheme `widget`, host `""`, path
`/tmp/bundle.html`, query `height=380`. The authority-free reading is the one that
makes sense here, because a path inside the agent's container has no host to name.

The obvious objection is that a browser's address bar always shows `file:///`, and
the answer is that `file` is one of a fixed handful of **special schemes** in the
WHATWG URL Standard (with `http`, `https`, `ws`, `wss` and `ftp`), which are always
*serialized* with `//` and an authority even when the host is empty. It is a
serialization rule, not a validity one: RFC 8089 calls `file:/path` the minimal
representation and blesses it, and feeding `file:/etc/passwd` to Node's parser
returns `file:///etc/passwd` (it even drops a `localhost` host). `widget:` is not
on that list, so it round-trips exactly as written, which is why `widget:/…` stays
one slash while `file:/…` does not.

The other two URIs in this feature *do* carry an authority, and that is the same
rule rather than a different one: an authority is there when something needs to
sit in it. `attachment://img/{uuid}.png` puts the **bucket** there and
`widget://{uuid}/index.html` puts the **bundle's uuid** there, and both are read
straight off `u.hostname` (`app/src/main/attachment-store.ts`). For the widget
scheme that is load-bearing rather than tidy: the host *is* the origin, so a uuid
per host is what makes two widgets two origins. Both are also registered
`standard: true` with Chromium (`registerSchemesAsPrivileged`), which is what
gives them a host component to use at all. A container path has no such thing to
name, and `widget:/tmp/…` never reaches a browser anyway, since the host rewrites
it away at signal time.

That is also why the reference is *parsed* rather than cut at the first `?`. Two
slashes start an authority, so `widget://tmp/x.html` genuinely means the host
`tmp` and the path `/x.html`, and reading it as the file `/tmp/x.html` would make
`widget://` a spelling with two meanings. It is refused in-container with the
one-slash fix spelled out. `widget:///tmp/x.html`, the empty-authority spelling,
is the same path as the one-slash form and is accepted. Parsing also gets two
details string-cutting gets wrong for free: a `#fragment` stays out of the
filename, and a percent-escape decodes, so a bundle whose name has a space in it
can be referenced at all.

## 6. Where the height comes from

The review asked whether the HTML spec could carry this, or whether a query
parameter was needed. Three findings, in the order that settles it.

**The frame cannot measure its own content, so the height has to be declared.**
This is the answer to the most attractive version of the question, "can the widget
just be the right height?", and it is no for the same reason widgets are safe. The
frame has no `allow-same-origin`, so the document inside it is at an opaque origin
and exposes nothing to its embedder: no `contentDocument`, no `ResizeObserver`
across the boundary. Iframes have no intrinsic content sizing in any shipped
browser. The one channel that remains is `postMessage`, and the deliberate absence
of a listener for these frames is a stated security property
([`widget-demos-spike.md`](./widget-demos-spike.md) §3, and the comment in
`WidgetCard.tsx` says so). Buying a self-sizing frame would mean giving that up.

**Whatever declares it, the number reaches the renderer on the URL.** This is what
makes the question smaller than it looks. Once the `widget` table is gone, the
renderer holds exactly one thing about a widget: the `attachment://widget/…` URL
in the message body. So the stored URL carries the height no matter which end
declares it, and a `<meta>` in the bundle would only be a *source* for a query
parameter that has to exist anyway, never a replacement for it.

**So the remaining choice is the source, and the reference wins it.** A
`<meta name="greenhouse-widget-height">` read host-side at copy-out is the
HTML-spec-shaped option (`<meta name>` is the spec's own extension point, and
`<meta name="viewport" content="height=…">` is the closest existing thing to a
document declaring its own height, though browsers have ignored that key for
years, so we would be borrowing a spelling rather than a behaviour). Against it:
it means parsing agent-written HTML on the host for one integer, the number
becomes invisible in the message the human is reading, and changing it means
rebuilding and re-copying a bundle rather than editing a string. The reference
costs none of that, and now that the agent writes a scheme, the reference *is* a
URI, so the query string is where a parameter about a resource reference already
belongs. `?height=380`, clamped to 180-420 host-side at rewrite time, so the
renderer can read the stored URL at face value.

Two details worth having written down, both of which were real bugs before they
were details. An absent or empty `?height=` is not a height of zero: `Number('')`
is `0`, which clamps to the *minimum*, so the emptiness has to be caught before
the number is, in all three places that read it. And the height must not leak into
the frame's own URL: what the bundle receives is `?theme=light|dark` and nothing
else.

## 7. What shipped

The seam map at the top of this document answers "which parts moved". This one
answers the other half, which is what actually happens to a single reference
between the agent writing it and the human clicking the frame, and where each of
the three URI shapes of §5 lives:

![One widget reference, from the agent's reply to the human's frame](./widget-attachment-flow.svg)

| Seam | Before | After |
| --- | --- | --- |
| reference | `serve_widget(label, bundle, height?)` | `![label](widget:/tmp/x.html?height=380)` in any free-text field |
| pre-validate | `validateServeWidget` | `checkContainerWidgetFile`, off the image pass's new `widget:` arm |
| copy out | `extractWidget` | a branch of `extractAttachments`, same bucket, same 2 MB ceiling |
| persist | a `widget` row keyed to the turn | the message body itself |
| render | `WidgetStrip` under the card | a placeholder portalled in place (`markdown.tsx` → `WidgetCard`) |
| frame | `widget://{uuid}/index.html?theme=` | unchanged |

The **frame is untouched**, which was the point of §1's seam map: the scheme, the
response CSP, `sandbox="allow-scripts"`, `allow=""` and the lazy mount are all
exactly what [`widget-demos-spike.md`](./widget-demos-spike.md) measured. A bundle
attached inline is served by the same handler, at the same opaque origin, under
the same policy, and is exactly as unable to reach the network, the store or the
parent window as it was.

The **validations** landed as §4 predicted, with two additions. `.js` and a
directory still answer with the widget wording rather than falling through to
"unsupported image type", because the extension check now runs *after* the scheme
has already routed the reference. And two references that used to fail badly now
fail well: an `.html` written **without** the scheme is told to add it (rather
than being handed the list of image types), and a widget written as a **link**
instead of an image is refused outright, because it would otherwise pass every
check and reach the human as literal Markdown source.

The **label** is the alt text and may be empty, as §4 said. The card falls back to
"Widget", and the separate strip that reads "widget", which is the anti-spoofing
chrome, renders either way.

Two things are worth knowing that the analysis did not predict:

- **The seed for the capture harness became the demonstration.**
  `app/scripts/screenshot-widget-seed.mjs` used to insert a `widget` row; it now
  writes the reference into the middle of a real submission with prose on both
  sides, which is exactly the thing this change is for. It also seeds the app's
  light/dark mode now (`GH_WIDGET_THEME`, dark by default), since a capture of a
  widget is mostly a capture of how the bundle's own CSS answers `?theme=`.
- **`carriesDemos` outlived its widget half.** It still decides which message a
  turn's *previews* hang off, so it stays; its tests moved to
  `PreviewCard.test.tsx`, where they are no longer named after the feature that
  stopped needing them.
