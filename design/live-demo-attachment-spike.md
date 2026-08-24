# Spike: a live demo as a Markdown attachment

**Status:** asked, decided, **built**. §12 is what the review decided and what
shipped, including the two places the analysis below was overtaken: the archive is
a **tar**, not a zip, and the reference carries the scheme *without* requiring an
extension. Everything from §1 to §11 is the spike as written, before those
answers. What runs is documented in [`live-preview.md`](./live-preview.md). The
request:

> I want to go towards a setup where we don't have special kinds of things that
> the agent 'serves'. It just attaches files to its messages. That feels like a
> very powerful paradigm. […] I think live demo's need to be an agreed upon
> zip-file format that contain a Containerfile, and any other file it needs to
> build a fully working image. Yes, that means that live demos can now be
> started, even when their mother container has been long gone. […] For clarity,
> I think we need to require the extension to be '.demo.zip', while it is just a
> regular zip-file. But let's consider this of course and think of alternatives.

Read [`widget-attachment-spike.md`](./widget-attachment-spike.md) first (the same
move, made for widgets, and the source of every rule this reuses), then
[`live-preview.md`](./live-preview.md) (what a live demo is today) and
[`live-revision-spike.md`](./live-revision-spike.md) (the machine that already
builds a Containerfile and serves it on a port).

![What each form of live demo depends on, and what destroys it](./live-demo-lifetime.svg)

---

## The short version

- **Yes, and the motivating sentence is literally true today.**
  `launchPreview` refuses outright once a request is integrated: "the demo
  container was removed when this request was adopted/merged". A demo is the one
  artifact in the review that dies, and it dies exactly when the work lands. §2.
- **The machinery is already written.** `LiveRevisionManager` builds a
  standalone Containerfile, publishes one loopback port, hands the container its
  port in an environment variable, streams the build log to a box in the UI, and
  reclaims the container and then the image on the timers in Configuration →
  Containers. An attached demo changes where the build context comes from and
  reuses the rest. §7.
- **On the archive I said zip, and the review said tar.** Everything below
  analyses the zip the request proposed; what shipped is a **tar**, and it is the
  better answer for a reason the analysis missed entirely: `podman build -f
  Containerfile -` takes a tarball on stdin *as the build context*, so nothing is
  extracted host-side at all, and §8's whole question about which zip reader to
  use stops existing. §12.
- **On the naming I said scheme *and* extension, and the review said scheme
  alone.** So it is `![Inbox](demo:/tmp/demo.tar.gz?path=/inbox)` and the filename
  is the agent's business, sniffed by magic bytes. Read §3's `.demo.zip` as the
  argument that lost on both counts. §3, §12.
- **The stored name must have one extension**, and that finding survived the
  format change: measured, not guessed, a two-part extension defeats the store's
  own name pattern in three places, so such a demo would be both unservable and
  unreclaimable. It is why the archive is stored as `{uuid}.tgz`. §10.
- **Yes to a poster in the archive**, at `poster.{png,jpg,webp}` in its root,
  extracted at signal time into the ordinary `img` bucket. The card needs
  something to show before the first build, and pulling it out host-side means
  nothing in the renderer has to read an archive. §5.
- **The URL carries `?poster=` and `?path=`, and deliberately no port.** Handing
  the container its port the way a Live Revision gets one removes the single
  most common way a live demo fails today. §4.
- **The honest cost is a rebuild.** A demo of purpose-built UI work is a 1 KB
  archive, an 8 second first build and 2.5 seconds thereafter. A demo that needs the
  project's whole warm toolchain is minutes and gigabytes, and today's
  `serve_preview` gets that for free by running inside the container the agent
  already worked in. That trade is the one thing I want decided rather than
  assumed. §9, §11.

## 1. What a live demo travels through today

Six seams, from the agent's build to the human's iframe.

