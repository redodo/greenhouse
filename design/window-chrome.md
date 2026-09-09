# Drawing our own window chrome

Can Greenhouse hide the operating system's title bar and paint that strip
itself, the way Discord does, and what does that mean for macOS? It works, the
Windows and Linux half is small, and the macOS half is the expensive one for a
reason that has nothing to do with how hard the code is.

This note is both the answer and the record of what was then built: every window
is now created with the OS title bar hidden and paints its own strip
(`TitleBar.tsx`, rendered once per window in `main.tsx`). The last section says
what was decided and what is still unverified.

## What Electron gives us

There are two mechanisms, and they are not alternatives so much as two halves of
one feature.

`titleBarStyle: 'hidden'` removes the title bar and lets the web contents fill
the whole window. On macOS the traffic lights keep being drawn by the system in
the upper left. On Windows and Linux nothing is drawn, so the second half is
needed: `titleBarOverlay`, which asks Electron to paint the minimize, maximize
and close buttons over our content in colors we choose, and which turns on the
`navigator.windowControlsOverlay` JavaScript API and the
`env(titlebar-area-x | -y | -width | -height)` CSS environment variables that say
where those buttons are. `titleBarOverlay` is documented as Windows and Linux
only; macOS has no equivalent, because there the buttons are the system's.

![Where the window controls land, per platform](./window-chrome-keepout.svg)

## Measured

