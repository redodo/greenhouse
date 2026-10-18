# Greenhouse — Desktop app

Electron + React + TypeScript (Vite via electron-vite). First vertical: the
**inbox** — create a feature request, watch its task run live, answer
clarifications. The review screen is a later slice.

## Architecture

```
Renderer (React)  ──ipcRenderer.invoke──►  Main (Electron)
      ▲                                        │  spawns
      └───── 'orchestrator:event' ─────────────┤
                                               ▼
                              orchestrator server (SYSTEM node)
                              = ../orchestrator/bin/server.ts
                             (better-sqlite3, spawns Podman per task)
```

The orchestrator runs under **system Node** in a dev checkout, because that is
what the app spawns there; a packaged build spawns its own binary instead (see
below). Main ↔ orchestrator speak newline-JSON over stdio
(`orchestrator-client.ts`); renderer ↔ main use a minimal `window.api`
(`preload/index.ts`).

The renderer's CSS is arranged in cascade layers, declared at the top of
`src/renderer/src/styles.css`: `base` (`base.css`, the defaults for bare
elements such as `button` and `input`), `vendor` (every third-party stylesheet,
each imported through a wrapper in `src/renderer/src/vendor/`) and, above both,
the unlayered rest of `styles.css`. A dependency's rules override our element
defaults on the controls it renders; ours override the dependency's wherever a
selector or a root-level custom property of theirs reaches an element of ours,
whatever the specificity and whichever stylesheet loaded first. A package's CSS
is imported through a wrapper in that directory, never from a module
(`vendor-css.test.ts` fails otherwise); a harness page links the wrapper too.

## Prerequisites

- **Bun** installed — package manager + tooling runtime (see toolchain note).
- System `node` on PATH, which runs the orchestrator server. Node **22.18+**:
  the server is TypeScript that nothing compiles, and 22.18 is where node started
  stripping types by default.
- A Claude subscription login, configured in-app under **Configuration → Accounts**.
  The same login runs requests and reads usage limits.
