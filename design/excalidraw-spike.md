# Spike: Excalidraw drawings shared both ways

**Status:** feasibility investigation, with a **working prototype on the
branch** — everything described under "What the spike builds" runs, is tested,
and is driveable end to end (`app/scripts/serve-drawing-demo.sh`). Written in
response to the request:

> I want to spike a feature where the agent can create an excalidraw file (which
> is known for its great interoptability — since it has a javascript library)
> and subsequently share with the user. I then want it to be possible for the
> user to see this file, and to edit it, when edited the user should be able to
> click "Copy to message" where it sits as a new file as an attachment. They can
> click on it again to continue editing (until the message is sent). They can
> include a message (as usual) and send it to the agent. The idea is that this
> way, the agent and user can collaborate on system design. Please investigate
> the feasibility of this.

Read [`mcp-contract.md`](./mcp-contract.md) §7 (attachments, both directions)
first — this is almost entirely a story about that section already being the
right shape.

![Round trip](./excalidraw-round-trip.svg)

## The short version

- **Feasible, and smaller than it looks.** The transport this needs — a file
  the agent writes, copied out of the container into a shared store, referenced
  from a message, and copied *back into the clone* for the next turn — is
  already built, in both directions, and has been since it was added ("attach
  files to message"). A drawing is a file attachment with a known extension.
  The prototype is ~250 lines of app code plus a ~20-line pass in
  `orchestrator/src/attachments.ts`.
- **The library drops in.** `@excalidraw/excalidraw@0.18.1` supports React 18,
  builds under this repo's Vite/electron-vite setup unmodified, and runs
  **entirely offline** once its fonts are staged locally — which matters,
  because the renderer's CSP is `default-src 'self'` and the app has no network.
- **The cost is real but deferred.** The editor is lazily imported: the app's
  eager entry bundle is unchanged (+981 B JS, +2.7 KB CSS, all of it this
  spike's own code and styles). Opening a drawing for the first time in a
  session fetches **1.63 MB of JS + 141 KB of CSS** off local disk, then it's
  cached. On-disk renderer output goes 3.11 MB → 14.55 MB, and `node_modules`
  grows 49 MB. Numbers and method in §4.
- **The interop claim holds.** A `.excalidraw` file is documented JSON. The
  agent writes and reads it with `Write`/`Read` — no library in the container,
  no new tool — and the same file opens in excalidraw.com or the VS Code
  extension. That's what makes the collaboration loop work rather than just the
  viewing.
- **One thing here is a contract decision, not an implementation detail**, and
  it is deliberately isolated in its own commit so it can be dropped on its
  own: today an agent may attach only *images* and link only *repo `.md` docs*.
  Letting it reference a `.excalidraw` file widens
  [`mcp-contract.md`](./mcp-contract.md) §7. See §5.

## 1. What already existed

Nearly all of it. Tracing one drawing from the agent's container to the review
and back, only the *bolded* steps are new:

| Leg | Mechanism | Status |
| --- | --- | --- |
| agent saves a file in its container | ordinary file tools | already there |
| agent references it in a free-text field | Markdown link, validated in-container | **new pass** for `.excalidraw` |
| host copies it out at signal time | `podman cp` → `config.attachmentsDir` | already there (`storeContainerFile`) |
| the message carries a reference, not bytes | `attachment://file/<uuid>.<ext>` | already there |
| the renderer shows it | a filename chip (`md-file-chip`) | **now a button** for `.excalidraw` |
| the human edits it | — | **new** (the editor) |
| the edit lands on a compose box | `saveAttachment` + `useAttachments` | already there; **`put()`** added |
| the message goes to the agent | `withAttachments` → the turn's prompt | already there |
| the agent reads the human's version | `mountEmbeddedAttachments` writes it into the clone | already there, extension-agnostic |

The last row is the one worth dwelling on: the human→agent leg needed **no
change at all**. `mountEmbeddedAttachments` already materializes any
`attachment://file/…` reference in a turn's prompt as a real file under
`.agent/review-attachments/`, keeping the original filename. An agent handed
`[system.excalidraw](.agent/review-attachments/turn9-0-system.excalidraw)`
opens it with `Read` and gets the reviewer's scene as JSON.

## 2. What the spike builds

**App (`app/src/renderer/src/`)**

- `drawing.tsx` — the openable-attachment surface: which URLs are drawings, the
  reference/chip markup, the editor overlay, a `DrawingSink` context that says
  where "Copy to message" should land, and the **scene thumbnail** — on a
  composer chip, and on hover over a reference in a message (§3.4). ~300 lines.
- `DrawingCanvas.tsx` — the Excalidraw component and its stylesheet, in a module
  of its own so `lazy(() => import('./DrawingCanvas'))` gives it a chunk of its
  own (§4).
- `markdown.tsx` — a `.excalidraw` attachment link renders as `.md-drawing-ref`
  (a button) rather than the inert file chip, and clicking it opens the editor.
  Claimed before the file-chip rule, after the doc-reference rules. Hovering it
  raises the scene over the text (§3.4), the same way a request reference raises
  its hovercard.
- `attachments.tsx` — `useAttachments` gains `put(name, url, replaceId?)`, and
  the strip's chip for a drawing is clickable. `replaceId` is what makes
  re-opening a drawing already on the composer *update* it rather than stack a
  second copy: the request's "click on it again to continue editing (until the
  message is sent)". The **New drawing** button that starts a blank canvas is
  one of the compose box's format buttons (`comment-box.tsx`), which owns the
  editor for both it and the strip's chips and provides that box's own
  attachments as the sink — which is what puts a blank canvas on every compose
  box in the app (a new request, a draft, a clarify answer, a review reply, a
  comment thread, a deep-dive question) from one place, with no per-composer
  wiring. The editor's button says which of the
  three things it is doing: "Copy to message" from a message, "Add to message"
  for one drawn from scratch, "Save" for one already on the composer.
- `RequestDetail.tsx` / `ReviewView.tsx` — each provides its own composer as the
  sink for the chips in *message bodies*, around the timeline / the comment
  thread respectively (a chip on a strip uses the strip's own, above). A drawing
  opened where no composer is in scope (a finished request) still opens; the
  button is replaced by a line saying there's nowhere to copy to.
- `main/index.ts` — `read-attachment-text` accepts `.excalidraw` alongside
  `.md`. A drawing over the 1 MB clamp fails loudly instead of being truncated
  into JSON that no longer parses.
- `electron.vite.config.ts` — stages Excalidraw's fonts into the renderer's
  public dir at build time (§3).

**Orchestrator**

- `src/attachments.ts` — the link pass (renamed `extractDocRefs` →
  `extractLinkRefs`, since it now handles two kinds) copies a `.excalidraw`
  target out of the container into the store as
  `attachment://file/<uuid>.excalidraw`. Not the doc treatment (`repo-file://`,
  read live at a commit): a drawing is going to be replaced by the human's
  version, so there is nothing to pin to a revision and no reason to require it
  be committed.
- `sandbox/mcp-server/server.js` — `checkContainerDrawingFile` pre-validates the
  reference in-container (absolute path, real file, ≤ 15 MB), so a mistake comes
  back as an MCP error the agent fixes in the same turn instead of a broken
  reference in a message that already ended it.
- `src/prompts.ts` + the shared field note — tell the agent the option exists,
  and *when*: an SVG is still right for explaining something already decided; a
  drawing is for when you want the human to change the picture.

## 3. Feasibility findings

### 3.1 The library builds here, unmodified

`@excalidraw/excalidraw@0.18.1` declares `react: ^17 || ^18.2 || ^19`, so React
18.3 is in range. It builds under `electron-vite` with no config change beyond
the font staging below — no `define`, no alias, no `optimizeDeps` entry.

One sharp edge, for anyone extending the capture harnesses: the package's
`exports` map only names the `development`/`production` conditions, and esbuild
matches neither by default, so `harness_bundle` needs
`--conditions=production` (added as a passthrough for extra esbuild args).
Vite's own build sets the condition, so the app build is unaffected.

### 3.2 Offline, under the renderer's CSP

Excalidraw resolves its hand-drawn typefaces at runtime against
`window.EXCALIDRAW_ASSET_PATH`, and left unset it reaches for a CDN. The app has
no network, and `index.html`'s `default-src 'self'` blocks the fetch regardless
— every drawing would silently render in a fallback face. So
`electron.vite.config.ts` copies the families out of `node_modules` into the
renderer's public dir at build time (gitignored — they are a dependency's build
output, not source), and `drawing.tsx` points the global at them.

The 13 MB CJK family (`Xiaolai`) is skipped: it is 25× everything else here put
together and loads only for CJK text, which is then the one case that falls back
to a system font. The remaining families come to **0.42 MB**.

Nothing else in the CSP needed touching. Excalidraw injects its styles through
the bundled stylesheet (`style-src 'self' 'unsafe-inline'` already allows it),
and the canvas is a `<canvas>`, not an external resource.

### 3.3 The interoperability the request is counting on

A `.excalidraw` file is `{type, version, source, elements[], appState, files}`
— plain, documented JSON. Three consequences worth stating, because they are
what make this a *collaboration* feature and not just a viewer:

1. **The agent needs no library.** It writes the JSON with `Write` and reads the
   human's edit with `Read`. Nothing is installed in the sandbox image, and the
   scene is legible enough that an agent can reason about "the reviewer moved
   the auth box inside the gateway".
2. **`serializeAsJSON` round-trips.** What the editor writes back is byte-for-byte
   the format Excalidraw's own "Save to disk" produces, so the file stays
   openable in excalidraw.com and the VS Code extension.
3. **`convertToExcalidrawElements`** turns a terse skeleton (`{type:'rectangle',
   x, y, label}`, arrows bound by element id) into a full scene — a much better
   way for an agent to *author* one than emitting raw elements. It lives in the
   library, so it's only available app-side; an agent writing a scene by hand
   has to fill in the element fields itself. This is the main ergonomic gap and
   the obvious follow-up (§6).

### 3.4 Showing the drawing, not its filename

A chip reading `system-design.excalidraw` tells you nothing about the picture,
so both places a drawing shows up show the scene, via Excalidraw's own
`exportToSvg`: the compose box's chip carries a thumbnail, and a reference in a
message body shows the same thumbnail **on hover**. Three things about that are
worth recording:

- **It's the same renderer as the editor**, so the thumbnail is exactly what
  opens when you click it. Nothing is rasterized host-side or in the container:
  what's stored is scene JSON, and the picture is made in the browser.
- **SVG, not a canvas PNG.** `exportToSvg` inlines the font subsets the scene
  actually uses, so the hand-drawn lettering survives inside an `<img>` (which
  can fetch nothing of its own under the CSP) and stays sharp at any chip size.
- **It is what makes looking at a drawing load the Excalidraw chunk**, where
  before only *opening* one did. Still lazy (nothing loads until a pointer rests
  on a reference, or a composer chip renders its own thumbnail) and memoized per
  attachment URL, so a second hover, or the same drawing showing in the body and
  on the composer, costs one export. Measured end to end in the capture harness
  — navigation to thumbnail-in-the-DOM — that is **~570 ms cold, ~220 ms warm**,
  including the React mount.

Until the export lands, and permanently for a scene that is empty or unreadable,
there is no picture: the composer chip stays the plain icon-and-name row and the
hover raises nothing at all — so a drawing whose attachment has gone missing
degrades to what it was rather than to a broken image.

**Amended as built (the *inline drawings* request).** In a message body the
thumbnail was first rendered *in the flow*, growing the chip into a card. An
agent names a drawing mid-sentence, so that card broke the line it sat in and
pushed the words either side of it apart. The reference is now an inline link —
the same shape as a doc reference (`.md-doc-ref`) or a request reference — and
the picture floats over the prose on hover instead, above the line where there's
room for it, using the same portaled-hovercard mechanism as `request-ref.tsx`
(`useDrawingPeek`). Clicking either the link or the picture opens the editor,
as before. The compose box's own chip is unchanged: it sits on a strip, not in a
sentence, so nothing there is displaced by a thumbnail.

### 3.5 A drawing is a file attachment, so nothing else had to change

Because the drawing rides as `attachment://file/<uuid>.excalidraw`, it inherits
every property the existing attachment path already has, for free: the bytes
never enter the message text, the SQLite row, an IPC payload or a prompt; the
store is global, so a drawing outlives the task workspace that Adopt/Merge
destroys; the human can also just *drop* a `.excalidraw` file into any compose
box and it is openable for the same reason.

## 4. What it costs

Measured on this branch, `bun run build`, comparing against the same build with
the branch stashed. Sizes are the raw bytes vite emits (not gzipped) —
everything is read off local disk, so that is the number that matters here.

| | before | after | delta |
| --- | ---: | ---: | ---: |
| eager entry JS | 228,976 B | 229,964 B | **+988 B** |
| eager entry CSS | 249,773 B | 254,556 B | **+4,783 B** |
| fetched on the first drawing *shown* | — | 1,705,329 B | the Excalidraw chunk, for `exportToSvg` (§3.4) |
| …plus, on the first drawing *opened* | — | 145,527 B | the editor wrapper and its stylesheet |
| all renderer assets on disk | 3.11 MB | 14.55 MB | +11.4 MB |
| staged fonts | — | 0.42 MB | Latin families only |
| `node_modules/@excalidraw` | — | 49 MB | 236 packages |

The two numbers that matter are the first and the third. **A session that never
sees a drawing pays nothing** — the +988 B / +4.8 KB is this spike's own
component code and CSS, not Excalidraw. (Before the chips grew thumbnails this
said "never *opens*"; rendering the preview moved the cost from opening a
drawing to *looking* at one — hovering its reference, or having one on a
composer — §3.4.) The 11.4 MB of on-disk growth is
Excalidraw's own further-lazy chunks: its `mermaid`/`katex`/`cytoscape`
"Text to diagram" dialog and its locale files, none of which is fetched unless
that dialog is opened.

Whether 49 MB in `node_modules` and 11 MB in a packaged build is worth an
editable diagram is a product call, not a technical one — but if the answer is
no, the shape of a cheaper version is already half-built: the thumbnail in §3.4
*is* a read-only render of the scene, so dropping the editor and keeping the
format, the round trip and the preview would cut the on-disk figure to roughly
the one lazy chunk. It also loses the whole point of the request — the human
could look at the agent's drawing but not answer it with one — so it is noted
rather than recommended.

## 5. The one decision that isn't mine

Everything in §2 uses existing contracts **except** the orchestrator's new link
pass. Today §7 of the MCP contract says an agent attaches *images* by absolute
container path, and links *`.md` docs* in the repo. A `.excalidraw` file is
neither, so letting the agent share one widens what an agent may put in a
message — the kind of thing [`asking-first.md`](./asking-first.md) says to ask
about rather than decide.

It is on the branch because the request explicitly asks for the agent to be the
one who creates the drawing, and a spike that couldn't do that half would not
answer the question. It is kept in **a commit of its own** (`orchestrator:` +
`sandbox:`) so it can be dropped without touching the app-side loop — which
still works on its own, since a human can drop a `.excalidraw` into any compose
box.

Three sub-decisions inside it, if it is kept:

1. **One extension, or a general "the agent may attach any file"?** The
   prototype does the narrow thing. A general file attachment is a much larger
   contract (what may an agent hand a human? how is it rendered?) and nothing
   here needs it.
2. **Copy-out, or `repo-file://` like a doc?** The prototype copies out, because
   the human replaces the file rather than reading it at a revision. The
   alternative — require the agent to commit the drawing and version it in the
   repo — is a genuinely different product: it would put system-design diagrams
   in the diff, which may be what's wanted. It is not what the request
   describes.
3. **Nothing was added to the *project* config surface** (`.greenhouse/…`), and
   nothing needs to be.

## 6. What this does not do

- **No in-container authoring help.** The agent writes scene JSON by hand
  (§3.3). Shipping a small `excalidraw-new` helper in the sandbox image — the
  `convertToExcalidrawElements` skeleton shape, from the command line — would
  make agent-authored diagrams markedly better, and is a separate piece of work.

  *Since amended, halfway:* the base sandbox image now carries an **`excalidraw`
  agent skill** (`orchestrator/sandbox/skills/excalidraw/`) — the schema an
  agent was otherwise reverse-engineering (element types, per-element fields and
  their defaults, the Excalidraw palette, container/label and arrow bindings),
  plus a dependency-free `validate.py` that catches what the format fails
  silently on. `restore()` has no `default:` case, so an element typed `rect`
  rather than `rectangle` is dropped from the scene with no error anywhere —
  which is exactly what happened in an earlier request, and cost that turn an
  `npm install puppeteer` and a CDN render to notice. The skill is knowledge,
  not a generator: `convertToExcalidrawElements` still lives in the library, so
  hand-authored elements remain hand-authored.
- **No live co-editing.** The drawing is exchanged as files, one version per
  message; there is no shared cursor and no merge. That fits the turn-based
  model, and anything else would need a transport that doesn't exist here.
- **No embedded-image support tested.** Excalidraw can hold pasted bitmaps in
  `files`; they ride along in the JSON and so would inflate the attachment.
  Untested against the 15 MB ceiling.
- **The editor is not reachable from the Codebase tab or a file sheet** — only
  from a message, a review comment, or a composer strip. A `.excalidraw`
  *committed in the repo* still renders as JSON in the diff.

## 7. How to see it

```sh
cd app && bun install
bash scripts/screenshot-drawing.sh     # PNGs + a hover GIF: reference → peek → editor → composer
bash scripts/serve-drawing-demo.sh     # the same harness, live on :30000
```

Both drive `scripts/harness-drawing.tsx`, which mounts the **real** Markdown
renderer, the real editor and the real attachment strip over an in-memory
stand-in for the attachments store — so the whole open → edit → Copy to
message → re-open → send loop is the production one, with only `window.api`
played by a stub.
