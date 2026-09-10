# Spike: widget demos

**Status:** feasibility investigation, **now built** — see §9 "Amended as built"
for what shipped and where the proposal below was overtaken. Two things it names
have since changed shape: the tool it shipped as is now a Markdown attachment
([`widget-attachment-spike.md`](./widget-attachment-spike.md)), and the
`serve_preview` it measures itself against below is now an attachment too, a
`demo:` archive ([`live-preview.md`](./live-preview.md)). Neither changes any
measurement here; read "serve_preview" as "a live demo". Everything before
that section is the spike as written, and every number in it came from a
prototype that really ran (§7 says how to reproduce it), not from reasoning about
what a browser probably does. Written in response to the request:

> I've been thinking of a new feature that is the simpler version of this:
> widget demos. Widget demos are self-contained HTML+CSS+JS bundles that are
> directly integrated and shown in the comment — nothing is launched, no
> container needs to be running, simply an iframe to a bundle. […] How feasible
> is this idea? What are the security implications of this? And how do we
> clearly convey to the agent that this is no full-screen demo […]? Finally, I'm
> curious how feasible the widget demo is for Greenhouse dev itself — take a
> look at the sounds request for example, can its demos function fully as
> widget demos?

Read [`live-preview.md`](./live-preview.md) (what this is the simpler version
of) and [`mcp-contract.md`](./mcp-contract.md) §7 (how a file gets out of a
container and into a message) first.

![What has to still be running when the human looks at the demo?](./widget-demo-liveness.svg)

---

## The short version

- **Feasible, and the transport is already built.** A widget is a file the agent
  saves in its container and references from a message — which is the mechanism
  [`mcp-contract.md`](./mcp-contract.md) §7 has carried for screenshots, drawings
  and clips since `93e7a61`. The new parts are a **delivery scheme** (§2), a
  **frame** in the message card, and the **contract** that says how big it may be.
- **One non-obvious constraint decides the design.** `srcdoc`, `data:` and
  `blob:` frames — the three obvious ways to put a self-contained page in an
  iframe — **all inherit the embedder's CSP**, and Greenhouse's is
  `script-src 'self'`. Measured: the bundle's own `<script>` never runs in any of
  them. A widget has to arrive over a **custom scheme** with its own response
  CSP. §2 has the matrix and Chromium's own error message.
- **Security comes out smaller than the live preview's on every axis but one.**
  A widget frame that is `sandbox="allow-scripts"` over a `widget:` scheme served
  with `default-src 'none'` measured as: opaque origin, no parent access, no top
  navigation, no storage, no node, and **no network at all** — not `https:`, not
  the loopback ports the live preview publishes, not `attachment:`. The live
  preview, by contrast, is a real server the agent wrote, reachable from the
  human's browser. The one axis that goes the other way is that a widget runs
  without the human clicking anything. §3, with the control that proves the CSP
  is what blocks egress, and the five risks that survive.
- **Real estate is 828 × 300 px**, measured in the real conversation card at the
  app's 860 px column — about **a fifth of the area** the fullscreen preview
  modal gets. That is the whole design problem, and it is a *prompt* problem more
  than a UI one (§4).
- **For Greenhouse's own demos: 11 of the 13 tasks** that ever advertised a live
  preview would have worked as widgets, and **8 of them were already serving
  nothing but static files** — in four, the entire server was
  `python3 -m http.server`. The two that could not are the narration ones (they
  need Piper on the host). §5.
- **The sounds demo: yes, but not unchanged.** Bundled as-is into one file (446 KB) it
  renders and plays, but it was laid out for a 900 × 700 screen and gets clipped
  on both axes in a comment. Rebuilt for the space — same `sounds.ts` synthesis,
  no Configuration popout — it is **13 KB** and fits. Both are in the screenshot
  in §5.

---

## 1. What already exists

Tracing one widget from the agent's container to the human's eye, only the
**bold** legs are new:

| Leg | Mechanism | Status |
| --- | --- | --- |
| agent builds a self-contained page | its own toolchain (`esbuild --bundle`, `vite build`) | already there |
| agent references it in a free-text field | Markdown link/image, validated in-container | **new kind** (`.html`) |
| host copies it out at signal time | `podman cp` → `config.attachmentsDir` (`storeContainerFile`) | already there |
| the message carries a reference, not bytes | `attachment://<bucket>/<uuid>.<ext>` | already there |
| the renderer serves it | privileged `attachment:` protocol (`main/index.ts`) | already there, **needs a second scheme** (§2) |
| the renderer shows it | a chip / a player / an image, by extension | **new**: a frame |
| it outlives Adopt/Merge | the store is global, not per-task | already there |

The store already holds 57 MB, referenced from 192 messages, so "bytes that
outlive the container" is a solved problem here, not a new one.

What is *not* already there is any way for a page to be **executed**. Everything
the store serves today is inert by construction — an `<img>` src, a `<video>`
src, JSON a component parses. A widget is the first attachment that runs, and
that single difference is what §2 and §3 are about.

## 2. Delivery: the one non-obvious constraint

The obvious implementation — "we already have the bytes, just put them in an
iframe" — does not work. I built the four candidate deliveries and ran the same
payload through each, inside Electron, under the app's real CSP
(`app/src/renderer/index.html`). "Reported" means the bundle's own inline script
executed and postMessaged its findings back:

| Delivery | Under today's CSP | With `frame-src` widened | Why |
| --- | --- | --- | --- |
| `<iframe srcdoc>` | frame blocked | **script never runs** | inherits the embedder's CSP |
| `<iframe src="data:…">` | frame blocked | **script never runs** | same inheritance |
| `<iframe src="blob:…">` | frame blocked | **script never runs** | same inheritance |
| `<iframe src="widget://…">` | frame blocked | **works** | a real origin, so it gets its own CSP from the response |

Chromium says it plainly — this is the console error from the `srcdoc` case,
with no `sandbox` attribute in play at all:

```
Refused to execute inline script because it violates the following Content
Security Policy directive: "script-src 'self'".        (source: about:srcdoc)
```

`about:srcdoc`, `data:` and `blob:` are *local schemes*: their documents inherit
the policy of whatever created them. Since the renderer's policy is
`script-src 'self'` and a self-contained bundle is by definition inline script,
the three easy answers are all dead ends — and they fail *silently*, as a blank
frame, which is exactly the shape of bug that eats an afternoon.

**So: a second privileged scheme**, registered beside `attachment:` and served by
`protocol.handle` out of the same store:

```js
protocol.registerSchemesAsPrivileged([
  { scheme: 'widget', privileges: { standard: true, secure: true } },
])
// widget://<uuid>/index.html  →  <store>/<uuid>.html, with:
//   Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline';
//     style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:;
//     font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'
```

Two properties fall out of that shape, and both matter:

- **The bundle's uuid is its hostname**, so two widgets are two origins even
  before the sandbox attribute. Nothing keys off the path, so there is no
  traversal surface beyond the `<uuid>.<ext>` check `attachmentFile()` already
  does.
- **The policy is ours, not the widget's.** It arrives as a response header on a
  scheme the agent cannot write to, so a bundle cannot loosen it — a `<meta>` CSP
  in the document can only ever intersect with it.

`frame-src widget:` has to be added to the renderer's own CSP for the frame to be
allowed at all (that is the "frame blocked" column above). That is the only
change to `index.html`.

## 3. Security implications

### What the probe actually measured

The payload ran inside `widget://…` in a frame marked `sandbox="allow-scripts"`
(no `allow-same-origin`) and reported:

| Probe | Result |
| --- | --- |
| `window.origin` | `null` — opaque origin |
| `parent.document`, `parent.api` | throws (cross-origin) |
| `top.location = …` | throws — *"the frame is sandboxed and 'allow-top-navigation' is not set"* |
| `localStorage` | throws — *"the document is sandboxed"* (see the note below the table) |
| `require`, `process` | `undefined` (Electron gives subframes no node integration) |
| `fetch('https://example.com')` | **blocked** by CSP |
| `fetch('http://127.0.0.1:1/')` | **blocked** — the live-preview port range is unreachable |
| `fetch('attachment://img/…')` | **blocked** — cannot read other attachments |
| `<img src="https://…">` | **blocked** |
| `AudioContext`, `<canvas>`, inline `<style>` | work |
| `postMessage` to the parent | **works** |

The storage row is the one that later needed a fix rather than a note. An opaque
origin does not make `localStorage` and `sessionStorage` absent, it makes reading
the property **throw**, and a bundle that reads one while it is starting up stops
before it renders anything, so the frame is empty and the reason is only in
DevTools.
Every widget document is now served with a small prelude ahead of it
(`widgetDocument` in `app/src/main/attachment-store.ts`) that replaces both with
in-memory stand-ins, so a read answers `null` and a write survives as long as the
frame does and no longer. Nothing is persisted, so the row above still holds for
what a widget can *keep*: `document.cookie` and `caches` throw on access too and
`indexedDB.open()` throws when called, and those keep throwing. The same prelude
prints an uncaught error of any kind at the bottom of the frame, so a widget that
fails says so instead of rendering nothing.

The egress rows are the ones worth a control, since "nothing loaded" and "no
network" look identical. Serving the *same* payload with a deliberately loose
policy (`connect-src https:`) flipped exactly one row —
`fetch('https://example.com')` → **resolved** — so the sandbox does have a
network and it is the CSP that denies it, not the environment.

### Compared with what we already accept

The relevant baseline is not "no demo", it is `serve_preview`, which today
**runs a server the agent wrote** and frames it with
`allow-scripts allow-same-origin` (`PreviewCard.tsx`). Against that, a widget is
a reduction on every axis:

| | Live preview | Widget |
| --- | --- | --- |
| Code runs where | agent's container, as a real process | the human's renderer, in an opaque-origin frame |
| Network | its own; reachable at `127.0.0.1:<port>` from the browser | none |
| Filesystem | the whole clone | none |
| Lifetime | until the idle timer stops the container | the frame's lifetime |
| Human action needed | click, then wait for the thaw | none — it is just there |

That last row is the only place where the widget is *more* exposed: the code runs
without the human deciding to run it. Which is why the policy has to be a header
on our scheme rather than a convention, and why the frame gets no
`allow-same-origin`.

### What survives, and what to do about it

1. **`postMessage` reaches the parent.** A widget can send messages to the
   review window. Today nothing listens, and nothing should: any listener added
   later must check `event.source` against the specific frame and treat the
   payload as hostile. Worth a comment in the code that adds the frame, because
   the *absence* of a listener is the security property.
2. **A widget can imitate Greenhouse.** It is a page inside the app's own window
   with the app's own look available to it (it can copy any styling it likes);
   "your session expired, paste your token" is a plausible thing for a
   compromised or careless bundle to render. Mitigations are UI ones: keep the
   frame visibly chromed as a widget (label + border, like the preview card), and
   never let it go fullscreen or overlay the app. The live preview has the same
   property today, but behind a click and a modal that says what it is.
3. **Denial of service by arithmetic.** `while(true){}` in a widget hangs its own
   frame's renderer process; a 300 MB allocation loop is worse. Chromium isolates
   the frame's script but the app can still feel it. Cheap mitigations: a size
   cap (the copy-out's existing 15 MB is generous — a widget-specific 2 MB is
   plenty, see §5), and mounting the frame lazily so a conversation with ten
   widgets doesn't start ten of them at once.