- Rootless Podman configured — the subuid/subgid setup is in
  [`../README.md`](../README.md#1-configure-rootless-podman-one-time-per-machine).
  The `greenhouse-agent:real` image is **not** something you build: the
  orchestrator builds it on first task creation (`ensureImage()`).

## Run (dev)

```sh
bun install        # installs app + orchestrator deps and Electron's binary
bun run dev        # launches the Electron window
```

This directory is one package of the Bun workspace rooted at the repository
root, whose `bun.lock` pins it. Both commands also work from the root.

`dev` runs `electron-vite dev --watch`, which watches **all three** bundles, each
reloading as much as it has to and no more:

| edited          | what happens                                       |
| --------------- | -------------------------------------------------- |
| `src/renderer/` | Vite HMR — component state survives                |
| `src/preload/`  | rebuild, then the renderer full-reloads            |
| `src/main/`     | rebuild, then Electron restarts (windows reopen)   |
| `../orchestrator/{bin,src,prompts,sandbox}/` | Electron restarts, and with it the orchestrator server |

The `--watch` matters more than it looks, and this is the flag to suspect if the
app starts misbehaving after you merge something. Without it electron-vite builds
main and preload *once*, at startup, and then only ever hot-updates the renderer
— so pulling in a change that touches both halves leaves today's renderer
talking to whatever `window.api` looked like when you started the app. The first
call into a method the running preload doesn't have yet throws, and since nothing
above it catches, React unmounts the whole tree: a live-looking window whose
inputs (or everything) stop responding, with no way back except restarting
`bun run dev` by hand. That skew is why developing Greenhouse in Greenhouse
didn't work.

Two consequences worth knowing:

- An Electron restart closes popout windows and briefly blanks the main one.
  That's the cost of a main-process edit actually taking effect.
- The restart is what makes `requestSingleInstanceLock()` in `src/main/index.ts`
  retry rather than quit on the first refusal. electron-vite spawns the
  replacement without waiting for the old process to exit, and the old process
  keeps the lock until its orchestrator server has shut down, so the new one
  waits for it. See the comment there.
- The orchestrator server is a child process outside the main bundle, so
  `electron.vite.config.ts` adds its sources to the main build's watch list.
  Restarting it pauses the containers of running turns, which the new server
  resumes, and stops every Live Revision, which has to be launched again.

## Zooming

Two different zooms, both per window, and the difference is what reflows:

- **Layout zoom**, on Ctrl+= / Ctrl+- / Ctrl+0 and on Ctrl+scroll: a real page
  zoom (`webContents.setZoomLevel`), so everything is laid out again at the new
  size and persists across windows. Owned by the main process (`enableZoom` in
  `src/main/index.ts`), with the wheel half recognised in the renderer
  (`src/renderer/src/zoom-wheel.ts`) and forwarded there.
- **Pinch zoom**, on a two-finger touchpad pinch: Chromium magnifying the pixels
  it already rendered, up to 3x, over the visual viewport alone. The layout is
  untouched, nothing is stored, a two-finger scroll pans around inside the
  magnified view, and Ctrl+0 drops it back to 1:1. This is the one for checking
  spacing and alignment, since it changes nothing about what it shows.

Chromium has no pinch event for a page, so it delivers a pinch as synthetic
ctrl+wheel events and treats a page consuming one as "the page will handle this
itself", cancelling its own zoom. Both wheel guards are written around that:
`zoom-wheel.ts` recognises those events (`wheel-device.ts`'s `isPinch`) and lets
them through, and `touchpad-scroll.ts` stands down for as long as the zoom is up
so the scroll can pan the magnified view.

**On Linux a touchpad pinch only reaches Chromium on a native Wayland window.**
X11 carries no touchpad gestures Chromium reads, so a window on X11 (or on
XWayland inside a Wayland session, which is what Electron picks by default) never
learns the fingers moved. Firefox is in the same position, which is why its pinch
zoom works in a Wayland session. Electron 33 reads
`ELECTRON_OZONE_PLATFORM_HINT` (`--ozone-platform-hint=auto` does the same, and
is what still works in Electron 38+), so a Wayland session gets a Wayland window
with:

```sh
ELECTRON_OZONE_PLATFORM_HINT=auto bun run dev
```

The gesture is reviewable headlessly, real bundle and all, with
`scripts/screenshot-pinch-zoom.sh` (see below).

## Toolchain notes

- **Why Bun.** On Node 26, `npm audit` crashes (`semver.simplifyRange is not a
  function`) *and* the native Rollup binary (`@rollup/rollup-linux-x64-gnu`)
  SIGBUSes, breaking `electron-vite` build/dev. Bun sidesteps both: no npm
  auditor, and its runtime loads the Rollup binary fine. So the **app tooling
  runs under Bun** while the **orchestrator server still runs under system
  `node`**. No Node-version juggling.
  Both halves are TypeScript, and each is TypeScript in its own way: the app is
  bundled by electron-vite, while the orchestrator is never compiled at all —
  node strips its types and runs the source, so the path spawned below is
  `../orchestrator/bin/server.ts` itself.
- **A packaged build needs no Node at all.** The system-`node` requirement
  above is a dev-checkout arrangement. `scripts/release.sh` +
  `electron-builder.yml` stage the orchestrator (sources, prompts, sandbox
  image sources, its production `node_modules`) under the app's `resources/`,
  and an installed app spawns that copy with its **own** binary in
  `ELECTRON_RUN_AS_NODE` mode (`src/main/orchestrator-client.ts`): the Electron
  we ship bundles Node 24, whose default type stripping is what `bin/server.ts`
  needs, and better-sqlite3's binary loads there without a rebuild because it is
  a Node-API addon. Dev runs keep spawning system `node` exactly as
  before — the packaged/dev fork is `process.defaultApp`.
- **Electron's binary is ours to download.** `electron` on npm is a ~1MB package
  that fetches its ~120MB platform binary separately, and **electron 42.0.0
  removed the `postinstall` script** that used to do it (replaced by an
  `install-electron` bin — upstream now expects the consumer to invoke it). So
  `package.json` invokes `node node_modules/electron/install.js` from its own
  `postinstall` script. Bun runs the lifecycle scripts of workspace packages
  unconditionally, so this needs no `trustedDependencies` entry. The one that
  used to be there for electron's own script is obsolete because the dependency
  no longer has that script.

  Without that hook nothing populates `node_modules/electron/dist`, and
  electron-vite's `getElectronPath` throws **`Error: Electron uninstall`** —
  which is what the electron 33 → 43 upgrade caused until the hook was added.
  `install.js` early-exits when `dist/version` already matches, so re-running
  `bun install` costs ~50ms rather than a re-download. In a locked-down network
  the download needs GitHub — set `ELECTRON_MIRROR` if blocked, or prime
  `$electron_config_cache` with the zip (which is what
  [`.greenhouse/Containerfile`](../.greenhouse/Containerfile) does for task
  containers: extracting from a warmed cache takes 0.66s with no network at
  all). The orchestrator's `nunjucks` dependency arrives with the same
  install, since `../orchestrator` is the other package of the workspace.

  Historical note, in case it resurfaces: under Node ≥26 the *old* extractor
  (`extract-zip`/yauzl) silently unpacked only part of the zip and exited 0,
  which needed a `scripts/fix-electron-install.sh` workaround to unzip by hand.
  Both 42.11.1 and 43.x depend on `@electron-internal/extract-zip` instead,
  which extracts correctly there, so both the bug and the script are gone (and
  the pin below does not bring either back).
- **Electron is pinned to an exact 42.11.1, not a range.** Electron 43 draws a
  four pixel frame around any window whose title bar is hidden, which is every
  window this app opens ([`window-chrome.md`](../design/window-chrome.md)), and
  that is upstream's own regression:
  [electron/electron#52024](https://github.com/electron/electron/issues/52024),
  open, with 42.4.1 named as the last working version. 42.11.1 bundles the same
  Node 24 and the same fixed installer as 43.x and supports every CSS feature
  the renderer uses, so the pin costs nothing today. It does have a shelf life:
  the support window below is three majors, so this has to be lifted, and the
  `^` restored, once that issue lands in a 43 or 44 patch.
- **Electron's Chromium is part of the product, not just the shell.** A Live
  Revision and an agent's live demo are *someone else's* web app framed in an
  iframe (`preview-modal.tsx`), so Electron's bundled Chromium is the browser
  they run in — a page that works in the human's own browser and not in
  Greenhouse is usually this version gap. Electron 33's Chromium 130 predates
  `Uint8Array.prototype.toHex`, which pdf.js ≥6 calls unconditionally, so any
  revision serving a PDF viewer rendered "0 of 0" and a blank page. Keep this
  inside Electron's support window (the latest three majors, which are the ones
  getting Chromium security fixes) rather than letting it drift.

Creating a task needs a **host repo `.git` path** (absolute), e.g.
`/home/you/project/.git`. Data persists in `~/.greenhouse/` — or `~/.adoption/`
if that directory already exists and `~/.greenhouse/` doesn't (see
`orchestrator/src/config.ts`'s `resolveHomeDir`) — shared with the
orchestrator CLI demo.

## Build (no display needed — bundles main/preload/renderer)

```sh
bun run build
```

## Tests (renderer, headless)

```sh
bun run test         # vitest run — one pass, exits
bun run test:watch   # vitest — re-run on change
```

Renderer component tests run under Vitest + jsdom + Testing Library (config in
`vitest.config.ts`, global setup in `src/renderer/test/setup.ts`). They render a
component in isolation and stub the `window.api` surface per-case, so no Electron
main process, Podman, or orchestrator is involved. Test files live next to the
code as `*.test.tsx`. Whole-`Task`/`Review` fixtures come from
`src/renderer/src/test-fixtures.ts` rather than a literal per file — they're typed
without an `as Task` assertion on purpose, so adding a column to `Task` breaks
compilation in that one place instead of leaving every test's own literal quietly
stale (which is how five `Review` fixtures ended up missing `baseRemote`). The
capture harnesses under `scripts/` build their fixtures from the same module, for
the same reason. Vitest transpiles without typechecking, and neither
`electron-vite` nor `esbuild` reads types either, so that only shows up under:

```sh
bun run typecheck   # tsc --noEmit over all three projects: main/preload, renderer, scripts/
```

Keep it green — it is the only thing that catches a fixture that has drifted from
its type, in a test or in a harness. (Four screenshot scripts had been failing for
weeks on a harness still stubbing `lspQuery` with the pre-`status` LSP shape.)

`setup.ts` stands in for the browser parts jsdom leaves out (`scrollIntoView`,
`PointerEvent`, `Element.animate`, a canvas context), and for one part jsdom
implements perfectly well: **web storage**. Vitest's jsdom environment copies the
jsdom window's keys onto the global and keeps a key Node declares itself only
when the key is in Vitest's own list of DOM interfaces, where storage has never
appeared. Node 26 declares both, unflagged: `localStorage` reads as `undefined`
unless the process was started with `--localstorage-file`, and `sessionStorage`
is a store of Node's own that lives for the whole process. So the renderer's bare
`localStorage.getItem` reached Node's `undefined` and every test mounting `<App>`
threw during mount: 186 failures across 38 files under Node 26, on a commit whose
suite was green under Node 22. `setup.ts` now does that copy itself, and
`src/renderer/test/environment.test.ts` says so by name if jsdom's storage ever
stops arriving.

## Screenshotting the app (headless)

```sh
bun run build                      # if out/ doesn't exist yet
bash scripts/screenshot.sh out.png # ~2s
```

Launches the built app under a throwaway Xvfb display and captures a PNG
straight over the Chrome DevTools Protocol (`Page.captureScreenshot`) using
Node's built-in `http`/`WebSocket` — no Playwright/browser-automation
dependency to install, and no `app.close()` handshake to hang on (the sandbox
image doesn't have a dbus/session bus, which makes Electron slow to shut down
cleanly; this script just `kill -9`s the whole process group instead of
waiting for it). A prior attempt at "screenshot the app as-is" drove this via
`playwright-core`'s Electron driver and took ~8 minutes, mostly stuck waiting
on a hung shutdown; this path takes ~2 seconds.

`screenshot-shortkeys.sh` boots the real app the same way, rather than mounting
the component standalone the way the harnesses further down do: what it captures
is *where in the window's own title bar strip* the Shortkeys button sits, and
only the shipped strip can settle that, since the gap Electron's window controls
hold at the right end is what decides how far in the button lands.

```sh
bash scripts/screenshot-shortkeys.sh out.png   # + out-strip.png (the strip's right end at 3x), out-mac.png and out.gif (hold Ctrl+/ → release)
```

`out-mac.png` is the same modal with `navigator.platform` overridden to a Mac's
(via CDP, then a reload — `shortkeys.ts` reads the platform once at load), so the
`⌘` spelling of every `Mod` chord is reviewable without a Mac.

It asserts as it goes — the button has to arrive (the strip loads it as a chunk
of its own), the modal has to appear on the Ctrl+/ keydown, vanish on
the keyup, survive a click, and close on Escape, and on a faked Mac no chord may
still read Ctrl — and prints the card's
scrollHeight/clientHeight, so a shortcut added to `shortkeys.ts` that no longer
fits shows up here instead of as a silently clipped last section.

`screenshot-add-project.sh` boots it for the same reason one item further down
that rail: the Add project button is deliberately *not* shaped like a project
(`.rail-add`), so what there is to judge is how it reads beside real ones, and
it seeds three scratch projects against a throwaway `HOME` to have them.

```sh
bash scripts/screenshot-add-project.sh out.png   # + out-rail.png (the rail at 3x), out-tip.png (the hover tip, 2x) and out.gif (pointer arrives → tip)
```

The tip comes from a real hover rather than a forced state, and the capture fails
if it never arrives, so a broken `useHoverTip` shows up here instead of as an
empty frame. `MODE=light` shoots the other palette.

`screenshot-project-rail-scroll.sh` is the same setup with the rail *full*: it
seeds twelve scratch projects so the list overflows, then wheels it to the bottom
and back.

```sh
bash scripts/screenshot-project-rail-scroll.sh out.gif
```

What the frames show is that Add project keeps its place under the scrolling list
and that each edge fade is *sized by the scroll offset* — growing in over its ramp
as the list leaves that end and thinning back to nothing as it returns. It scrolls
by gliding the scroller in a rAF loop rather than dispatching wheel notches,
because a 48px-a-notch scroll would read as steps whatever the fade did. It also
asserts all of that (the list must overflow; the fades must measure `0/36` px at
the top, `18/36` halfway up the ramp, `36/0` at the bottom), so a rail that
silently stopped scrolling — or a fade that snapped instead of ramping — fails the
capture rather than producing a plausible gif. One assertion is made in **pixels**:
it samples a point on an avatar disc under the top fade and the same point on a
disc in the clear, because heights and gradients can all be right while the fade
paints *behind* the projects it is there to fade out — which is what a missing
`z-index` did once. `MODE=light` shoots the other palette.

`screenshot-drag-hover.sh` is that rail again, but the subject is everything
*else*: while a project is carried the pointer must not also hover the page it
travels over (`project-drag.ts`'s `.project-dragging` on `<html>`). It seeds four
scratch projects and four draft requests against a throwaway `HOME`, picks a
project up for real, parks the pointer over a request row, and shoots both states
of one live gesture — the class stripped off mid-drag (what the old code did) next
to the class on — captioned and stacked side by side.

```sh
bash scripts/screenshot-drag-hover.sh out.png
```

It prints which row `:hover` matched in each half, so a capture where the fix
silently stopped working says so instead of producing two identical frames.
`MODE=light` shoots the other palette.

`screenshot-media.sh` boots the real app too, and for the same kind of reason:
its subject is an **audio/video attachment playing in a message**
(`design/mcp-contract.md` §7 "Audio & video"), and the whole path worth checking
lives outside the renderer — the main process serving
`attachment://media/<uuid>.<ext>` off disk with a media MIME and a byte range, the
window's own `media-src` CSP, and Chromium's media stack accepting it.

```sh
bash scripts/screenshot-media.sh out.png   # + out-playing.gif (all three clips mid-playback)
```

It seeds a throwaway `HOME` (`scripts/screenshot-media-seed.mjs`: a real
orchestrator DB plus a webm/wav/mp3 made on the spot with `ffmpeg` — no fixture
bytes checked in) and then **asserts** rather than just shooting: every player has
to reach `readyState >= 1`, report a real `duration` (a video its `videoWidth`
too), advance its `currentTime` under `play()`, and land a seek. That matters
because the failure mode here is invisible in a still — before the `attachment:`
scheme was given Electron's `stream` privilege every clip failed with a bare
"Format error", and a screenshot of an unloaded player looks like a screenshot of
a working one.

`screenshot-chalkboard.sh` boots the real app for a third reason again: its
subject is the **project chalkboard** (`src/renderer/src/Chalkboard.tsx`), and
what makes that a chalkboard rather than a canvas is that what you draw is stored
per project and is still there next launch — which only means anything against
the real orchestrator and the real SQLite behind it.

```sh
bash scripts/screenshot-chalkboard.sh out   # out-{empty,drawn,erased,zoomed,zoomcheck,panned,relaunched,wiped}.png + out.gif
```

It seeds a throwaway `HOME` (`scripts/screenshot-chalkboard-seed.mjs`: a real
orchestrator DB with a few projects and requests, and deliberately **nothing
selected**, which is the state the chalkboard fills), drives real
press/move/release input with each of the three mouse buttons, and then **kills
Electron and launches it again on the same HOME** — the board has to come back
off disk, not off anything still in memory. It asserts as it goes, reading the
stored board through `window.api.getChalkboard` rather than off the picture: a
gif of a canvas proves nothing about what got saved. Two of those assertions are
things a picture can't carry at all — that erasing leaves the grain of the chalk
it didn't touch byte-identical (a hash of the painted pixels either side of a
sweep), and that a line drawn zoomed in is stored at the same chalk width as one
drawn zoomed out. The captions in the gif are
painted by the capture script, because a held mouse button is invisible in a
screencast (Chromium composites no cursor) and a right-drag would otherwise look
exactly like a left one.

`screenshot-pinch-zoom.sh` boots the real app for a fourth reason: **pinch zoom**
is a property of a window the main process made, since `enableZoom`'s
`setVisualZoomLevelLimits` is what permits it at all, and a static harness page
(opened by Electron's own default app) never gets that call.

```sh
bash scripts/screenshot-pinch-zoom.sh out.gif   # + out-{normal,zoomed,panned}.png
```

It seeds a throwaway `HOME` (reusing `scripts/bench-startup-seed.mjs`, so the
zoom has an inbox to magnify) and drives a real touchpad pinch with
`Input.synthesizePinchGesture` and `gestureSourceType: 'mouse'`, which is
Chromium's own touchpad-pinch synthesis: the gesture travels the same
`GesturePinchUpdate` path a two-finger spread does, synthetic ctrl+wheel
included. It prints the page scale and visual-viewport offset it measures at each
step rather than leaving the gif as the only evidence, so a guard that starts
swallowing the gesture again shows up as `1.00x` here. The one part no container
supplies is a physical touchpad, and with it the platform question above: an X11
window would report the same `1.00x` however correct the code is.

`screenshot-scroll-clamp.sh` boots the real app for a fifth reason: its subject
is what the **overlay scrollbars** do to a scroller, and `src/renderer/src/main.tsx`
is the only thing that calls `installOverlayScrollbars()`. Every harness page
below mounts components without it and keeps Chromium's own scrollbars, so a
harness capture of this has nothing to photograph.

```sh
bash scripts/screenshot-scroll-clamp.sh out.gif   # + out-{codebase,request}.png
```

It seeds a throwaway `HOME` (reusing `scripts/bench-open-request-seed.mjs`, whose
project is this repo, so the Codebase tab lists this checkout's files), reads a
long way down a file in the Codebase tab and switches back to Requests, which is
the gesture that asks the pane's shared scroller to hold an offset the request
pane, filling the box without scrolling it, cannot have. Where that lands is
asserted as well as photographed: the request pane has to overlap the box's
visible area, and the offset has to be one the content alone reaches, measured
with the two `.os-scrollbar` elements untranslated (`overlay-scrollbars.ts` has
the mechanism, and why a reading taken after that measurement reports the answer
rather than the state). It runs on a **2x display**
(`--force-device-scale-factor=2`, so the stills come out at 2x) because the
offset it leaves the file at is a fractional one, 2000.5, and a 1x display snaps
that to a whole pixel: the clamp decides whether to measure by comparing the
offset with two sizes that are rounded to whole pixels, and a fractional offset
is what lost that comparison, so a whole-pixel run passed while a 2x display or
a zoomed window still went black. A run whose display snapped the offset fails
on that alone, the way one without overlay scrollbars does.

`screenshot-tab-scroll.sh` boots the real app for a sixth: a request's tabs each
scroll in a box of their own (`src/renderer/src/tab-body.tsx`) and each keeps an
offset of its own, which a harness page has no orchestrator to store. It reads
the Conversation and Files changed of one request to different depths, switches
between them, and switches to another request and back, asserting after every
return that each tab is at the offset it was left at: from the tab's own box
within a switch to the other tab, and from the pane's memory across a request
switch. It then reads the task row's per-tab columns out of the seeded database
to prove those offsets were stored, which is what a restart brings each tab back
from, without a second Electron launch to reload them.

```sh
bash scripts/screenshot-tab-scroll.sh out.gif   # + out-{conversation,diff}.png
```

## Recording a UI animation (headless)

```sh
SLOWMO=4 bash scripts/screenshot-config-exit.sh out.gif global   # or: project
```

Same Xvfb + Electron + CDP mechanism, but records a `Page.startScreencast`
instead of a single frame and drives the config popups open/closed, so an
animation can be shown in a review rather than described. Two knobs matter:
the app is launched with `HOME` pointed at a throwaway dir (it creates a
scratch project, which must not land in your real `~/.greenhouse`), and
`SLOWMO` stretches *both* clocks — `Animation.setPlaybackRate` for the CSS
animation and a wrapped `window.setTimeout` for the JS delay that keeps a
closing overlay mounted. Slowing only one desyncs them and the overlay
unmounts mid-fade. Worth it because the screencast only manages ~15fps here,
which is 2 frames of a 140ms exit.

## Rendering a sound (headless)

```sh
bash scripts/render-sounds.sh /tmp/clips jingle greenhouse1   # → /tmp/clips/*.mp3
bash scripts/render-sounds.sh /tmp/clips $(bash scripts/render-sounds.sh --ids)  # the lot
```

The same Xvfb + Electron + CDP mechanism again, for the one thing a screenshot
can't carry: it loads the real `sounds.ts` and hands it an
**`OfflineAudioContext`** before it builds its own, so the voices it schedules
render into a buffer instead of a speaker — the app's actual synthesis, not a
re-implementation of the recipe table. The harness
(`scripts/harness-sound-render.tsx`) WAVs that buffer and hands it back over CDP
as base64; ffmpeg makes it an mp3 that plays inline in a review.

One page load per sound, because the module keeps the first context it is given
and `startRendering()` only works once. Two things the script insists on: a
render whose peak is ~0 fails loudly (a recipe that scheduled nothing would
otherwise write a valid, silent file), and the mp3 gain is one factor across
every clip (`GAIN=4` by default) rather than per-file normalisation — the app's
own peaks sit near 0.1, and levelling each clip separately would erase the
loudness differences between the two candidates you're comparing.

Every capture *and* benchmark script drives Chromium through one shared module,
`scripts/lib/cdp.mjs` — target discovery, the CDP `send()`, `evalJs`, the click/
drag/keypress gestures, `page.shot()`, the screencast buffer with its
frame-picking rules, and (for `bench-*.sh`) `waitFor` a harness's ready flag plus
`measure`, which diffs Chromium's own `Performance.getMetrics` counters across a
phase. `scripts/lib/harness.sh` is its shell half (throwaway Xvfb,
`esbuild` of a harness bundle, Electron launch, cleanup, ffmpeg). What stays in
each script is only what makes that capture that capture:

```sh
CDP_PORT="$PORT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';
await run(async (page) => { ... });
EOF
```

The same screencast mechanism drives the interaction harnesses, which mount the
real components standalone (esbuild bundle + the production stylesheet) instead
of booting the app, so no orchestrator/task is needed:

```sh
bash scripts/screenshot-image-flip.sh out.gif                        # click-to-enlarge FLIP + ←/→ between images
bash scripts/screenshot-image-nav.sh out.gif                         # the same stepping by mouse: the arrow buttons flanking the "X / N" counter
bash scripts/screenshot-zoom-close.sh out.gif                        # closing a *zoomed* enlarged image: the flight home, sampled around the press and played at quarter speed
bash scripts/screenshot-escape-claim.sh out.gif                      # an overlay holding the focus: Escape closes the enlarged image, hands the caret back, and leaves the request alone
bash scripts/screenshot-doc-sheet.sh out.gif                         # doc reference → side sheet
bash scripts/measure-ref-gaps.sh                                     # (no image) the visible icon↔label gap of a doc link (message vs. doc sheet) and of a request link
bash scripts/screenshot-doc-toc.sh out.gif                           # a Markdown file sheet's contents: docked column → drag narrower → header button
bash scripts/screenshot-deep-dive.sh out.gif                         # select code → ask the agent → answer
bash scripts/screenshot-sheet-stack.sh out.gif                       # peek → file → peek, then drag the sheets wider
bash scripts/screenshot-search-sheet.sh out.gif                      # select a string in the diff → search sheet → open a hit
bash scripts/screenshot-diff-search.sh out.png                        # Ctrl-F in the diff, on a query spanning several syntax tokens
bash scripts/screenshot-snippet-request.sh out.gif                    # select code in the diff → add it to a draft request, fenced
bash scripts/screenshot-suggestion.sh out.gif                        # comment on a range → Suggest change → edit it → posted as a two-side diff
bash scripts/screenshot-sheet-close.sh out.gif                       # that stack closing, beside how it closed before the scrim tracked it
bash scripts/screenshot-file-rev.sh out.gif                          # a task file sheet → pick a project revision → back out
bash scripts/screenshot-image-file.sh out.png                        # an image file opened: the Codebase view, the lightbox, a file sheet on a task's clone
bash scripts/screenshot-dep-peek.sh out.png                          # peek on a symbol imported from a dependency, with and without node_modules
bash scripts/screenshot-codebase-stats.sh out.png                    # the Codebase tree's statistic picker, its shading (on and off) and the hover breakdown
bash scripts/screenshot-error-boundary.sh out.png                    # a real throw caught per pane / per sheet / at the window root
bash scripts/screenshot-renderer-crash.sh out.png                    # a real renderer *process* kill: the window main reloaded, saying why
bash scripts/screenshot-review-state.sh out.gif                      # expand a section, fold a file, mark one viewed → comment → reload
bash scripts/screenshot-commit-viewed.sh out.gif                     # mark a file viewed in one commit → Next/Prev: it's viewed in that commit only
bash scripts/screenshot-review-submit.sh out.gif                     # "Submit review" → the note form it opens → submit (+ a comment card at 620px)
bash scripts/screenshot-lsp-setup.sh out.png                         # the peek's "no language server" text-match fallback, its walkthrough + the request that pre-fills
bash scripts/screenshot-search-affordance.sh out.gif                 # hover a word in a Markdown diff: the box lights up, and its click opens the matches
bash scripts/screenshot-lsp-build.sh out.gif                         # a peek waiting out its project image build, with the build's log streaming in the sheet
bash scripts/screenshot-lsp-commit-peek.sh out.png                   # a peek taken commit by commit, resolved at head, beside what the same click used to resolve
bash scripts/screenshot-image-build.sh out.gif                       # a request waiting out its container image build, the log streaming under "Building podman container…"
bash scripts/screenshot-claude-update.sh out.png                      # Configuration → Claude Code: the version card in each of its states, and the automatic update's switch
bash scripts/screenshot-usage-hold.sh out.png                        # hold `u` → the usage rail item highlights and its details open, release → gone
bash scripts/screenshot-terminal.sh out.gif                          # the header's Terminal action, the emulator setting, and an integrated request without it
bash scripts/screenshot-composer-draft.sh out.gif                    # type a reply → switch requests → switch back, the unsent reply still there
bash scripts/screenshot-mod-enter.sh out.gif                         # type a reply → Ctrl-Enter → it posts and the box empties, with nothing clicking Send
bash scripts/screenshot-escape-blur.sh out.gif                       # type a reply → Escape steps out of the box, text and all → `\` back into it
bash scripts/screenshot-line-markers.sh out.gif                      # drag-select a passage in the compose box → Quote → Preview → Quote again → Numbered list
bash scripts/screenshot-context-dir.sh out.gif                       # a new request's folder button: what it chose is a context directory on the spot, no Add
bash scripts/screenshot-task-suggestion.sh out.gif                   # a suggested follow-up's Markdown body: one line → View more → View less
bash scripts/screenshot-sounds.sh out.png                            # Configuration → Sounds and narrator: the three per-action switches, one switched off, and the live demo's poster
bash scripts/screenshot-narration.sh out.png                         # the narration row in each state of its voice download (ready / missing / downloading / failed), and the live demo's poster
bash scripts/screenshot-font-picker.sh out.gif                       # Configuration → Fonts: the machine's own installed fonts listed, one picked, and a stack typed by hand
bash scripts/screenshot-activity-connector.sh out.gif                # four turns' generated live-activity connectors drawn on, then a dot sent down each per step
bash scripts/screenshot-activity-connector.sh out.png variety        # …and a contact sheet of 30 generated routes, over the bounds/keep-outs they are vetted against
HARNESS_THEME=nord HARNESS_MODE=dark bash scripts/screenshot-doc-sheet.sh out.png
```

`screenshot-sounds.sh`'s subject is the one thing a still can't carry, so its
harness is also served live — `bash scripts/serve-sounds-demo.sh 30000` (a live
demo's shape, bound `0.0.0.0`) puts the same real Configuration section
on a page with a button per action, each firing the very `playActionSound()` the
app's own call sites do, so the sounds can be *heard* and switched off. The
sounds are synthesized in `sounds.ts` (oscillators + envelopes, no audio files);
rendering each through an `OfflineAudioContext` is how you check one is audible
and not clipping without listening.

`screenshot-narration.sh` / `serve-narration-demo.sh` are the same pair for the
narration row under those switches, and for the same reason — a voice is even
less capturable than a chime. The stills come from `?fixture=` so the states a
machine with the voice installed can't show (nothing downloaded, mid-download, a
failed download) are still in the set. The demo server is the one harness that
isn't fully stubbed: it imports the app's own `src/main/narrate.ts` and answers
`/narrate` (and the voice picker's `/status`, `/install`, `/remove`) with the real
thing, so what it plays is what the app says, in whichever of the curated voices
and at whatever speed the row is set to — including really downloading one it
hasn't got. It installs the default voice into `~/.greenhouse/piper` on first run
(~90 MB, the same place and code the checkbox uses), and without it the page still
renders — it just can't say anything. `speak()`'s output is a plain 22.05 kHz WAV, so
`python3 -c "import wave; …"` over its RMS envelope is how you check a line is
speech-shaped (syllable-count-many bursts of energy, silence at both ends)
without listening to it.

`screenshot-deep-dive.sh` drives the selection as real CDP mouse
press/move/release rather than a scripted `Selection` call, so the gesture it
captures is the one a human makes — and it writes `-button.png` / `-asked.png` /
`-answered.png` alongside the gif for the three states worth showing on their
own. `HARNESS_LONG=1` makes the agent answer at a length that overflows the
sheet, for the case where the chat has to scroll under a pinned composer.
`screenshot-sheet-stack.sh` is the same idea for the side-sheet stack: it
overrides the viewport (Electron's default-app window is 800×600, narrower than
the sheet-width clamp allows for), builds the trail with real clicks and then
press-move-releases the resize handle, writing `-stacked.png` / `-wide.png` /
`-back.png`. `screenshot-sheet-close.sh` reuses that harness to capture the
*close*, and does it twice in one process — once with the pre-fix rules
re-injected as a later stylesheet — because a mis-timed scrim is only visible
next to a timed one. It aligns the two runs on the `animationstart` of the
panels' slide rather than on the click that triggered it (click→first-frame
latency varies by tens of ms, which is a sixth of the whole animation), and
captures in light mode by default: the scrim is 32% black, which against the
dark themes' near-black `--bg` is a difference of two values.
`screenshot-dep-peek.sh` is the still-only one of the family: two captures of the
peek on the same imported symbol — `<out>` in a reviewed tree with no
`node_modules` (the language server's own "Cannot find module 'react'…" passed on
in place of a location) and `<out>-installed.png` with
dependencies present (straight into `app/node_modules/@types/react/index.d.ts`).
Both answers are the real `LspManager`'s, recorded from a host-mode run against
this repo and replayed by `harness-dep-peek.tsx`, so the sheet is production code
showing engine output rather than a mock-up.
`screenshot-lsp-setup.sh` is its sibling for the *unsupported* answer, the same
recorded-not-invented way: `<out>` is a language the project configures no server
for, where the peek answers with a text search for the clicked word (the matches
are `searchWorkingTree`'s own, recorded over this repo) under the note that offers
the setup, `<out>-setup.png` is the walkthrough that note expands, and
`<out>-not-installed.png` a configured server the project's image lacks — a failed
lookup, which correctly stays a one-liner instead. It also clicks the
walkthrough's "Have an agent set this up" button and captures what it opens
(`<out>-request.png`) — the real `NewRequestWindow`, pre-filled, since spawning a
window is the main process's job and a harness page has none.

`screenshot-lsp-build.sh` is the third of that family, for the *wait*: a peek on a
project whose derived image nothing has built yet, which waits the build out and
shows it. Both halves are recordings — a verbatim `podman build` log (captured
through `ensureProjectImage`'s own `onLog`, with the ms each line arrived at, so
the box fills at the rate a build really prints) followed by the same recorded
`LspManager` answer `harness-dep-peek.tsx` uses. `SPEED` (default 3) replays the
19.3s build that many times faster; `SPEED=1` is real time. Stills at three points
(`-build.png`, `-late.png`, `-answer.png`) plus the whole sequence as the gif.

`screenshot-lsp-commit-peek.sh` is the fourth, for *where* a click resolves. It
captures the same click on `renderCount` in one commit's diff twice, differing
only in whether that line is carried forward to the tree the server indexed
(design/review-view.md §5 "The same walk, for a click"): `<out>-unmapped.png` is
what the click sent before that translation existed, the sheet titled with the
word under the pointer and filled with the symbol that line number holds at head,
and `<out>.png` is the same click now. It is a trio of its own rather than a
`harness-review.tsx` fixture because its answers are generated per run:
`scripts/lsp-commit-peek-seed.mjs` builds a two-commit branch, asks `git.ts` for
that commit's diff and its line map to head, and asks a real
`typescript-language-server` over the real head tree for both positions, which the
page loads as a `.data.js` and the stub answers *by position* rather than per
fixture.

`screenshot-search-affordance.sh` is the fifth, for the *gesture* that reaches
that fallback: a word in a real Markdown diff, the review's own hover box the
pointer paints over it (the same box a resolved token gets, since the affordance
means "clicking this answers" and the sheet says which answer arrived) and the
sheet full of matches the click opens. Those matches are another recording of
`searchWorkingTree` over this repo, so the sheet lists what a grep for that word
really answers. The zoom still is a crop of a full frame rather than a clipped
capture: a clipped `Page.captureScreenshot` resizes the surface under the
pointer, which lands as a mouseleave, so that frame comes back with the highlight
already hidden.

`screenshot-image-build.sh` is the same wait in the *conversation* — the container
image a starting turn is being built, under the activity row's "Building podman
container…" — and is built the same way: the real `ActivityPeek` driven by the real
`useImageBuildLog` hook, fed a verbatim 22.1s `podman build` log recorded through
`ensureImage`'s own `onLog` (`harness-image-build.rec.ts` says what it built), and
replayed on the orchestrator's own 300ms snapshot throttle. It runs past the end of
the build too, because the box going away with it is as much the behaviour as the
box: `-early.png` (filling), `-late.png` (the tail at `Successfully tagged`),
`-agent.png` (the agent engaged, peek box in its place). Same `SPEED` dial.
Every capture that mounts `ReviewView` shares one harness,
`scripts/harness-review.tsx` (two dozen of them by now, from
`screenshot-review-state.sh` to `screenshot-search-affordance.sh`:
`grep -l harness-review.tsx scripts/*.sh` is the current list, and
`screenshot-search-sheet.sh` counts twice, since `SURFACE=codebase` gives the
Codebase tab). Which review it shows is a query parameter,
`harness-review.html?fixture=<name>`, and that file's own header names every
fixture it answers to. Each fixture is a diff, a task and the `window.api`
answers that flow needs; a new review capture is an entry in its `FIXTURES` map,
not another `.tsx`/`.html`/`.sh` trio.

`screenshot-snippet-request.sh` is the two-pane one: its fixture mounts the real
`ReviewView` *and* the real `DraftDetail` compose form side by side, because the
gesture it captures ends somewhere else than it starts — a selection in the diff,
the request picker under it, and the fenced snippet arriving in the draft's own
form (`-actions.png` / `-menu.png` / `-landed.png` beside the gif). Only the
orchestrator's `appendToDraft` is stubbed, and it broadcasts the changed row the
way the real one does, so the form takes the snippet in through its own
adopt-an-append path rather than being re-mounted with it. Its drag starts at
column 2 of a line rather than column 0: the code cell's own "+" (add a comment)
button overlays the first few pixels of every line, and a press there hits the
button instead of placing a caret.
`screenshot-suggestion.sh` captures a **suggested change** end to end
(design/review-view.md §8): a gutter drag over two diff lines, the composer
toolbar's "Suggest change" button filling a fenced block with those lines' current
text, a real click-and-type edit inside the block, and the posted comment
rendering as a two-side diff (`-prefilled.png` / `-edited.png` / `-posted.png`
beside the gif).
The edit is aimed with a caret measured off the draft's own text — the composer is
a contenteditable, so its lines have no selectors for `caretAt()` to aim at.
`screenshot-comment-box.sh` captures the **compose box** itself
(`comment-box.tsx`) — the Write/Preview split and the icon-only format toolbar —
in the three shapes it takes (`-gallery.png`: a request description, the same
text previewing, a review comment on a range with its extra *Suggest change*
button), plus the driven sequence as `-write.png` / `-preview.png` or a gif:
typing, a double-click on a word, Bold from the toolbar (which writes the `**`
markers into the source), a second line marked as a bullet, then Preview. Two
things its harness needs that a static one doesn't: Enter has to be dispatched
**with `text: '\r'`** or Chromium treats it as a bare key event and never breaks
the line, and its page links the same `@fontsource` faces `main.tsx` does —
without them the emphasis the Preview half renders comes out at the fallback's
only weight, so the capture couldn't show the two halves differing at all.
`screenshot-line-markers.sh` is the toolbar buttons whose subject is a
*selection*: it drag-selects three lines of a draft, presses **Quote**, previews
the one blockquote they became, presses Quote again to take it back off, and
presses **Numbered list** on the same still-selected passage to see it counted up
(`-quoted.png` / `-preview.png` / `-unquoted.png` / `-numbered.png` beside the
gif). It exists because `linePrefix` (richtext.tsx) needs a live editing host to
run in at all: jsdom implements neither `execCommand` nor a contentEditable, so
the Vitest suite pins which commands each button asks for and this pins what they
do.
`screenshot-attach-file.sh` reuses that same harness for the toolbar's
**Attach a file** paperclip: since a native file dialog can't be driven
headlessly, the pick is delivered the way Chromium delivers one, with
`DOM.setFileInputFiles` on the box's own hidden input, and everything after it
(the downscale, the attachment store, the strip) is the real path.
`screenshot-file-rev.sh` drives one file sheet's own header — the
revision selector on a task file (clone → the project's `main`) and the back
control on the first sheet of a stack — writing `-open.png` / `-menu.png` /
`-main.png`; its harness page (`scripts/harness-file-rev.html`) is also fine to
serve as a live demo once its bundle is built.
`screenshot-codebase-stats.sh` is stills-only too — the Codebase sidebar's
statistic picker over the tree, plus `-file-tip.png` / `-dir-tip.png` for the
breakdown a hovered number reveals (a file's, and a directory's sum) and
`-repeated.png` for the same tree after the picker switches to another statistic —
which is also the capture to check the percentile shading in, since the tint moves
with the selected statistic — and `-unshaded.png` for the same tree with the
shading toggle off (the script asserts rows really were tinted before the click and
really aren't after, since "no tint" and "captured the wrong thing" look identical
in a PNG). Last it reloads the page as `?stats-error=1` for `-no-scc.png`, the
same sidebar with no statistics at all: that explanatory line is a top-level child
of the mirrored `.tree`, so the script also asserts it undoes the scrollbar mirror
rather than rendering as backwards text. `HARNESS_MODE=light` is worth a second
run: the ramp is `color-mix`ed from `--accent`, so light mode is where it can go
wrong.
Its numbers aren't fixtures: the script runs the orchestrator's own `scc` wrapper
(`orchestrator/src/scc.ts`) over this repo and feeds the result in as the IPC
calls the components make — through that wrapper's host escape hatch (`{ host:
true }`), since there's no project image to count in here, so it needs `scc` on
PATH even though the app itself doesn't. It also
scrolls a row into view before hovering it — the picker/search/revision header
above the tree pushes deep rows past the viewport, and a mouse event dispatched
outside the viewport hovers nothing. Its capture stays at `deviceScaleFactor: 1` — at 2 the
emulated viewport and the real surface disagree, so hovers land on the wrong row
and the portaled tooltip misses the capture entirely.

`screenshot-error-boundary.sh` is the odd one out of the family in that its
harness mounts the whole real `App` rather than one component, because what it
has to show is *scope*: which parts of the window survive a throw. It breaks the
app three ways for real (a malformed `commits` payload in the conversation, a
malformed LSP answer in a peek sheet, a missing `window.api.listTasks` — the
dev-reload skew) and writes `-pane.png` / `-sheet.png` / `-window.png`, expanding
each banner's stack disclosure first. Nothing about the banners is mocked: the
throws come out of production components and `ErrorBoundary.tsx` catches them.

`screenshot-renderer-crash.sh` is the only capture in the family that uses no
harness and no CDP at all. It runs the built app against a throwaway seeded
`HOME` (`bench-startup-seed.mjs`, as `bench-startup.sh` does), `kill -9`s the
window's own render process, and grabs the display with `ffmpeg -f x11grab`
before and after. Both departures are forced by the subject: a CDP socket dies
with the renderer it is attached to, and a fresh client attaching to the page
main reloaded in its place connects and then answers nothing; and of the ways to
end a renderer, SIGKILL is the one that reliably reaches Electron (crashpad
swallows SIGSEGV/SIGABRT, and CDP's `Page.crash` fires only sometimes). What it
shows is `render-process-gone` handled end to end: the reloaded window, its state
back, and `RendererCrashBanner.tsx` on top saying what happened. Captures in
light mode by default; `MODE=dark` for the other one.

`screenshot-review-state.sh` captures the review's per-file view state — the
viewed marks, the folds and an expanded context section — surviving a comment and
then a reload, which is the whole point of it and impossible to show in a still.
Two things about it are unlike the others: it serves the harness over
`http://127.0.0.1` rather than `file://` (the folds are remembered in
`localStorage`, and a `file://` page has no usable one), and its stubbed
`window.api` keeps its own viewed marks + threads in `localStorage` too, standing
in for the task row the orchestrator persists them on — otherwise the reload at
the end would look like it lost them. Frames are resampled onto a fixed 8fps
real-time axis before the gif is encoded: the screencast only emits on visual
change, so one-frame-per-capture would replay a 15-second sequence in three. It
writes `-set.png` / `-after-comment.png` / `-after-reload.png` alongside the gif,
captured outright rather than fished out of the screencast by timestamp.

`screenshot-commit-viewed.sh` is its commit-by-commit sibling: two commits that
both change the same file, where ticking that file off in one and stepping to the
other with Next shows the mark (and the fold it causes) belonging to the commit it
was made in. Its fixture keeps its viewed marks in memory and never reloads the
page, so `file://` is enough. Writes `-viewed.png` / `-next.png` / `-back.png`.

`screenshot-commit-nav-menu.sh` drives the same two commits from the diff's
right-click menu instead of the commit header: the Prev. / Next commit pair the
menu adds while one commit's diff is on screen, with the half that has no commit
to step to disabled. Writes `-first.png` / `-stepped.png` /
`-last.png` and a `-crop.png` framing of each menu.

`screenshot-commit-nav-scroll.sh` is about where a step *lands*: its fixture gives
each of two commits a diff several viewports tall, so scrolling a long way down
commit 1 and then pressing `n` shows the new commit's diff starting at its own top
(commit header included) rather than at the offset the previous one was left at.
Writes `-scrolled.png` / `-stepped.png` / `-back.png`, the last one arrived at
through the header's own Prev button.

## Benchmarking launch (headless)

```sh
bun run build && bash scripts/bench-startup.sh [runs]
```

Times a real launch of the built app — `exec electron` to the inbox on screen
with its requests in it — over the same headless CDP mechanism as
`screenshot.sh`, and reports the phases it splits into (main process + window,
bundle parse/eval, first paint, the task list arriving) per run and as a median.
Unlike the other `bench-*.sh` here it drives the **real** bundle out of `out/`,
because the bundle's own load is part of what's being measured.

Each run gets a throwaway `HOME` seeded by `bench-startup-seed.mjs` (a real
orchestrator DB, ~40 requests, screenshots pasted into some of them), so it never
touches your own `~/.greenhouse` and every run starts from identical state. Point
`GH_BENCH_HOME` at a **copy** of a real `~/.greenhouse` to measure a full install
instead — that's where the launch cost actually lives, since the opening
`listTasks` reply carries every request in it:

```sh
cp -r ~/.greenhouse /tmp/gh-copy && GH_BENCH_HOME=/tmp/gh-copy bash scripts/bench-startup.sh
```

On a 199-request install, launch to inbox went 2172 ms → ~360 ms when the app
stopped shipping task columns nothing reads (16.1 MB → 211 KB, see
`appTaskRow` in the orchestrator) and stopped parsing the review view's chunk
before its inbox (2.17 MB → 224 KB of entry bundle):

![What a launch waits for, before and after](../design/launch-critical-path.svg)

## Benchmarking scroll jank (headless)

```sh
bash scripts/bench-scroll.sh
```

Same headless CDP approach as `screenshot.sh` (throwaway Xvfb + Electron +
`--remote-debugging-port`, no Playwright), but loads a synthetic
`bench-scroll.html` harness instead of the built app, so it doesn't need
`bun run build` first. Drives the pre-fix and current `sticky-head.ts`
sticky-header shrink patterns over a large fake diff and diffs Chromium's own
`Performance.getMetrics` recalc/layout counters between them — a regression
check if that scroll effect gets touched again (see its fixing commit for the
original numbers).

The other `scripts/bench-*.sh` scripts work the same way, each pinned to the
render-cost fix it was written for — e.g. `bench-review-typing.sh` (composer
text as `ReviewView` state) and `bench-review-reload.sh` (an open review
reloading on every `task:updated` the orchestrator broadcasts while the agent
works). All of them are the same six lines of shell around a
`page.measure(...)` of one phase, so a new one is a harness page plus the
`window.__runPhase(which)` it exports — not another CDP driver.

`bench-composer-typing.sh` is the same idea against the **real**
`RequestDetail`: it types into the actual conversation composer (one keystroke
per frame, on a thread padded out with `?messages=`) and reports ms/keystroke
with a `localStorage` write per keystroke versus the debounced write
`composer-draft.ts` does now — the measurement behind keeping an unsent reply
off the typing path. What it reports is main-thread time (`TaskDuration`), not
the time inside the input event: React renders the update after the event
returns, so timing the event alone misses most of a keystroke. Run it with
`MESSAGES=<n>` to vary the thread length, which is what shows a keystroke's cost
staying flat now that the reply text is `ConversationComposer` state instead of
the whole pane's.

`bench-sheet-resize.sh` is the one that isn't synthetic: it esbuild-bundles a
harness that mounts the **real** sheet stack over a review-sized diff and drags
the real handle, so the drag being measured is the app's own
(`design/sheet-resize-perf.md` has the numbers). It also serves that harness —
`bash scripts/bench-sheet-resize.sh --serve 30000` — so the drag can be felt in
a browser, with a checkbox that switches the width back to the way it used to be
written.

`bench-hover.sh` mounts the **real** `ReviewView` the same way, over a
review-sized diff, and drives the *pointer* rather than a drag: a sweep across
code lines, a dwell inside one identifier, a `prose-sweep` over the diff's `.md`
file (a type no language server is configured for, so a different path through
the hover gate), a scroll fling with and without the
pointer on the code, a click on an identifier, and an `inp` phase that drives real
CDP input so Chromium's own `event` timings (`interactionId`, i.e. what INP is
computed from) can be read back. It reports, per phase, the frame timings plus how
many forced-layout DOM calls the phase made — `document.caretRangeFromPoint` and
`Range#getBoundingClientRect`, wrapped in the harness so production carries no
counter. A phase is `name` or `name:n` (pointer samples per frame; for `click`,
which file to click inside). Unlike the others it has no reimplemented "old"
phase: every phase drives production, so before/after is two runs across the
change. Its stubbed `lspQuery` answers by *extension*, the way
`orchestrator/src/lsp.ts` does: what a stub resolves decides which branches of
the code under test are hot, and answering `ok` for everything once cost this
harness a finding. `design/review-pointer-perf.md` has the numbers, the real
DevTools trace they were checked against, and what came of them.

`bench-project-drop.sh` measures something else again: not what an interaction
costs, but where it puts things. It drives the real app *and the real
orchestrator* (`screenshot-project-drag.sh`'s setup — five scratch projects
against a throwaway `HOME`), drops a nav-rail project a beat after it displaced
a neighbour, and samples every rail item's rendered top once per animation frame
through the round trip. What it reports per item is the size of any *backwards*
step, the largest single-frame jump next to that item's typical one, and the
longest stall — the shape of a handoff, which no recalc counter can see, since a
teleport and a glide cost exactly the same. `bash scripts/bench-project-drop.sh
[drop-after-ms]` picks how deep into the neighbour's slide the drop lands
(default 70); `TRACE=1` prints the frames themselves.

`bench-open-request.sh` measures the **open** itself, both ways a request
opens: it launches the real bundle against its own seeded `HOME`
(`bench-open-request-seed.mjs` — a pair of requests at each of three
conversation weights) and reports, per request, when its header lands and when
its conversation replaces the loading line. Each measured request is opened
*from* the other half of its pair, because switching panes costs the request
being left as well: `App` renders the pane off `useDeferredValue`, so the
outgoing `RequestDetail` re-renders once or twice before the new one takes over.
It also opens each request as a popout, timed from the moment the popout is
asked for, which is a different cost again — mostly the bundle's own load.
`GH_BENCH_HOME` points it at a copy of a real `~/.greenhouse` instead, with
`TASKS` and `AWAY` naming request ids from it.
`design/request-open-cost.md` has the numbers and what still holds the popout up.

## Checking colour contrast (headless)

```sh
bash scripts/check-word-diff-contrast.sh
```

The one colour relationship in the app that no eyeball scales to: the intra-line
word-diff wash (`.diff-word-add/-del`) sits between the row's add/del wash and
the syntax-highlighted text, in **13 themes × 2 modes**, and has to stand apart
from the row while leaving every hljs token legible on top of it. This measures
both, over all 26 combinations, in a real Chromium — the same Xvfb + Electron +
CDP harness as `screenshot.sh`, loading `scripts/word-diff-contrast.html`, which
probes the real stylesheet with `getComputedStyle` (nothing is reimplemented
here: `color-mix()`/`oklch(from …)` are resolved by the browser that paints
them). It fails, printing every offender, if a wash drops the plain code
foreground below WCAG AA 4.5:1, drops a syntax token below 3:1, or stops being
a visible step off the row it sits on — with each of those bounded by what the
theme's own palette can reach, since a token the theme already renders at 2.5:1
on bare code isn't something a backdrop can rescue. Run it after touching any
`--diff-*` token.

`bash scripts/screenshot-word-diff.sh` is its visual half: the same hunk under
every theme and mode (harness-review.tsx's `word-diff` fixture), tiled into one
contact sheet.

## Checking a framed preview's origin (headless)

```sh
bash scripts/check-preview-origin.sh    # needs podman; ~30s
```

Every live demo and Live Revision is framed at `http://127.0.0.1:<host port>`,
and those ports come from one recycled pool (`reserveHostPorts` in
`orchestrator/src/orchestrator.ts`) — so one origin is shared by revisions of
different projects, one after another, while Chromium keys its HTTP cache, its
storage and its service workers on exactly that string. A frame that just loads
the URL therefore shows whichever app held the port before, out of the cache,
with no request reaching the container that was launched. `preview-modal.tsx`
clears the origin first (`forget-preview-origin` in `src/main/index.ts`), and
this is what holds that in place: two real containers take turns on one real
port in a real Electron, and it fails unless the second frame shows the second
container. `scripts/check-preview-origin.ts` is its Electron half.

## Checking that a link opens in the human's browser (headless)

```sh
bash scripts/check-external-link.sh     # ~10s, no podman needed
```

A web URL in a conversation, a request or an agent's reply belongs in the
browser the human has configured at OS level, not in a window of ours — a
BrowserWindow has no address bar, no back button and none of their sessions or
extensions. `enableExternalLinks` in `src/main/external-links.ts` is what makes
that happen, on every window the app opens: it denies the new window Chromium
asks for on a `target="_blank"` link (which is every http(s) link
`markdown.tsx` renders), it prevents the in-place navigation a plain link would
otherwise perform on the app's own page, and it hands the URL to
`shell.openExternal` either way.

This drives both of those in a real Electron, with a stub `xdg-open` first on
PATH standing in for the browser — so what proves the URL left the app is the
file the OS opener wrote, not a mock of ours saying it did. It fails if either
click misses the opener, if a second window appears, or if the window navigates
off the app. `scripts/check-external-link.ts` is its Electron half.

## Claude login (subscription auth)

Open **⚙ Config → Accounts**, enter a name, then choose **Sign in** under
**Add a Claude account**. This runs `claude auth login --claudeai` on the host in
a scratch configuration directory. The resulting login is saved in
`~/.greenhouse/accounts.json` (mode 600) and used for both requests and usage
limits. Multiple subscriptions can be named, renamed, removed and selected as
the default for new requests.

The host refreshes expiring credentials and sends updated access tokens to
running Claude sessions. Refresh tokens remain on the host. A refresh token can
still stop working on its own, revoked from the account's session settings or
expired from disuse, and usage polling reports that as
`login expired — sign in again`.
Each row in the list carries a **Sign in again** of its own for exactly that: it
runs the same browser login and writes the result onto the existing record, so
the account id every request stores, the label, the default flag and the
per-account model and effort choices all survive. Removing the account and
adding a new one does not, which is why the two are different buttons. The same
button on a legacy setup-token row replaces it with a full login under its own
id.

Setup-token creation and manual token pasting are no longer supported; old token
records are listed for removal, or for being signed in again as above. Existing
requests have no automatic migration: if one fails, use **Retry**, rebuilding
its image and container as needed.

## Status / gaps

- Inbox: create task, live status, clarifications — done.
- Claude login: one browser login for requests and usage, with automatic refresh.
- **Review view** (GitHub-PR-style diff, inline comment threads, Submit review →
  agent, agent reply/dispute/resolve, mergeability gate, Adopt) — done. Backend
  (diff/mergeability/adopt/line-migration) verified with real git (13/13); the
  full UI round-trip with a live agent is compile-verified but throttled by the
  subscription session limit for manual testing.
- Packaging: dev resolves the server via `process.cwd()/../orchestrator`; a
  packaged build needs the server bundled + a pinned Node runtime.
