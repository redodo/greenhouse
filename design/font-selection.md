# Font selection

How the two font settings (Configuration → "Fonts and theme") let a human point
the app at a font they installed, and what was found out about native font
pickers on the way. The implementation is `app/src/renderer/src/fonts.ts` and
`FontField.tsx`.

## What it looks like now

Both settings hold a
**CSS font-family list** in `AppSettings.mainFont`/`monoFont`, and the control
over each is a free-text field with a dropdown of the fonts installed on the
machine beside it. They are **Main font** (`--font-sans`, every piece of
interface text) and **Monospace font** (`--font-mono`, code, diffs, paths, agent
output).

- **Typing is the ground truth.** Anything CSS accepts goes in, fallback chain
  and all: `'Berkeley Mono', 'Symbols Nerd Font', monospace`. A face the machine
  turns out not to have falls through to the next name, then to the generic
  keyword. Edits save on blur or Enter, so the whole interface doesn't reflow
  through every half-typed family name.
- **The dropdown is the fast path.** It lists the machine's own families, each
  row set in the face it names, and picking one stores
  `'<Family>', monospace|sans-serif`.
- **The monospace list shows fixed-pitch faces**, which is what keeps a machine
  carrying several hundred families down to the dozen worth setting code in. A
  "Show every font" button under the list opens it back up, for the face whose
  metrics the measurement below reads wrong.
- The one font that isn't the machine's is the **bundled default** at the top of
  each list (IBM Plex Sans / Mono, shipped as `@fontsource` assets and loaded in
  `main.tsx`). Picking it stores the empty string, and `resolveMainFont` /
  `resolveMonoFont` turn that back into the default stack.

An empty setting is still the default, so nothing about stored values changed
when the curated dropdown this replaced (`mainFonts.ts` / `monoFonts.ts`, a
hand-picked list of ten or so likely-installed faces) went away: a setting saved
from the old list is a font-family stack, which is exactly what the field holds.

## Where the font list comes from

`window.queryLocalFonts()`, Chromium's **Local Font Access API**. It answers with
one `FontData` per face, `{family, fullName, postscriptName, style}`, so a
family appears once per weight and slant. `listLocalFamilies()` dedupes those
down to families.

Two things make it usable here rather than merely available:

- It is a **desktop-Chromium API on all three platforms** (Windows, macOS,
  Linux). Verified on Linux in this repo's own Electron 33 build: 42 families
  enumerated from a `file://` page.
- Electron **grants `local-fonts` without prompting**: the permission bypasses
  `setPermissionRequestHandler` entirely
  ([electron#39140](https://github.com/electron/electron/issues/39140)), so there
  is no permission flow to design and no prompt for the human to answer. In a
  browser this same call is gated behind a prompt and a secure context.

`localFontsSupported()` guards the whole thing: with no `queryLocalFonts`, the
dropdown button isn't rendered and the setting is a plain text field, which is
exactly VS Code's behaviour, below.

### Telling monospace fonts apart

`FontData` carries no fixed-pitch flag, so `isMonospaceFamily()` measures one:
set the family on a canvas 2D context and compare a run of the narrowest glyph
(`l`) against a run of the widest (`W`). Equal widths means fixed pitch. Results
are cached per family, and a face that can't be measured counts as monospace
rather than being hidden: the filter exists to shorten a list, so it should fail
towards showing too much.

## How VS Code does it

`editor.fontFamily` is a **plain string setting** holding a CSS font-family list,
defaulted per platform (`Menlo, Monaco, 'Courier New', monospace` on macOS,
`'Droid Sans Mono', monospace` on Linux, `Consolas, 'Courier New', monospace` on
Windows; `EDITOR_FONT_DEFAULTS` in `editor/common/config/fontInfo.ts`). The
Settings UI renders it as a text box. There is no
list of installed fonts and no preview; the same shape repeats for
`terminal.integrated.fontFamily`, `markdown.preview.fontFamily`,
`debug.console.fontFamily` and friends.

So VS Code's answer to "point the app at the font you installed" is the text
field, and that is the part copied here verbatim: a setting that is a font-family
list, and a fallback chain the human can write themselves. The dropdown is added
on top of it.

## Could this be a *system* font picker?

Each desktop platform does ship one, and none of them is reachable from Electron:

| Platform | Native font panel | Reachable from Electron |
| --- | --- | --- |
| macOS | `NSFontPanel` (AppKit, the Cmd-T panel in TextEdit) | no |
| Linux | `GtkFontChooserDialog` (GTK), `QFontDialog` (Qt) | no |
| Windows | `ChooseFont` (comdlg32) | no |

Electron's `dialog` module covers file open/save, message boxes and error boxes;
a font dialog has been requested since
[electron#10419](https://github.com/electron/electron/issues/10419) and isn't
there. The one community answer,
[`electron-font-manager`](https://github.com/codebytere/electron-font-manager),
is a native module whose own README calls itself a work in progress, and its
coverage is uneven in the shape that matters: full on macOS, font families only
on Windows, panel-only on Linux. That is a native dependency to build per
platform, per Electron ABI, for a picker that would look different on each of the
three and be missing features on two.

`queryLocalFonts()` reads the same font list those panels read, works the same
way on all three platforms, needs no native module, and leaves the presentation
to us, which is how each row can be rendered in its own face next to a specimen
of the glyphs a coding font is actually chosen for (`{ } 0O1lI => !=`). The
tradeoff taken is that it enumerates families rather than offering the
weight/size/style controls a native panel does. The settings here are a family
and nothing else, so there is nothing for those controls to set.