4. **Autoplay.** `AudioContext` came up `running` in the probe *without* a user
   gesture, so a widget could make noise the moment a conversation scrolls past
   it. That is worth closing, but I did not measure a fix: the iframe `allow`
   attribute (deny autoplay, camera, mic, clipboard — nothing a demo needs) is
   the obvious lever, and whether it actually suspends Web Audio under Electron's
   autoplay policy needs its own probe before anyone writes it down as solved.
5. **The store is global.** A `widget://` URL is unguessable but not
   access-controlled, exactly like `attachment://` today. Same posture, same
   note.

Nothing here needs new sandbox *mechanism* — it needs the flags set right the
first time, which is precisely the kind of thing that belongs in a doc before it
belongs in code.

## 4. Real estate, and how the agent is told

Measured in the real conversation card (`MessageCard` on the production
stylesheet, `.convo-timeline` at its 860 px `max-width`): a frame spanning the
card's body gets **828 px wide**. Height is ours to choose; **300 px** is what
the capture below uses, and roughly what a card can give without the timeline
turning into a stack of viewports. Call it **828 × 300**. The fullscreen preview
modal, for comparison, is `92vw × 90vh` (`.preview-modal`) — on a 1600 × 1000
window that is **1472 × 900**, five and a bit times the area.

Three things follow, and only the last is UI work:

**The number goes in the tool description, not in prose.** The
in-container schema is the only place an agent reliably reads before choosing.
Something in the register of the existing `serve_preview` description:

> Your widget is **828 × 300 CSS pixels** — a box inside a comment, not a
> screen. It will not be fullscreened and it cannot ask to be. Lay it out for
> that: one control cluster, one result area, no sidebars, no fixed-width
> columns, no app chrome. If what you want to show does not fit, that is the
> signal to use `serve_preview` instead, not to add scrollbars.

**The prompt's artifact ladder gains a rung.** `orchestrator/src/prompts.ts`
already tells the agent to pick the smallest artifact that answers the question
(screenshot → gif → clip → live demo). A widget slots in *between the clip and
the live demo*: "interactive, but small enough to live in a comment". Without
that sentence agents will reach for the fullscreen tool out of habit — the
inventory in §5 is eight tasks' worth of evidence that we reach for the biggest
hammer available.

**The frame should say what it is.** A caption strip above it ("widget") is the
anti-spoofing chrome §3 asks for.

The honest limitation to write down: a widget author cannot see their widget. An
agent building one gets no feedback about clipping unless it screenshots the
bundle at 828 × 300 itself — which it can, headlessly, the same way this repo's
capture harnesses do. That instruction belongs next to the size.

## 5. Greenhouse's own demos

Every live preview ever advertised in this instance — 39 rows over 13 tasks
(of 292), across two projects. Grouped by task, with what the command actually
did:

| Task | What its demo was | Widget? |
| --- | --- | --- |
| more expressive sounds | esbuild bundle + static file server | **yes** (see below) |
| sounds | esbuild bundle + static file server | yes |
| excalidraw | esbuild bundle + static file server | yes |
| inline drawings | esbuild bundle + static file server | yes |
| side sheets | esbuild bundle + `python3 -m http.server` | yes |
| one review harness | esbuild bundle + `python3 -m http.server` | yes |
| welcome screen | esbuild bundle + `python3 -m http.server` | yes |
| project flip animation | `node .demo-preview/server.js` (workspace gone; a static server by its shape) | likely |
| narration support | real Piper synthesis behind `/narrate`, `/install` | **no** |
| narration voices | same, plus a 63 MB voice download | **no** |
| plan grid, in another repo | `vite` dev server, mock data | yes, if built |
| plan grid demo, in another repo | `vite` with a demo config | yes, if built |
| table render perf, in another repo | one variant is literally `python3 -m http.server` over a built directory, a 916 KB two-file static build | yes, with a caveat¹ |

¹ It is a *performance* demo. A widget frame is 828 × 300, so it renders a
fraction of the rows the fullscreen one does; the numbers would not be
comparable. Fits the mechanism, doesn't fit the purpose.