| # | Seam | Today (`serve_preview`) | As an attachment (as proposed, i.e. a zip) |
| --- | --- | --- | --- |
| 1 | build | the agent starts a server in its own container | the agent writes a Containerfile and zips it with whatever it copies in |
| 2 | reference | `serve_preview(label, command, port, path?, poster?)` | `![label](demo:/tmp/x.demo.zip?path=/inbox)`, anywhere in any free-text field |
| 3 | pre-validate, in container | `validateServePreview` (port in range, poster is a real file) | a new arm of the image pass: the zip parses, holds a Containerfile, has a FROM |
| 4 | copy out, host-side at signal time | `extractPoster` copies the poster only | `extractAttachments` copies the zip, and the poster out of the zip |
| 5 | persist | a `preview` row, keyed to the turn | the message body itself |
| 6 | launch | thaw the task container, exec the command in it, health-check the port | build the zip into an image, run it unprivileged, health-check the port |

Seam 6 is where the whole character of the change sits. Today a launch is an
`exec` into a container that still holds the agent's checkout, its
`node_modules` and everything else the agent installed while working, which is
why `serve_preview` can be as cheap as `bun run dev` and why it cannot survive
the container being destroyed. A zip inverts both halves: nothing is inherited,
so nothing is lost either.

## 2. Is it a good idea?

Yes, and there are four gains rather than the one the request claims.

**A demo currently dies at the moment the work lands.** This is the gain the
request names, and the code is blunter about it than the request is:

```js
if (task.adopted_sha || ['ADOPTED', 'MERGED'].includes(task.lifecycle)) {
  throw new Error('the demo container was removed when this request was adopted/merged');
}
```

Every other artifact in the review outlives the request it was attached to,
because the attachments store is global and is only ever reclaimed when nothing
names a file any more. A screenshot from March still renders. A live demo from
yesterday is already gone. Adopting a request is also the moment its demo
becomes most interesting, since that is when somebody may want to know what the
change actually did.

**A demo can be placed in a sentence.** Previews render as a strip of cards
under the submission message, so an agent cannot write "here is the old flow,
and here is the new one" with a demo between the clauses. This is the same gain
the widget move collected, and the same reasoning applies: everything else the
review renders can be placed mid-sentence, so the ones that cannot are the odd
ones out.

**A demo stops being a per-turn thing.** A `preview` row is keyed to the turn
that advertised it, which is why the cards hang off that turn's submission. A
reference in a message body can go in a review-comment reply, a clarifying
question, or a side question's answer, none of which can carry a demo today.

**One fewer thing to reclaim.** The `preview` table needs its own row in
`ATTACHMENT_REF_COLUMNS` and its own `DELETE` in `deleteTask`. A reference in a
message body is collected by the text scan every other attachment is collected
by. This is worth naming because it is the class of bug the widget move removed:
two lists that have to be kept in step, and nothing that fails if they are not.

**Against all of that, one real loss, and it is not small.** A `serve_preview`
command runs inside the task's own container, so it inherits a built tree and an
installed toolchain for free. A zip inherits nothing and has to build a world.
For purpose-built UI work that is a rounding error (§9), but for "let me show
you the actual application" it is the difference between two seconds and several
minutes. Greenhouse's own product is an Electron app, which cannot be served
over HTTP at all without the VNC stack that
[`.greenhouse/live-revision/Containerfile`](../.greenhouse/live-revision/Containerfile)
spends 90 lines assembling. An agent asked to demo this repo through a zip would
have to put that stack in the zip, and copy in a source tree to build. That case
is what Live Revision exists for, and it already survives adoption, so the
squeeze on `serve_preview` comes from both sides at once. §11 asks what to do
about it.

## 3. The format, and the alternatives

> **Overtaken in review, twice.** The archive is a **tar**, not a zip (§12 has
> why, and it is a better reason than any below), and the answer to the question
> this section asks is **B** rather than the C it recommends: the scheme alone,
> with no extension required. Read it as the argument that lost.

The request proposes a required `.demo.zip` extension and asks for alternatives.
There are three real candidates.

**A. `![label](/tmp/x.demo.zip)`, the extension alone.** This is the request as
written. It is the way every attachment except a widget is dispatched, and the
double extension genuinely does disambiguate in a way a bare `.zip` would not.
What it cannot do is carry a query. The image pass reads a src as an opaque
string, so `?path=/inbox` appended to a bare path is not parsed but guessed at,
and the guess is wrong for any filename that legitimately contains a `?`. Every
other src in the protocol is a path or a URI, never a path with a query stapled
on.

