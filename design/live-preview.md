# Live Demos: Design

Let a submitting agent hand the human a **runnable** demo of its work, embedded
in the review, alongside (or instead of) a static screenshot. The human launches
it on demand, interacts with the real thing, and can open it in a normal browser.

A demo is an **attachment**: the agent builds a tar archive carrying its own
Containerfile and whatever that copies in, and references it in any free-text
field the way it references a screenshot.

```
Here's the new inbox: ![The new inbox](demo:/tmp/demo.tar.gz?path=/inbox). Try the filter.
```

> Companion to [`mcp-contract.md`](./mcp-contract.md) §7 (how a file gets out of a
> container and into a message) and
> [`live-revision-spike.md`](./live-revision-spike.md) (the engine that builds and
> serves it). This documents behavior that exists in `orchestrator/src/` and
> `app/src/`, not a proposal.
>
> It **was** a `serve_preview` tool call and a `preview` row holding a shell
> command, until [`live-demo-attachment-spike.md`](./live-demo-attachment-spike.md).
> That form could only ever run inside the agent's own container, so a demo died
> the moment the request was integrated, which is when it had just become
> interesting. §1 is the whole argument.
>
> Its **smaller sibling** is the **widget** of
> [`widget-demos-spike.md`](./widget-demos-spike.md): one self-contained HTML
> bundle framed *inside* the comment, attached as a Markdown image like any other
> artifact ([`widget-attachment-spike.md`](./widget-attachment-spike.md)), with
> nothing to build and nothing to launch. A demo that is really just a page
> should be one.

---

## 1. Why an archive rather than a command

A command needs the container it runs in. A `serve_preview` demo was a shell
command re-executed inside the agent's own task container, which meant it
inherited a built tree and an installed toolchain for free, and also that
`launchPreview` had to refuse this:

```js
throw new Error('the demo container was removed when this request was adopted/merged');
```

Every other artifact in the review outlives the request it was attached to,
because the attachments store is global and a file goes only when no message
names it any more. A screenshot from March still renders. A demo from yesterday
was already gone.

An archive names nothing but itself. Adopt and Merge destroy the container, the
clone and the workspace; they cannot reach a file in the attachments store. So a
demo now survives exactly as long as the message that carries it.

The cost is real and worth stating plainly: a demo inherits nothing, so it
rebuilds what it needs. For purpose-built UI work that is seconds (§6). For "run
the whole application" it is a full toolchain build, and the right answer there
is a [Live Revision](./live-revision-spike.md), which is built from the
project's committed configuration and exists for that case.

## 2. What the agent attaches

A tar archive, gzipped or not, referenced with the **`demo:` scheme** on an
absolute container path:

```
![The new inbox](demo:/tmp/demo.tar.gz)
![The new inbox](demo:/tmp/demo.tar.gz?path=/inbox)
```

| | |
|---|---|
| label | the alt text |
| `Containerfile` | **required**, in the archive root: standalone (its own `FROM`, its own `CMD`), like a Live Revision's and unlike `.greenhouse/Containerfile` |
| `$DEMO_PORT` | the one port its `CMD` must serve, bound to `0.0.0.0` |
| `poster.png` | optional, in the archive root (`.jpg`/`.jpeg`/`.webp`/`.gif`/`.svg` too): the picture on the card |
| `?path=` | optional: the path the frame opens at, default `/` |

Everything else in the archive is whatever the Containerfile copies in. The
build context **is** the archive.

**The scheme, not the extension.** `.tar.gz` says how the bytes are packed, never
what to do with them, which is the same reason a widget bundle's `widget:` scheme
exists: with every kind arriving through the same free-text field, an ambiguous
extension cannot be the discriminator. The scheme also makes the reference a real
URI, which is what lets `?path=` be parsed rather than guessed at. The filename
is the agent's own business: the archive is identified by its **magic bytes**
(gzip's `1f 8b`, tar's `ustar`), so `demo.tar.gz`, `demo.tgz` and a name with no
extension at all all work.

**No port, and no `command`.** The container is handed `$DEMO_PORT` the way a Live
Revision is handed `$LIVE_REVISION_PORT`. Picking a port in a published range and
remembering to bind `0.0.0.0` rather than localhost were the two ways a demo used
to fail *after* the turn had ended; only the second remains, and the launch says
so when nothing answers.