**11 of 13 could be widgets, and 8 were already serving nothing but static
files** — four of those with `python3 -m http.server` as the whole server, four
with a 30-line Node equivalent. Those containers were thawed, and the human
waited, to hand over bytes a widget would have delivered instantly and would
still be serving after the task was merged. That is the case for building this.

The two that can't are the narration ones, and they are the case for *keeping*
`serve_preview`: they need Piper running on the host, a real download, real
filesystem state. No amount of bundling gets you there.

### The sounds demo specifically

Its demo is `app/scripts/serve-sounds-demo.sh`: `esbuild --bundle` a React
harness, then serve `app/` over HTTP so the page can pull `styles.css` and the
fonts next to it. Nothing dynamic — the "server" is a 30-line static file
handler. So the answer to "can it function fully as a widget demo" is **yes on
the mechanism**: the whole thing inlines into one file, and I ran it.

Both halves of that below — the top card is that request's existing demo page
inlined and dropped in a widget frame **with nothing else changed**; the bottom
is the same sounds rebuilt as a widget. Real `MessageCard`, real stylesheet,
real `widget://` scheme with the §2 policy, real `sandbox="allow-scripts"`:

![the sounds demo as a widget, before and after](./widget-demo-comment.webp)

| | Existing demo page, inlined | Authored as a widget |
| --- | --- | --- |
| Bundle | **446 KB** (131 KB gzipped) — 183 KB minified JS + 250 KB `styles.css` | **13 KB** (4.4 KB gzipped) |
| What's in it | React + the real Configuration popout + the sound engine | the sound engine + a button grid |
| In an 828 × 300 frame | clipped on both axes; the trigger column is off-screen | fits, 60 sounds, scrolls once |
| Fonts | falls back to system fonts — a widget inherits none of the app's CSS | same, and it was designed for it |

The click in the bottom card is not staged: the capture script clicked
*Victory* inside the sandboxed frame and read the app's own `AudioContext` back
out — `{state: "running", sampleRate: 48000, clockAdvanced: true, origin:
"null"}`. **Web Audio works in an opaque-origin widget frame**, which is the one
capability this particular demo lives or dies by.

So: **yes, fully — after a rewrite of its presentation layer, not of its
substance.** The synthesis code is unchanged; what has to go is the app UI it was
wrapped in. That is the honest general answer too: a demo that is "the real
component, at its real size" wants `serve_preview`; a demo that is "the thing
this change does, shown small" is a widget.

## 6. If it were built

Sketch, not a decision — the sizes are the point:

- **Contract** ([`mcp-contract.md`](./mcp-contract.md)): either a `serve_widget`
  tool (`label`, `path to the .html`, optional `height`) or — cheaper — an
  `.html` reference in an existing free-text field, the way a `.excalidraw` link
  became a drawing. The tool is better: a widget is a *card in the submission*,
  like a preview, not an inline element, and a tool call gives it a label and a
  place to put a height without inventing Markdown syntax.
- **Orchestrator**: one pass in `attachments.ts` (a `widget` bucket beside
  `img`/`media`/`file`), in-container validation (absolute path, `.html`, real
  file, ≤ 2 MB), and a row per widget if it is a tool rather than a link.
- **App**: the `widget:` scheme in `main/index.ts` (~20 lines, next to
  `attachment:`), `frame-src widget:` in `index.html`, and a `WidgetCard`
  component in the shape of `PreviewCard` minus the launch machinery.
- **Not needed at all**: podman, ports, thaw, health-checks, idle timers — the
  entire second half of [`live-preview.md`](./live-preview.md).

The prototype that produced this document's numbers was about 200 lines across
those seams, which is the real feasibility answer.

## 7. How to reproduce the numbers

Nothing here is committed as a harness — the prototype was deliberately
throwaway, since the contract decision comes first. To rebuild it:

1. **The probe** (§2, §3): an Electron main that registers `widget:` and serves
   one payload page under a chosen CSP, plus a host page carrying the app's real
   CSP that frames the same payload four ways (`srcdoc`, `data:`, `blob:`,
   `widget:`) and collects what each reports back over `postMessage`. Run it
   under Xvfb like `app/scripts/lib/harness.sh` does.
2. **The capture** (§4, §5): bundle the sounds request's `scripts/harness-sounds.tsx` with
   esbuild and inline it with that branch's `styles.css` into one HTML file
   (446 KB); separately bundle a vanilla-DOM entry that imports only
   `playSound`/`SOUND_GROUPS` from the same branch's `src/renderer/src/sounds.ts`
   (13 KB). Serve both over `widget://`, frame them at 828 × 300 inside the real
   `MessageCard`, and capture the window with `--force-device-scale-factor=2`.
   The window must be **shown**, not `show: false`: `capturePage` on a hidden
   window composites the main frame only, and an out-of-process subframe comes
   out blank.

## 8. What I'd want decided before building

1. **One file, or a directory?** Everything above assumes a single self-contained
   `.html`. It covers every case in §5 except the table-render-perf two-file build, and it
   is what makes `connect-src 'none'` possible. A directory (copied out as a
   tarball, served under one `widget://<uuid>/` origin) would need
   `default-src 'self'` instead, which is a meaningfully larger hole. Single file
   is my recommendation; it is also a constraint agents can satisfy with one
   `--bundle` flag.
2. **A tool, or an extension of the attachment rules?** See §6.
3. **Does a widget replace a poster?** A live preview's poster exists because the
   demo dies with the container. A widget has no such problem — but a
   still-frame fallback may still be wanted for the conversation-list preview
   and for printing.
4. **Height: fixed, or agent-chosen within a cap?** 300 px is a guess that
   happens to fit that demo. A `height` argument clamped to, say, 180–420 px costs
   nothing and stops "add a scrollbar" from being the only answer to a demo that
   needs one more row.

Item 1 and item 2 are contract decisions in the sense of
[`asking-first.md`](./asking-first.md) — a new tool, a new attachment kind and a
new scheme are all things every project would inherit — which is why this branch
stops at the document.

Item 2 was reopened later, from the other side: the review asked whether the
tool should instead become an ordinary Markdown attachment, so a widget can be
written mid-sentence with prose after it. It should, and it now is — the answer,
and what shipped from it, are in
[`widget-attachment-spike.md`](./widget-attachment-spike.md). Everything §9
records about the *frame* still holds; what changed is how a bundle is
referenced, and the rows below say so where they were overtaken.

## 9. Amended as built

The review answered §8 with "please wire it up", so it is wired up, taking the
recommendations above as the answers: **one self-contained `.html` file**, **a
`serve_widget` tool**, **no poster**, and **a height the agent may ask for within
a clamp**. What that turned into:

| Seam | What shipped |
| --- | --- |
| Contract | `serve_widget(label, bundle, height?)`, non-terminal. **Superseded**: a widget is a Markdown attachment now, `![label](widget:/tmp/x.html?height=380)` ([`mcp-contract.md`](./mcp-contract.md) §7 "Widget bundles", and [`widget-attachment-spike.md`](./widget-attachment-spike.md) for why). Pre-validation is unchanged in substance: absolute path, `.html`, real file, ≤ 2 MB — plus the two mistakes the form invites, a *directory* and a bare `.js` bundle, each named in the error. |
| Copy-out | `extractWidget` (`attachments.ts`), its own `attachment://widget/{uuid}.html` bucket and its own 2 MB ceiling. A copy-out failure yields null and the row is dropped, rather than storing a container path that means nothing host-side. **Amended**: the bucket and the ceiling are unchanged, but the copy-out is a branch of `extractAttachments` now, and a failure leaves the same `(attachment error: …)` text every other kind leaves. |
| Storage | a `widget` table beside `preview` (`db.ts`), linked to the turn so it renders under the message that ended it — a submission, or the question an `ask_human` turn ended on, since a widget is as often what the agent is *asking about* as what it is delivering. Height clamped to 180–420 host-side, not trusted. **Superseded**: the reference lives in the message body itself, so it renders where it was written, needs no turn link at all, and is reclaimed by the same text scan every other attachment is; the table is dropped on launch and its rows carried into their messages. The clamp survives, on the stored URL's query. |
| Delivery | a second privileged scheme, `widget://{uuid}/index.html`, served by `protocol.handle` out of the same store with `WIDGET_CSP` as a response header (`app/src/main/`). The uuid is the *hostname*, so each widget is its own origin. `frame-src widget:` added to the renderer CSP. |
| Frame | `WidgetCard.tsx`: `sandbox="allow-scripts"` (nothing else), `allow=""`, lazily mounted 400 px before it scrolls into view, under a caption strip that says "widget". Unchanged by the move to an attachment, except that it is portalled into a placeholder in the message rather than rendered in a strip below it. |
| Prompt | a rung between the clip and the live demo (`prompts.ts`), and the box stated in the tool's own description — which is where an agent actually reads it. **Amended**: stated in every attaching field's own description now, since there is no tool to hang it on. **Amended again** (the prompt revisit, design/prompt-revisit.md): stated once, on submit_for_review's `reply`; every other attaching field points there. **Amended a third time**: on the submit_for_review *tool* description, because Codex drops an over-long property description before the model sees it (design/mcp-contract.md §7). |

Three things worth recording that the spike didn't predict:

- **A widget needs a theme hint.** Framed in the real app the first time, a dark
  bundle sat in a light window looking broken. It inherits none of the app's CSS
  by construction, so the frame URL now carries `?theme=light|dark` — read once
  at mount, deliberately not live, since re-reading it would reload the frame and
  throw away whatever state the human had built up in the demo.
- **Nothing listens for `postMessage`, on purpose.** §3's residual risk #1 is
  handled by *absence*: there is no listener anywhere for these frames, and the
  comment in `WidgetCard.tsx` says so, because the next person to add one is the
  one who needs to know.
- **Capturing it needs the whole app, not a harness.** The frame only works over
  the privileged scheme the main process registers, so `scripts/screenshot-widget.sh`
  launches the *built app* against a seeded throwaway `HOME`
  (`screenshot-widget-seed.mjs` — a real `widget` row and a real bundle in the
  store) instead of loading a harness page into Electron's default app, which
  registers nothing and would frame a blank box. Every other visual capture in
  this repo is a harness; this is the exception, and that's why.

- **"828 × 300" read as a fixed size, because that is how it was written.** Both
  places an agent meets the box — the tool description's headline and the
  `prompts.ts` rung — led with a single pair of numbers, and the clamp only
  appeared in the `height` parameter's own description. In the six widgets built
  since, three took the default 300 and three asked for 320: nobody went near
  either end of 180-420. Both places now say the width is the fixed one and the
  height is theirs to pick, with the range in the same sentence. They also stop
  calling the width a constant: §4's 828 is the conversation column at a normal
  window, and a frame measures 832 in one window and 651 in a 1100px-wide one,
  so a bundle should reflow rather than pin itself to a number. The mechanism
  did not change; only what an agent is told about it.

- **The self-check screenshot read as an artifact to attach.** Both places said
  to screenshot the bundle "before attaching it", and agents attached the
  screenshot too — next to a widget the human can actually use, so the still
  invited a click that does nothing. Neither place said the screenshot was only
  for the agent's own eyes; both now do, and say not to attach it.

Still not done, and still worth doing separately: **the agent cannot see its own
widget**. The tool description tells it to screenshot the bundle at 828 × 300 as
a check on itself, which works but is manual. A `.greenhouse`-provided helper that
does it in one call would remove the last way to ship a clipped demo without
noticing.