**B. `![label](demo:/tmp/x.zip)`, the scheme alone.** Consistent with the widget
(the only other executed attachment), a real URI, and it routes the reference
before the extension is looked at, which is what gives the good error messages:
a directory, a `.tar.gz`, or a bundle the agent forgot to zip all reach the demo
arm and get demo wording instead of falling through to "unsupported image type".

**C. Both, which is what I recommend:**
`![Inbox](demo:/tmp/inbox.demo.zip?path=/inbox)`.

They answer different questions, so this is not belt-and-braces. The **scheme**
is what Greenhouse dispatches on and what makes the reference a URI it can
parse. The **extension** is a naming rule the validator enforces so the file the
agent writes says what it is on sight, which matters in a container full of
`.zip` files and in the copy the human can save out of the store. If only one
can stay, keep the scheme: it is the half that makes the mechanism work, where
the extension is the half that makes it legible.

One thing to be clear about: none of this requires the *stored* file to keep the
double extension, and §10 measures why it must not.

## 4. What the URL carries

Three things ride along, and one deliberately does not.

| | Where it comes from | Why |
| --- | --- | --- |
| label | the alt text | as a widget's is |
| `?path=` | the agent | today's `serve_preview.path`: the initial path the frame opens |
| `?poster=` | Greenhouse, host-side | the poster extracted out of the zip (§5) |
| ~~port~~ | nowhere | see below |

**The port stops being the agent's business.** Today `serve_preview` takes a
`port`, requires it to sit in 30000-30010, and requires the command to bind
`0.0.0.0` rather than localhost. Both of those are ways for a demo to fail after
the turn has ended, and the second is common enough that `launchPreview`'s
timeout message exists to explain it. A Live Revision does not have the problem,
because it is handed `$LIVE_REVISION_PORT` and publishes exactly one port. A
demo zip should be handed `$DEMO_PORT` the same way. That removes a field from
the contract and a whole failure mode with it, and it is the sort of thing worth
doing while the contract is being redrawn anyway.

The stored URL is therefore
`attachment://demo/{uuid}.zip?poster=attachment://img/{uuid}.png&path=/inbox`,
which `new URL()` takes apart exactly as the widget's stored form is taken
apart: bucket in the host, name in the path, the rest in the query.

## 5. The poster

**Yes, allow one, at a set path in the zip root: `poster.png`, `poster.jpg` or
`poster.webp`.**

The card has to show something before the first launch, and after a build has
failed, and the poster is that something today. Reading it out of the zip at
signal time and putting it in the ordinary `img` bucket is what keeps it cheap:
the renderer never learns what a zip is, the poster is an ordinary attachment
that renders in an ordinary `<img>`, and the existing reclamation scan finds it
(§10) with no change.

A set path beats a field naming it. A field would have to be validated against
the zip's contents anyway, and the whole appeal of the format is that the zip is
the unit: one file to write, one file to attach, no second reference to keep in
step with it.

Two smaller calls inside this one. The poster should be **optional**, since a
demo of something with no interesting first frame is a real case and a dashed
placeholder is what the card already does without one. And it should **not** be
required to be in the image: the poster is Greenhouse's, not the demo's, and my
prototype confirmed that a `poster.png` sitting in the build context is simply
not in the built image unless the Containerfile copies it (§9).

## 6. How it is displayed

Like a widget in structure, like a preview in behaviour.

`markdown.tsx` matches the `demo` bucket, emits an empty placeholder span where
the reference was written, and the `Markdown` component portals a real card into
it. That is the arrangement a terminal recording and a widget already use, for
the reason that neither can be an element built from a URL.

What the card holds is today's `PreviewCard` with one addition. The poster with
a launch overlay, and clicking it opens the same fullscreen `PreviewModal` that
a preview and a Live Revision already share. The addition is that a demo zip's
first launch is a **build**, which a preview's launch never is, so the modal
needs the build log box the Live Revision launcher already has
(`BuildLogFeed`, and the run log that follows it in the same box). A human
watching a two minute build with only a spinner would reasonably conclude it
had hung.

Height is not a question here, unlike a widget: the frame is a fullscreen modal
rather than an inline box, so there is nothing to declare.

## 7. Build, run, reclaim