**Building one.** `tar` is in the sandbox image; `zip` deliberately is not:

```sh
tar czf /tmp/demo.tar.gz Containerfile index.html server.js
```

## 3. Storage & rendering

- The archive is copied out of the container at signal time by
  `extractAttachments` (`orchestrator/src/attachments.ts`), exactly as a
  screenshot is, into `attachment://demo/{uuid}.tgz`. Ceiling 15 MB, the ordinary
  copy-out one: an archive is built on demand rather than parsed on every render,
  so a widget's tighter 2 MB does not apply.
- **Stored with one extension**, `.tgz` and never `.tar.gz`. Every pattern that
  reads a stored name allows exactly one (this module's own `STORE_REF_RE`, and
  main's `attachmentFile`), so a two-part extension would be a file the app
  refuses to serve *and* one the reclamation scan can never name. The bucket is
  what says it is a demo.
- Any `poster.*` in the archive root is lifted out at the same moment and stored
  as an ordinary image, named in the query **in full**:
  `?poster=attachment://img/{uuid}.png`. In full because
  `storedAttachmentNames` is a global regex over the message text and does not
  care that a reference sits inside a query, so the poster is reclaimed with the
  demo. A bare filename there would leak on every deleted request.
- So the stored reference is
  `attachment://demo/{uuid}.tgz?poster=attachment://img/{uuid}.png&path=/inbox`,
  and there is **no row**: a demo lives in the message body, which is what gets it
  garbage-collected for free and what lets it be placed mid-sentence, in a review
  reply or a clarifying question rather than only under a submission.
- Renderer-side it is a **card portalled where the reference was written**
  (`markdown.tsx` emits a placeholder, `DemoCard.tsx` fills it), the same
  arrangement a widget and a terminal recording use. The card is the poster with a
  launch overlay; pressing it opens the shared fullscreen `PreviewModal`.

## 4. Launch, and what it shares with a Live Revision

`LiveRevisionManager` (`orchestrator/src/live-revision.ts`) owns both kinds,
because they are the same machine with different build inputs. A demo is a
`{kind:'demo', url}` source in `LIVE_REVISION_SOURCE_KINDS`, and the only three
places the kinds differ are marked with `src.archive`:

| | Live Revision | live demo |
|---|---|---|
| build input | the revision's tree, staged into a context dir | the archive, `podman build … -` on **stdin** |
| image | `greenhouse-live-revision:<hash of project+sha>` | `greenhouse-demo:<hash of archive>` |
| port env | `LIVE_REVISION_PORT` | `DEMO_PORT` |

Everything else is shared, and that sharing is the point: one image per bundle
tagged by content so relaunching is a cache hit, one build serialized per key so
two windows pressing Launch wait on one build, one published loopback port from
the shared `host_port` pool, the build log and then the container's own output
streamed into one box, the container reclaimed shortly after the human closes the
modal and the image after the longer retention (both in Configuration →
Containers), and `stopAll()` on shutdown.

**Nothing is extracted host-side.** `podman build -f Containerfile -` reads a
tarball on stdin as the build context and sniffs its compression itself, so the
stored bytes go straight through. That is why this feature needs no zip library
and no fourth host binary, and why the format's oldest bug has nowhere to land: an
archive entry named `../../etc/passwd` is a key nobody looks up, because nothing
writes entries to disk. The one thing read out host-side is the Containerfile,
and that is read with about sixty lines of Node over the tar header layout
(`orchestrator/src/demo-archive.ts`) so that "your archive has no Containerfile"
is a sentence rather than the builder's complaint about a context.

**Validated in the container, before the signal is written.** The launch happens
after the turn has ended, possibly weeks later, so an archive that cannot build
would be a dead button the agent is no longer around to fix. So
`checkContainerDemoFile` (`mcp-server/server.js`) refuses one up front, as an
ordinary tool error the agent corrects inside the same turn: absolute path, a real
file, at most 15 MB, really a tar, and a `Containerfile` in its root. A `.zip` is
told it must be a tar; an archive written without the scheme is told to add it;
one written as a Markdown *link* is refused, since it would otherwise reach the
human as literal source.

## 5. Security posture

- **The build runs agent-authored `RUN` lines host-side**, which is not new: a
  Live Revision of a request already builds the Containerfile the agent wrote on
  its branch. What holds either safe is the run posture rather than the source,
  and it is [`live-revision-spike.md`](./live-revision-spike.md) §7's: no
  privilege, no repo mount, no credential, one loopback-bound port, reclaimed on a
  timer. That is strictly less than the old `serve_preview` got, which ran its
  command inside a `--privileged` container with the clone mounted.
- **Ports bind host loopback only** (`127.0.0.1:<host>:30000`), never `0.0.0.0` on
  the host, so a demo is reachable from the app's frame and a local browser and
  from nowhere else.
- **A task container now publishes nothing.** It used to publish 30000-30010
  whether it ever served a demo or not, because a publish is fixed at `podman run`
  time and a frozen container cannot gain one on thaw. With demos out of the
  agent's container that whole reservation is gone, along with `task.host_port_base`
  and the legacy-container recreate path that existed to keep those ports
  re-bindable ([`container-sandbox.md`](./container-sandbox.md) §9).
- **The iframe is sandboxed** (`allow-scripts allow-same-origin allow-forms
  allow-popups allow-modals allow-pointer-lock`). Its origin
  (`127.0.0.1:<hostPort>`) is never the app's own, so `allow-same-origin` grants
  the demo access only to itself. `frame-src http://127.0.0.1:* http://localhost:*`
  in the renderer's CSP is what lets it exist; `img-src` stays `'self' data:
  attachment:`, so the deliberate "no network fetch from the review UI" stance for
  images is unchanged.
- **A poster is only ever a stored image.** `parseDemoUrl` takes `?poster=` only
  when it matches `attachment://img/…`, so a hand-edited query cannot point the
  card at another bucket or off-box. `?path=` is reduced to a path, so it cannot
  aim the frame at another origin either.
- **A human's own dropped archive stays a file chip.** Launchability follows the
  `demo` bucket, which only the container copy-out writes.

## 6. What it costs

Measured on one machine, building and serving real archives rather than
estimating. "Cold" includes pulling the base image, which is what a genuine first
launch pays.

| | archive | build, cold | build, warm | run to first byte | image |
|---|---|---|---|---|---|
| static page, `python:3.12-alpine` | 4.9 KB | 7.3 s | 1.9 s | 0.59 s | 51 MB |
| API + page, `node:22-alpine`, `npm install` at build time | 1.0 KB | 12.0 s | 3.5 s | 0.39 s | 178 MB |

The archives are about a kilobyte because a Containerfile fetches rather than
carries, which is the shape to write demos in and what the tool description asks
for. A relaunch inside the image retention window is a cached build plus a
container start, so it costs about what thawing a container used to.

## 7. Capturing one

`app/scripts/screenshot-demo.sh` is the headless capture, and it is the whole path
rather than a mock of it: it seeds a throwaway home with a real archive in the real
attachments store (`screenshot-demo-seed.mjs`, which writes the Containerfile and
the page it serves so both are visible in the source of what is being captured),
launches the built app against it, and then, with a `.gif` output, presses Launch, so
what is recorded is a real `podman build` and a real container answering on a real
loopback port. It needs `bun run build`, a working podman, and ffmpeg for the gif.

The demo it seeds asks its own HTTP endpoint for the rows it draws, deliberately:
that is the line between this and a widget, so it is the thing a capture should
show.

## 8. Open items / not done yet

- **"Look over the shoulder"** (the agent observes the human's interaction to
  catch issues) is still deferred, and now further away: the demo container is not
  the agent's, so a recording of an interaction would have to be handed back
  deliberately rather than being available in the same clone.
- **No cap on concurrently running demo containers** beyond the idle timeout and
  the host-port pool. Revisit if it bites.
- **A pre-existing `preview` row cannot become a demo**, because there is no
  archive anywhere, only a command that needed a container nobody has. The
  migration keeps the one durable thing such a row held, its poster, by writing it
  into the message the card hung under, and drops the table
  (`db.ts`'s `migratePreviewPostersIntoMessages`).