Electron 42.11.1 on Linux/X11, which is the version this app pins (see "The
border around the window" below), driven under the repo's own capture harness
(`app/scripts/lib/harness.sh` plus openbox, since a window manager has to be
running for the frame to be a real question). Window content area 1100x780 on a
1500x950 screen, overlay height requested as 34.

| State | `windowControlsOverlay.visible` | title bar area (CSS px) | Button cluster |
| --- | --- | --- | --- |
| Default zoom | `true` | 1004 x 34 at (0, 0) | 96 px wide |
| Page zoom 1.5 | `true` | 670 x 23 at (0, 0) | 63 px wide |
| Fullscreen | `true` | 1500 x 34 at (0, 0) | none painted |

Three things follow from that table, and two of them are the reason the Windows
and Linux side is cheap.

The buttons do not scale with page zoom, but the environment variables are
reported in the zoomed CSS pixel space (34 physical pixels read back as 23 CSS
pixels at zoom 1.5, and the 96 pixel cluster as 63). A layout that reserves
space with `height: env(titlebar-area-height)` therefore stays aligned with the
buttons at every zoom level on its own, which matters here because this app zooms
with Ctrl+= and remembers it.

Fullscreen is the one the environment variables do not answer, and the answer
differs by version. Electron 42 goes on reporting a title bar area across the
whole screen while Chromium stops painting the buttons there (checked by sending
a real F11 to the built app), so a strip sized from `env(titlebar-area-height)`
alone would stay reserved for buttons that are not drawn. Electron 43 reports
zero and `visible: false` instead. Neither is worth branching on: the main
process hears `enter-full-screen` either way, and the `data-fullscreen`
attribute it drives through the renderer is what takes the strip to zero on every
platform, macOS included.

`win.setTitleBarOverlay({ color, symbolColor })` takes effect at runtime on Linux
as well as Windows, so the buttons can follow the human's theme instead of being
fixed at window creation. What it repaints is only the cluster's own rectangle,
not the strip: setting it to a color our CSS does not also paint leaves a
visible block in the corner. The theme is defined in the renderer
(`app/src/renderer/src/styles.css` defines `--nav-rail` per palette, 28 of them
plus a light mode), and the main process only tracks `settings.devMode` off
`config:updated` today, so the honest wiring is for the renderer to read its own
computed `--nav-rail` and hand it to main over IPC on every theme change rather
than for main to keep a second copy of the palette table.

Not measured: whether edge-drag resizing survives on the desktops people actually
run. Under Xvfb with openbox the window came up with no decorations, as asked,
but openbox is not GNOME, KDE or Windows, and a frameless window's resize borders
are exactly the thing that differs between them.

## What it costs us

The window controls stop being the operating system's problem and become a
keep-out region in our layout, plus a drag region we have to provide.

There are six window routes (`app/src/renderer/src/main.tsx`): the main app, a
request popout, the compose form, the config popout, a GitHub PR popout and the
Live Revision window. Each is created through `createWindow` or `spawnWindow` in
`app/src/main/index.ts`, so the constructor options are two edits, but each route
needs somewhere for the strip to go, and each used to rely on the system to show
the window's title: `spawnWindow` is passed one per window ("Request", `#42`, the
project's name), and with the title bar hidden only the taskbar entry still shows
it. That is why the strip renders `document.title`, which every route sets
already.

The keep-out lands in a different corner per platform, which is the part worth
looking at the diagram for. On Windows and Linux it is 96 pixels at the top
right, which in the main window is over the request pane's own header, where
`.header-actions` and the sticky shrinking title already sit
([request-header-options.md](./request-header-options.md)). On macOS it is about
78 pixels at the top left, which is wider than the 56 pixel nav rail. A strip
that displaces the whole layout, which is what was built, keeps both regions
clear without either the rail or the request header having to know about them.

Two things are already paid for. The application menu is removed app-wide by
`Menu.setApplicationMenu(null)`, so hiding the title bar on Windows and Linux
costs no menu bar (there is none), and `enableDevToolsGuard` already re-implements
the F12 and Ctrl+Shift+I accelerators that menu used to own. And a drag region is
one CSS declaration, `app-region: drag`, with `app-region: no-drag` on anything
interactive inside it.

## macOS specifically

The good news first: the traffic lights stay native. `titleBarStyle: 'hidden'`
keeps them, `trafficLightPosition` moves them, and `setWindowButtonVisibility`
hides them, so we never draw a close button ourselves and never get one that
behaves subtly unlike every other Mac window.

The cost is in what macOS does not give us:

* There is no `titleBarOverlay` and therefore no `env(titlebar-area-*)`. The
  space the traffic lights need is a constant we would write down (roughly 78 by
  28 points for `hidden`, more for `hiddenInset`) and maintain against a value
  Apple can change.
* The lights disappear in fullscreen, and no environment variable says so, so
  collapsing the reserved space needs the `enter-full-screen` and
  `leave-full-screen` events forwarded from main into the renderer. That is the
  same mechanism Windows and Linux end up using, per the table above.
* Nobody here can look at it. Releases are cross-built and ad-hoc signed on
  Linux, and [mac-build-validation.md](./mac-build-validation.md) records how far
  a Mac-less validation can get: far enough to catch a missing resource in the
  bundle, nowhere near far enough to tell whether a hard-coded 78 pixel inset
  lands correctly. A mac-only layout constant would ship unverified until a human
  with a Mac opens the window.

That asymmetry is the actual answer to "what would be the implications for mac":
not that it is impossible or even difficult, but that the platform where our
layout has to reserve space by guesswork is also the platform we cannot test,
while the two platforms Electron measures for us are the two we can.

## What was built

The cheap version of the two: one strip across the top of every window, painted
`--nav-rail`, holding the window's title and nothing else, with each route sized
to what is left of the window under it. No UI of ours sat beside the window
controls, so neither keep-out region needed per-route reasoning, and the diagram
above was a description of what to avoid rather than of a layout to maintain.
The main window's strip has since stopped being only a title: the back and
forward buttons below took its left corner, and the search box below those took
its middle.

The pieces, so the diff reads in one pass:

* `titleBarOptions()` in `app/src/main/index.ts` is what both window
  constructors take their title bar options from, and `TITLE_BAR_HEIGHT` there
  is the same 34 the renderer falls back to.
* `--titlebar-h` and `--app-h` in `styles.css` are the two numbers everything
  else is written against: the strip's height, from `env(titlebar-area-height)`
  with the macOS constant as its fallback, and what is left of the viewport
  under it. Every route root is `--app-h` tall instead of `100vh`, and so is
  anything anchored to the top of the window, which is the side-sheet stack.
* `TitleBar.tsx` renders the strip, follows `document.title` (which every route
  already sets), and reports the theme's resolved colors to the main process for
  the overlay. The colors have to be resolved by the renderer, since a
  hue-rotated theme's `--nav-rail` is an `hsl()` with `var()` references in it
  that Electron cannot parse; reading it back off a probe element's
  `background-color` is what turns it into an `rgb()`.
* The window's title is centred on the window's own midline (not on the space
  left over beside the window controls) and set in semibold. Centring it means
  the title is positioned independently of the controls, so keeping the two apart
  is a width limit instead: the title reserves the larger of the two gaps
  `env(titlebar-area-x)` and `env(titlebar-area-width)` describe on *both* sides,
  and a title longer than what is left is truncated with an ellipsis. On Linux at
  a 1100 pixel content width, with the 96 pixel cluster on the right, that is a
  limit of 908 pixels ending exactly where the buttons begin.

Measured after the change, on Linux: the strip is 34 pixels, each route's root
is exactly the remaining 746 of a 780 pixel content area with no page scroll,
the compose window (which sizes itself by content) gets its full 620 pixels
because `spawnWindow` adds the strip's height to what a content-sized caller
asks for, and setting the fullscreen attribute takes the strip to zero and the
route back to the full 780.

Still unverified, and worth knowing before this ships:

* **macOS, all of it.** The 78 pixel inset for the traffic lights, whether 34
  pixels is a comfortable strip height there, and whether the strip collapses
  when the window goes fullscreen (the main process sends the event; nobody here
  can watch it arrive). Everything mac-specific in this change is
  `env(titlebar-area-*)` fallbacks and one `titleBarStyle` branch, so it fails
  visibly rather than subtly, but it fails on a machine none of us has.
* **Dragging and resizing on a real desktop.** `app-region: drag` is applied to
  the strip and Chromium reports support for it, but whether the window still
  resizes from its edges, and whether double-clicking the strip maximizes it, is
  a property of the desktop the app runs on. Xvfb with openbox is not evidence
  about GNOME, KDE or Windows.

## Back and forward in the strip

The strip now holds two buttons as well as the title: back and forward over the
window's own navigation history (`nav-history.ts`), in its top-left corner, the
way Discord puts the same pair over its column of servers.

They are in a band exactly `--rail-w` wide, and the two of them fill it inside
the rail's own 6 pixel gutters, so the pair straddles the column of project
discs below. Measured on Linux at the default zoom: the band is 0 to 56, the
buttons 6 to 26 and 30 to 50, and the project avatar under them 13 to 43.

The title goes on being centred on the window's midline, which the band does not
displace: it is positioned rather than laid out beside it. What the band does
change is the gap the title has to keep clear on its left, so with the buttons
present `--titlebar-left` is the window controls' own gap plus the band, and the
rule that reserves the larger of the two gaps on both sides then answers for
both. On Linux the right-hand cluster's 96 pixels is the larger of the two
either way, so the title's 908 pixel limit is unchanged; on macOS the reserve
goes from 78 to 134, which is exactly where the band ends.

This is the first thing of ours to sit in a keep-out region, and it makes the
per-platform asymmetry above concrete rather than theoretical. On Windows and
Linux `env(titlebar-area-x)` is 0, the controls are at the right, and the
alignment with the rail is exact. On macOS the traffic lights are in that corner
and need about 78 pixels, which is wider than the 56 pixel rail, so the band
starts after them and the buttons cannot line up with the projects at all: they
are simply the leftmost thing after the traffic lights. Both cases come out of
the same declaration, `margin-left: env(titlebar-area-x, 78px)` on the band, and
nobody here can look at the macOS one (see "macOS specifically" above).

Two smaller consequences. The strip is one drag region, so the band needs
`app-region: no-drag` or its buttons would not be clickable at all. And which
windows get the pair is decided in `main.tsx` rather than in `TitleBar.tsx`,
where the route is already known: the history belongs to `App`, which is loaded
as its own lazy chunk, so leaving the strip to notice a history appearing would
have the buttons arrive a beat after the window painted (and, on macOS, the
title re-truncate when they did).

## The search box in the strip

The middle of the strip is the other place something of ours has since gone: in
the main window it holds a search box over the install's requests
(`TitleBarSearch.tsx`) rather than the window's title, which is where Slack and
VS Code both put theirs. Nothing is lost by displacing the title there, because
the main window's title is the application's name and the operating system shows
it in the taskbar anyway; every other window is unchanged and still shows its
own title, which for a request popout or a project window is the thing being
looked at.

The box is centred on the window's midline by the same rule the title is, and
keeps clear of the window controls the same way, so the arithmetic above holds
unchanged: it reserves the larger of the two gaps on both sides and is capped at
440 pixels besides, since a field wider than that reads as a toolbar rather than
as a strip. Measured on Linux at a 1100 pixel content width: the strip is 34
pixels, the box 440 by 24 at x=330, and the back/forward band is where it was, 0
to 56.

A window that has the box is a window that also has the Shortkeys button in the
opposite corner (below), so the right-hand gap it reserves is the window
controls plus that band, exactly as the title reserves it. Which side wins only
becomes visible below about 700 pixels, where the cap stops binding: at the 600
pixel minimum the box ends at 464 and the button's band begins at 472, where
reserving only the controls would have run the box 24 pixels underneath it.

Two things about it are not layout. The list under the box is rendered into
`document.body` rather than inside the strip, because the strip clips its own
overflow (`.titlebar { overflow: hidden }`) and a list drawn inside it would be
cut off at its bottom edge; it is placed at the box's own x and width, and
z-indexed just under the strip, so the window controls and the drag region stay
reachable while it is open. And which windows get a box is decided by whether
`App` has published anything to search (`title-search.ts`), which is the opposite
of how the back and forward pair is decided (`main.tsx`, from the route). The
reason is that the box has nothing to draw until App has loaded anyway, its
contents being App's own request list, and two windows that are Apps deliberately
publish nothing: a project window, which is pinned to one project and so has
nowhere to open a result from another, and a window showing the welcome screen,
where there is not yet a project to search.
## A route's own button in the strip

The Live Revision window (`design/live-revision-spike.md` §5.3) frames a whole
running application and nothing else. What it used to say about that application
sat in a bar of its own above the frame: the revision's label, the loopback URL
it is served on, and an "Open in browser" button. The strip a few pixels above
that bar was already showing a title built from the same label, so the bar is
gone, the frame fills the window under the strip, and the button is an icon
button in the strip's left corner.

Which button that is comes from the route rather than from the window. What it
opens does not exist until the revision's container answers on its port, which is
minutes after the window painted, so this cannot be a prop the way `nav` is.
`titlebar-action.ts` is the same shape of module-level store `nav-history.ts`
uses for the pair above, and for the same reason: the strip is a sibling of the
route in `main.tsx` rather than its parent. The strip draws the action a route
has published, or nothing.

It is drawn in the same corner, in a band with the same 6 pixel gutters and the
same left margin, so everything the per-platform asymmetry above says about the
nav band holds for it unchanged, and the title reserves the band's width
(`--titlebar-band-w`, 32 pixels for one 20 pixel button) on both sides exactly as
it reserves the rail's width for back and forward. No window has both bands:
back and forward belong to the main window, and an action is offered by a
popout's route.

Only the icon is drawn, so the hover tip is what names the action, and it says
the URL as well: that is the one thing the removed bar showed which the strip
does not, and a human reading it is about to open it anyway.

## Shortkeys in the opposite corner

The keyboard map's button (`Shortkeys.tsx`) is the strip's right-hand end, in a
band of the same 32 pixels as the action band and pushed there by an auto margin,
so it is the last flex item and the corners stay one each: the window's own
navigation on the left, the keyboard map on the right. It used to sit in the
status bar across the foot of the rail and the sidebar.

Where the platform draws its window controls decides how far in from the edge it
lands, which is the mirror image of what the nav band meets on the left. The band
keeps the controls' own gap clear as a right margin, so on Windows and Linux the
button sits immediately inside the cluster and on macOS, which draws nothing
there, it goes to the window's edge. Measured on Linux at the default zoom in an
1100 pixel window: the cluster holds 1004 to 1100, the band 972 to 1004 and the
button 978 to 998.

This is also the one arrangement that reserves a band on *both* sides of the
middle, since a window with back and forward is exactly a window with this
button. On that Linux window the limit for whatever stands in the middle, which
in the main window is the search box above and elsewhere the title, goes from
908 to 844 pixels: each side now reserves the 96 pixel cluster plus our 32, and
the rule that takes the larger of the two gaps answers with that for the left as
well, where the rail's 56 pixels is the smaller.

Both ways in are unchanged by the move. Clicking the button pins the card until
Escape, ✕ or the scrim; holding `Ctrl+/` peeks at it anywhere in the window. The
peek's own handler is a window listener inside the component, so it follows the
button into the strip, which is why the strip loads it as a lazy chunk of its
own: every window has a strip, only a main window shows this button, and a
popout should not parse the keyboard map to draw a title.

## The border around the window

Hiding the title bar also changes who draws the window's frame, which is visible
as a band along the left, right and bottom edges that was not there before.

That band is Chromium's, not ours and not the window manager's: a window with no
server-side decorations gets a four pixel resize frame drawn by Chromium in the
desktop's GTK colors. Measured under Xvfb: the window is 1108x784 around a
1100x780 content area, the band is `#bcb9b6` over `#dddad6` under Adwaita light
and `#282828` under `GTK_THEME=Adwaita:dark`, and it is absent entirely when the
window is maximized, which is what a resize frame would do.

It is new in the Electron version this app is on, and it is a known upstream
regression: [electron/electron#52024](https://github.com/electron/electron/issues/52024),
"Linux: frameless windows have a border on non-compositing X11 WMs, e.g. i3",
open since June 2026 and reported against 43.0.0-beta.4 with 42.4.1 as the last
working version. A twelve line app asking for an 800x600 window, run under the
same Xvfb and window manager, comes out as an 800x600 X window on Electron 42
(Chromium 148) and an 808x604 one on Electron 43 (Chromium 150), for
`frame: false` and `titleBarStyle: 'hidden'` alike.

That is also the answer to "how do Discord and VS Code not have this". Both ship
Electron 42 (42.9.0 and 42.10.0), one major behind the regression, and neither is
doing anything we are missing:

* Discord's options, read out of its `core.asar`, are `frame: false`,
  `transparent: false`, with `titleBarStyle` and `trafficLightPosition` set only
  on darwin. It draws its own window buttons on Windows and Linux.
* VS Code's, read out of its `out/main.js`, are the same technique as ours: when
  its title bar is not the native one it sets `titleBarStyle: 'hidden'`, adds
  `frame: false` off macOS, and asks for the window controls overlay with
  `{ height: 29, color, symbolColor }`, where the color is its own title bar
  background and the symbol color is white or black depending on whether that
  background is dark.

Nothing recolors it except the GTK theme itself. `backgroundColor`,
`roundedCorners: false`, `frame: false`, `nativeTheme.themeSource = 'dark'` and
`--gtk-version=3|4` all leave it exactly as it is, each measured. Against a dark
GTK theme with the app in dark mode it is close to invisible; the combination
that stands out is a light desktop theme behind a dark app or the reverse.

**What this branch does about it: `app/package.json` pins `electron` to an exact
42.11.1.** That is the version below the regression, and it costs nothing this
app notices. Measured after the pin: the typecheck passes against 42's typings,
the test suite and the build pass, and the app comes up as an X window of exactly
its content size with the strip and the native window buttons working. Chromium
148 supports every CSS feature this renderer uses, `corner-shape` for the
squircle project icons included; 42.11.1 bundles Node 24.19.0 with `node:sqlite`,
which is what the packaged build's `ELECTRON_RUN_AS_NODE` orchestrator needs; and
it depends on the same `@electron-internal/extract-zip` as 43, so the Node 26
truncated-download bug the README records does not come back either.

What the pin does cost is time. `app/README.md` asks that this stay inside
Electron's support window of three majors, so 42 stops qualifying once 45 ships,
and nothing but electron/electron#52024 closing is a reason to lift it. It is a
workaround with an expiry date, recorded in that README bullet rather than only
here.

The alternative, if the pin ever has to go before the fix lands, is
`transparent: true` in our own window options, after which the X window measures
exactly the content area. The cost is that Electron then reports the window
controls overlay as not visible, so the minimize, maximize and close buttons
stop being drawn and the app would have to draw its own, which is what Discord
does on Windows and Linux. That is a trade about who owns the buttons rather
than a setting, so it is not made here.

There is no top edge to the band because the strip is drawn to the window's top
edge, which is the asymmetry a first look at it notices.

The app draws one edge of its own, for a different reason. Every window paints
its content on the same surfaces, so a popout over the main window has no
visible edge against it once the Chromium band is gone: the two `--bg` areas
meet. `styles.css` gives the content pane (`.detail`, and the Configuration and
Live Revision windows) a 1px right and bottom border in the strip's colour
(`--nav-rail`), and a window that is nothing but content (`.popout-window`,
Configuration, Live Revision) a left one as well. The main window's left edge is
the rail, already that colour, and a project window's is the sidebar, a surface
of its own, so neither gets a left border.

## Looking at it

The window's own chrome cannot be screenshotted the usual way. Capture it with
`cd app && bun run build`, then a capture script that sources
`scripts/lib/harness.sh`, runs `harness_start .` with a seeded `HOME`, starts
`openbox` on the harness display and grabs the root window with
`ffmpeg -f x11grab`. `app/scripts/screenshot.sh` alone cannot show it: that
captures the web contents over the DevTools protocol, and the window controls
are not part of them.