`LiveRevisionManager` (`orchestrator/src/live-revision.js`) already does all of
this, and a demo zip differs from a Live Revision in exactly one place: where
the build context comes from. A Live Revision stages the revision's whole tree
with `materializeRevision`; a demo would extract the zip. Everything after that
line is shared behaviour worth listing, because the list is the argument for
reusing it rather than writing a second one:

- one image per bundle, tagged by a content hash, so relaunching is a cache hit
- serialized per key, so two windows pressing Launch wait on one build
- `podman build --format docker`, then `podman run -d` unprivileged with
  `--device /dev/fuse` and any GPU the human passed through
- one published loopback port from the shared `host_port` reservation pool
- the build log and then the container's own output streamed into one box
- a container reclaimed shortly after the human closes the modal, and the image
  after the longer retention, both on the Configuration → Containers timers
- `stopAll()` on shutdown, so nothing outlives the app that started it

The build context question does have a second answer worth naming, which I am
**not** recommending: the zip could be overlaid on the request's tree rather
than being the whole context, which would let a small zip demo the real repo.
It fails on the property that motivates the format. A zip overlaid on a tree is
launchable only while that tree can still be resolved, so the demo would go back
to depending on the request's own state, and "self-contained" would become
"self-contained except for the part that matters". Live Revision is the
tree-context feature, it exists, and it already survives adoption.

## 8. Security posture

The one thing that genuinely changes is that a `podman build` runs
agent-authored `RUN` lines on the human's machine, where today's preview only
ever execs inside a container that already exists. That reads alarming until you
notice it is already the case: `LIVE_REVISION_SOURCE_KINDS.task` resolves a
`task` source at `task.head_commit`, so pressing Launch on a request today
builds a Containerfile the agent wrote on its branch, host-side, with network.
A demo zip is the same privilege reached through a different door.

What holds either of them safe is the run posture rather than the source, and
[`live-revision-spike.md`](./live-revision-spike.md) §7 already argues it: no
privilege, no repo mount, no credential, one loopback-bound port, and reclaimed
on a timer. That is strictly *less* than today's `serve_preview` gets, since
that one runs its command inside a `--privileged` container with the clone
mounted and Docker-in-Docker available.

> **The rest of this section was overtaken** (§12). Both of the questions below
> are about extracting an archive host-side, and the tar that shipped is never
> extracted: `podman build … -` accepts a tarball on stdin *as* the build context,
> so the stored bytes go straight to podman. That leaves no reader to choose and
> no staging directory for a traversing entry name to escape, since an entry is
> only ever a key nobody looks up. The sixty lines that did get written read one
> entry back out, over `zlib.gunzipSync` and the tar header layout. What survives
> unchanged is the last point below: a human's own dropped archive stays a
> filename chip, because launchability follows the bucket.

Two boundaries to keep, both of which fall out of the existing rules rather than
needing new ones. A zip must be **extracted with a containment check**, since a
zip entry named `../../etc/x` is the format's oldest bug; whatever reads the zip
has to refuse an entry that does not resolve inside the staging directory, the
same explicit containment `attachmentFile` applies to a name before serving it.
And a **human's** own dropped `.demo.zip` should stay a filename chip in the
`file` bucket rather than becoming launchable: the `demo` bucket is written only
by the copy-out, so launchability follows the bucket and nothing has to be
checked at launch time.

