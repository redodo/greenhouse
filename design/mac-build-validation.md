# Validating a macOS build from a Linux machine

Releases are built on Linux (`app/scripts/release.sh` cross-builds and ad-hoc
signs the mac bundles), so nothing in the normal loop ever launches the macOS
artifact. That is how a packaged build once shipped with `resources/icon.png`
missing from `app.asar`: `app.dock.setIcon` threw during `whenReady`, the
rejection went unhandled, and the app ran with no window at all. This note
records what was measured about closing that gap without a Mac.

## Darling runs macOS command-line binaries, not this app

[Darling](https://www.darlinghq.org/) is a Darwin translation layer for Linux,
the macOS counterpart to Wine. It was tried directly, at version v0.1.20260608
(upstream's prebuilt debs) in an Ubuntu 24.04 container, against the real mac
x64 bundle from `release.sh`.

Darling itself comes up: `sw_vers` reports macOS 11.7.4 and `uname` reports
Darwin 20.6.0. A real macOS Node 22 binary from nodejs.org runs under it and
correctly reports `darwin x64`, and even `node:sqlite` works, so the
command-line half of Darling is in good shape.

The app is a different story, and it is worth being precise about where it
stops, because the first wall is not the real one.

**Wall one, the dynamic linker.** Electron Framework loads 57 system
frameworks. Darling has 50 of them; Accessibility, CoreHaptics, CoreML,
MediaPlayer, QuickLookThumbnailing, QuickLookUI and ScreenCaptureKit are absent
entirely, and 27 more are present but miss individual symbols the bundle binds
to, 229 of them in total (Vision misses 17 of the 20 asked of it, CoreVideo 31
of 65, CoreGraphics 36 of 156, AppKit only 7 of 343). All of that is
mechanically satisfiable without a Mac: `ld64.lld` builds Mach-O dylibs on
Linux, so each absent framework becomes an empty stub, and each partial one
becomes a shim that re-exports Darling's original and adds the missing symbols
as zeroed definitions. Two mechanics make it work. The original has to be
renamed to be re-exported, and since Darling's filesystem layer is
case-insensitive the rename has to differ by more than case, which also has to
keep the `LC_ID_DYLIB` string the same length so it can be patched in place.
The eight symbols missing from `libSystem` cannot go in a `libSystem` shim at
all, since dyld rejects an image with initializers that does not link
`libSystem`; they go into `libcompiler_rt`, which `libSystem` re-exports and
which has no initializers of its own.

**Wall two, Chromium.** With those 34 shims in place dyld is fully satisfied
and the process runs every system initializer, Darling's Vulkan-backed Metal
included. It then dies inside Electron Framework's own initializer, silently,
exit code 1, before a single line of our JavaScript. `ELECTRON_RUN_AS_NODE=1`
dies in the same place, because it is the same binary and the same static
initializers.

That second wall is the real one, and it is not ours to move. Upstream's
documentation says GUI applications do not work "with very few exceptions", and
Chromium's mac port wants a working AppKit, CoreAnimation, IOSurface and a
WindowServer to talk to. Worth noting even if it did start: every symbol added
above is a zero, so any code path reaching one gets a null class or a null
function pointer. A build validated that way would be validating the shims.

The command-line path has a softer version of the same limit. The macOS Node
binary runs scripts, but starting the packaged orchestrator under it fails on a
missing `std::filesystem::path::__parent_path` in Darling's older `libc++`, and
the test runner's per-file child processes exit without output. So Darling is
useful today for small Darwin-side scripts, not for running our server.

## What can be checked without a Mac

* **The bundle's contents.** Whether a file the main process resolves at
  startup is actually inside `app.asar` is a static question, answerable with
  `@electron/asar list` against the artifact `release.sh` just produced. This is
  what would have caught the missing icon, and it costs seconds.
* **Startup completing at all.** The Linux AppImage is the same main process
  bytes minus the platform branches, and the headless harness in
  `app/scripts/lib/harness.sh` already launches the app under Xvfb and talks to
  it over the DevTools protocol, so "a window appeared" is checkable in CI.
* **The signature.** `rcodesign` verifies from Linux what it signs from Linux.

## What still needs a real Mac

Anything that is macOS behaviour rather than file layout: the dock and menu bar
APIs, Gatekeeper's verdict on an ad-hoc signed bundle, the first-open flow, and
window management. The cheap insurance for that half is not emulation but
keeping platform-specific startup calls off the critical path, which is why
`app.dock.setIcon` is wrapped and why `whenReady` now has a `.catch` that
reports the failure instead of silently abandoning `createWindow()`.