Reading the zip is the one place where there is no existing answer to reuse. The
orchestrator has one npm dependency on purpose and Node has no zip reader, so
the candidates are a fourth shelled-out host binary (`unzip`, which is present
almost everywhere but would be a hard requirement rather than a graceful
absence like `rg`'s), or about eighty lines of pure Node over `zlib.inflateRaw`,
which is enough for the stored and deflated entries a zip writer actually
produces. I lean to the latter, because it cannot be missing on someone's
machine and because it puts the containment check in our own code where the
store's other one already lives. §11 asks.

## 9. What it costs

Measured in a task container on this machine, building and serving two real
bundles rather than estimating. Times are wall clock; "cold" includes pulling
the base image, which is what a human's genuine first launch pays.

| | zip | build, cold | build, warm | run to first byte | image |
| --- | --- | --- | --- | --- | --- |
| static page, `python:3.12-alpine` | 4.9 KB | 7.3 s | 1.9 s | 0.59 s | 51 MB |
| API + page, `node:22-alpine`, `npm install express` at build time | 1.0 KB | 12.0 s | 3.5 s | 0.39 s | 178 MB |

Three things follow from those numbers.

**The attachment ceiling is a non-issue for a well-formed demo.** Both zips are
about a kilobyte, because a Containerfile fetches rather than carries. Even the
pathological case is survivable: this repo's whole source tree, `.git` and
`node_modules` excluded, is 8.9 MB on disk and would compress to a few MB, which
is inside the ordinary 15 MB copy-out ceiling. So the demo bucket should take
the standard 15 MB, not the widget's 2 MB: a widget's tighter limit exists
because the review parses and runs the whole file on every render, and a zip is
read once, on demand.

**A relaunch is about as cheap as today's preview.** 1.9 to 3.5 seconds of
cached build plus half a second of start, against a `podman start` plus an exec
plus a health check. Nobody will notice which one they are using.

**The first launch is where the difference lives**, and 8 to 12 seconds is fine.
What is not fine is the case §2 ends on: a demo that has to rebuild the
project's whole toolchain pays minutes and gigabytes on that first launch, every
time the image retention has expired.

## 10. What breaks if we are careless

Three regexes in the existing store assume a name has exactly one extension,
and `.demo.zip` has two. Verified by running them rather than by reading them:

```
path.extname('/tmp/x.demo.zip')                    → '.zip'
storedAttachmentNames('attachment://demo/u.demo.zip') → ['u.demo']    ← leaks
storedAttachmentNames('attachment://demo/u.zip')      → ['u.zip']     ← correct
attachmentFile allow /^[a-f0-9-]+\.[a-z0-9]+$/ ('u.demo.zip') → false ← unservable
```

So a demo stored as `{uuid}.demo.zip` would be a file the main process refuses
to serve and the reclamation scan can never name, which is to say an
unlaunchable demo that also never goes away. Storing it as `{uuid}.zip` avoids
all three, needs no change to any of them, and is free: `storeContainerFile`
derives the extension with `path.extname`, which already answers `.zip`. The
bucket is what says it is a demo, exactly as the `widget` bucket says a
`{uuid}.html` is a bundle rather than a document.

The same check settles the poster's spelling. A poster named in the query as a
bare `?poster=u.png` is invisible to the reclamation scan and would leak on
every deleted request; named in full as
`?poster=attachment://img/u.png` it is found, because the scan is a global regex
over the whole text and does not care that the reference sits in a query:

```
storedAttachmentNames('attachment://demo/a.zip?poster=attachment://img/b.png&path=/inbox')
  → ['a.zip', 'b.png']
```

The URL is uglier for it. The alternative is a bare name plus a widened scan,
which trades ugliness in one string for a second thing to keep in step, and the
widget move was worth making largely because it removed one of those.

## 11. What I need decided

1. **Does `serve_preview` survive?** The widget move deleted `serve_widget`
   outright, and one way to do a thing is the better rule. But §2's loss is
   real: killing `serve_preview` takes away the demo that runs in the warm
   container, and for a project with no Live Revision configured there would be
   nothing left that can show a whole running application cheaply. Delete it,
   keep both kinds, or delete it and accept that the answer to "demo the whole
   app" is "configure a Live Revision"?
2. **Scheme, extension, or both?** §3 recommends both, with the scheme as the
   load-bearing half. This is the same question the widget move answered with a
   scheme, so the answer probably wants to match it deliberately rather than by
   accident.
3. **Reading the zip: our own eighty lines, or a shelled-out `unzip`?** §8. The
   only place this feature needs code with no existing analogue in the repo.
4. **`$DEMO_PORT`, dropping the `port` field?** §4. It removes a failure mode,
   and it makes the demo contract read like the Live Revision one, but it is a
   contract change beyond what the request asked for.

My own answers are §3C, `{uuid}.zip` storage, a poster at `poster.*` in the zip
root, `?poster=` and `?path=` in the URL, `$DEMO_PORT`, the pure-Node reader, and
a 15 MB ceiling. The first question is the one I would not guess at.

---

## 12. What the review decided, and what shipped

Four answers, two of which overtook the analysis above.

**`serve_preview` does not survive.** "Users will be disappointed when they get
these because they die with the end of the request. They must go." So the tool,
the `preview` table, `PreviewStrip`/`PreviewCard`, `launchPreview`/`stopPreview`/
`closePreview`, the table's entry in `ATTACHMENT_REF_COLUMNS` and its `DELETE` in
`deleteTask` are all gone, exactly as `serve_widget` went. A pre-existing row
cannot become a demo — there is no archive anywhere, only a command that needed a
container nobody has — so the migration keeps the one durable thing such a row
held, its **poster**, by writing it into the message the card hung under, and
drops the table (`migratePreviewPostersIntoMessages`). §2's regression stands as
described: "demo the whole application cheaply" is now a Live Revision's job.

**The scheme, and *not* the extension.** §3 recommended both; the review chose the
scheme alone, matching the widget decision deliberately rather than by accident.
The name is **`demo:`**, which is the word the bucket uses, so what the agent
writes and what Greenhouse stores name the same kind. That leaves the filename
entirely the agent's business, which is why the archive is identified by its
**magic bytes** (gzip's `1f 8b`, tar's `ustar` at offset 257) rather than by what
it is called: `demo.tar.gz`, `demo.tgz` and a name with no extension all work.

**A tar, not a zip**, and this is the answer that made §8's question disappear
instead of answering it. The review was not settled on zip and asked about tar,
and tar turns out to be the format `podman build` can already read: `podman build
-f Containerfile -` takes a **tarball on stdin as the build context** and sniffs
its own compression (verified against podman 4.3.1 before committing to it). So
nothing is extracted host-side at all. There is no library, no fourth host binary,
and the format's oldest bug has nowhere to land, because an entry named
`../../etc/passwd` is a key nobody looks up when nothing writes entries to disk.
The only thing read out host-side is the `Containerfile`, and that takes about
sixty lines of Node over the tar header layout (`demo-archive.js`), so that "your
archive has no Containerfile" is a sentence rather than podman's complaint about a
context. `zip` was also never in the sandbox image, where `tar` always has been.

**`$DEMO_PORT`, and the agent's container stops publishing anything.** The port
field is gone as §4 proposed, and the review took it further: "with this move we
can drop the port allocation of the actual agent machine." Every task container
used to publish `30000-30010` to a persistent per-task host block whether it ever
served a demo or not, because a publish is fixed at `podman run` time. That block,
`task.host_port_base`, `allocateHostPortBase`, the `previewPortMin`/`Max` config
and the legacy-container recreate path that existed to keep those ports
re-bindable are all gone. The pool itself stays, now serving one port per launched
Live Revision or demo.

Two things worth knowing that the analysis did not predict:

- **The launcher was already written, twice over.** A demo is a
  `{kind:'demo', url}` source in `LIVE_REVISION_SOURCE_KINDS`, and
  `LiveRevisionManager` builds and serves it: the image cache, the per-key build
  serialization, the port reservation, the build-log feed, the two reclamation
  countdowns and the modal are all shared, and the kinds differ in exactly three
  marked places (which image name, which build step, which environment variable
  carries the port). The renderer's side is the same story — `DemoCard` drives the
  same `launchLiveRevision` IPC and reads the same `live_revision:status` events as
  the Live Revision button. That name is now slightly wider than what it says; the
  alternative was a rename across some forty call sites in a change this size, and
  the shared comment at the top of the class was judged the better trade.
- **The capture harness runs the real thing.** `app/scripts/screenshot-demo.sh`
  seeds a real archive into a real store, launches the built app, and presses
  Launch, so a `.gif` of it is a real `podman build` and a real container
  answering — which also makes it the regression test for the parts no unit test
  reaches (the privileged scheme, the modal, the build-log feed).
- **§10's measurement earned its keep in an unexpected place.** The `.demo.zip`
  double extension was dropped along with zip, but the finding behind it survives
  as the reason the *stored* file is `{uuid}.tgz` rather than `{uuid}.tar.gz`, and
  as the reason the poster is named in the query as a whole `attachment://` URL
  rather than a bare filename. Both are now pinned by tests.
