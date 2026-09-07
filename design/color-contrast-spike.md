# Colour contrast across the 14 themes

Started as a spike: measure every theme, present the options, let the human
pick. They picked **option C** (§5), so this doc is now both halves: what the
audit found, and what landed because of it.

Three things are in the repo. `app/scripts/check-contrast.sh` +
`app/scripts/contrast-audit.html` are the measurement, and they are the
acceptance test for the rest: the script exits non-zero while any graded pair is
under its floor. `app/src/renderer/src/styles.css` and `lifecycle.ts` carry the
retuned palettes. Section 2 is the state it found, section 5 is the state it is
in now.

## 1. How it was measured

`scripts/check-contrast.sh` opens `scripts/contrast-audit.html` in a real
Chromium, the same Xvfb + Electron + CDP harness as `scripts/screenshot.sh`. The
probe page links the production `styles.css` and, for each of the 14 themes x 2
modes, reads back the resolved bytes of every surface and foreground token with
`getComputedStyle`. Nothing is re-implemented: the `hsl()` ramps, the
`oklch(from ...)` derivations and the `color-mix()`es all resolve the way they
paint. It then composites each foreground over its backdrop and reports WCAG 2.2
contrast for the 59 foreground/background pairs the app actually puts together.

This is the same shape as the existing `scripts/check-word-diff-contrast.sh`,
widened from the word-diff wash to the chrome. Thresholds:

| Floor | Applies to | Why |
| --- | --- | --- |
| 4.5:1 | all text in the chrome | SC 1.4.3. Every text token here is 9-13px, so the 3:1 large-text allowance never applies. |
| 3:1 | lifecycle dots, an input's or button's only boundary | SC 1.4.11, non-text that carries meaning. |
| none | surface separation (panel vs page, hover fill vs panel) | No WCAG floor; measured because it still has to be *visible*. |

```sh
cd app
bash scripts/check-contrast.sh              # failures only, exits 1 if any
bash scripts/check-contrast.sh --verbose    # every measured pair
bash scripts/check-contrast.sh --json       # the whole measurement
bash scripts/check-contrast.sh --tokens     # each theme x mode's resolved palette
```

## 2. Headline

**409 of 1652 graded pairs are below their floor**: 269 text pairs under 4.5:1
and 140 non-text pairs under 3:1. 189 of them are in the sidebar and its nav
rail. The gut feeling was right, and it is worst exactly where it was said to be.

| Theme | dark: below floor | of those, sidebar | light: below floor | of those, sidebar |
| --- | --- | --- | --- | --- |
| Purple | 4 | 2 | 12 | 7 |
| Blue | 4 | 2 | 12 | 7 |
| Green | 8 | 3 | 15 | 10 |
| Red | 4 | 2 | 12 | 7 |
| Orange | 6 | 3 | 13 | 8 |
| Slate | 4 | 2 | 12 | 7 |
| Charcoal | 4 | 1 | 14 | 8 |
| Gruvbox | 13 | 5 | 21 | 9 |
| Solarized | 38 | 17 | 43 | 18 |
| Dracula | 17 | 8 | 12 | 6 |
| Nord | 28 | 14 | 21 | 6 |
| Monokai | 11 | 5 | 22 | 6 |
| One Dark | 27 | 13 | 26 | 9 |
| High Contrast | 1 | 1 | 5 | 3 |

Two things worth reading off that table before the details. The six hue-rotation
themes (Purple through Slate) share one ramp and therefore one set of failures,
so fixing the ramp fixes six themes at once. And **Solarized is the weakest
palette we ship**, in both modes, which is not a bug in the port: Solarized is
*designed* around a deliberately narrow luminance band (base01 to base1 spans
very little), so faithfulness and AA genuinely pull against each other there.

## 3. The sidebar

### 3a. The selected row is the weakest thing in the list

`[data-mode='light'] .task-item.active` sets its fill to
`hsl(var(--theme-hue) calc(32% * var(--theme-sat)) 83%)`. That number was chosen
against the *generic* light ramp, where `--panel` is 92% and `--panel2` is 86%,
so 83% slots neatly below both. Eight light themes (Charcoal, Gruvbox, Solarized,
Dracula, Nord, Monokai, One Dark, High Contrast) replace those surfaces with
literal palettes while still defining `--theme-hue`/`--theme-sat` for their
swatch, so they inherit an 83% stop that has nothing to do with the surfaces
underneath it.

| Palette | selected fill vs panel | vs the hover fill | what that looks like |
| --- | --- | --- | --- |
| Charcoal light | **1.07:1** | 1.20:1 | selected is *lighter* than the panel while hover is darker, so the ladder inverts and selection all but disappears |
| Gruvbox light | 1.15:1 | **1.03:1** | selected and hovered are the same colour to the eye |
| Nord dark | 1.22:1 | **1.05:1** | same, from `--surface-hover` sitting on top of `--panel2` |
| One Dark dark | 1.28:1 | **1.05:1** | same |
| Green dark | 2.13:1 | 1.48:1 | the strongest we ship |

There is no WCAG floor on this: it is not text, and it is not the only channel
(the row also gets an accent bar in the gutter). It is still the most visible
defect the audit turned up, and it is a real bug rather than a taste call. The
rule's own comment describes a relationship that eight of the themes it applies
to do not have.

### 3b. One `--muted` for eight different backdrops

`--muted` is picked to read on `--panel`, then reused on `--panel2` (a hovered
row), the selected fill, `--nav-rail` (9px rail labels), `--rail-hover`,
`--file-head-bg` and the page itself. So the timestamp on a request row gets
*harder* to read the moment you hover it:

| Palette | on `--panel` | hovered | selected | rail |
| --- | --- | --- | --- | --- |
| Gruvbox dark | 5.30 | 4.17 | **3.73** | 5.55 |
| Solarized dark | 4.11 | 3.39 | **3.06** | 4.45 |
| One Dark dark | 3.45 | 2.83 | **2.70** | 4.26 |
| Solarized light | 3.87 | 3.64 | **3.07** | 3.27 |
| Gruvbox light | 5.32 | 4.75 | 4.63 | **3.80** |

The worst backdrop is the selected fill on 20 of the 28 palettes and the nav rail
on the other 8. `--muted` is the highest-leverage token in the app: 165 `color:`
declarations use it.

### 3c. The lifecycle dots do not know the theme

`LIFECYCLE_COLORS` in `lifecycle.ts` is nine fixed hexes, the same on every theme
and both modes. The list is grouped by section, but a section like "In progress"
holds `QUEUED`/`WORKING`/`REBASING`/`AWAITING_REVIEW` at once, so within it the
dot *is* the state signal, and it is `aria-hidden`, so it is a colour-only one.
Against a light panel:

| Dot | Charcoal light | Gruvbox light | Solarized light |
| --- | --- | --- | --- |
| `CLARIFYING` `#d19a2f` | **1.58:1** | **2.05:1** | **2.18:1** |
| `DRAFT` `#9aa0a6` | **1.66:1** | **2.16:1** | **2.30:1** |
| `AWAITING_REVIEW` `#38a169` | **2.04:1** | **2.65:1** | **2.82:1** |
| `MERGED` `#6b46c1` | 5.94:1 | 5.24:1 | 5.61:1 |

14 of the 28 palettes miss 3:1 on the draft, clarifying and in-review dots.

### 3d. Deliberate, and worth leaving alone

`--muted-tint-dim` on a done row's timestamp runs 2.26-3.07:1 and misses AA on 26
of the 28 palettes. That is not an accident: an earlier request asked for exactly
that ("please decrease the contrast of done tasks in the list against the
background"). Raising it to AA would undo a change that was asked for on purpose,
so this one is a decision rather than a defect, and it is the single biggest
block of "failures" in the whole audit (34 pairs once the done title is counted
too). The options widget has it as a toggle.

## 4. Outside the sidebar

| What | Pairs below floor | Detail |
| --- | --- | --- |
| Input/button boundary (`--border` on `--panel`/`--panel2`) | 52 | 1.23-1.71:1 everywhere. `input`/`button` are `--panel2` plus a 1px `--border` on a `--panel` surface, and neither the fill (1.07-1.27:1) nor the border reaches 3:1, so nothing marks the control's edge. |
| `--accent` as text | 28 | Fails on a raised surface in 16 of 28. Solarized's `#268bd2` is 2.91:1 on its own `--panel2`. |
| `--status-*` as text | 72 | Checks, shas, tool names. Solarized dark's red is 2.32:1 on `--panel2`, gruvbox light's yellow 2.75:1. |
| Diff gutter (`--diff-ln`, `--diff-hunk`) | 22 | Line numbers and hunk headers, 2.5-4.4:1 on `--code-bg`. |
| Activity tool-call copy (`--activity-mono-text`) | 13 | The `hsl(from ... calc(l +- 40))` derivation lands short on the warm palettes. |

The word-diff wash itself is fine: `check-word-diff-contrast.sh` already guards
it, and it passes.

## 5. What landed: option C

The three options put to the human were levels of one mechanism, so they
composed rather than competed: move a token in **OKLCH lightness only**, keeping
hue and chroma, until it clears its floor against the worst surface it lands on.
A was the text tokens, B added the non-text ones WCAG also puts a floor under,
and C added the request list's highlight ladder. They chose C, which is all
three.

| | What it touches | Result |
| --- | --- | --- |
| **A: text to AA** | `--text`, `--muted`, `--accent`, `--status-*`, `--badge-fg`, `--diff-*`, `--activity-*` | 409 failures to 140 |
| **B: + dots and control boundaries** | A, plus the 9 lifecycle dots and a new `--control-border` | 140 to 0 |
| **C: + the highlight ladder** | B, plus `--row-hover`/`--row-selected` | selected sits 1.38-2.13:1 off the panel (was 1.07-2.13) and 1.18-1.48:1 off hover (was 1.03-1.48) |

**All 2240 graded pairs now pass**, up from 1652 graded because the audit gained
pairs along the way (each dot against each of the three fills a row can have, the
control boundary against three surfaces). 88 token literals moved, median 7.1
OKLCH lightness points, which is under a tenth of the range. 34 pairs stay under
AA on purpose (§3d) and are reported separately rather than failing the run.

### The four pieces

**1. The foregrounds.** Per-theme literals, each lifted or darkened to clear 4.5:1
on the worst surface it lands on. Two shared declarations needed help from one
theme apiece rather than dragging their whole group: green is the one hue
rotation whose surfaces land light enough to fail the shared `:root` foregrounds,
and charcoal light is the one literal palette that inherits the generic light
`--accent` onto much darker panels. Both get a small override in their own block.

**2. The ladder, and the trap in it.** The obvious version is two steps off
`--panel`'s own lightness. Do not build it that way: a relative colour keeps its
origin's chroma, and **every ramp gains chroma as it rises** (over the 28
palettes `--panel2` carries about 1.3x `--panel`'s chroma in dark mode and 1.5x
in light, `--surface-hover` about 1.55x and 2.2x). Stepping `--panel` paints the
highlight at the *panel's* chroma, and it reads as grey on the tinted panel it is
meant to lift off. The first attempt did exactly that and was rejected in review
on sight.

So hue and chroma come from the theme's own highlight material and only lightness
moves:

```css
:root {
  --row-hover: var(--panel2);
  --row-selected: var(--surface-hover);
}
```

Nine of the 28 palettes, including every dark hue rotation, inherit those two
unchanged and their fills stay byte-identical. The other 19 restate one or both
as a literal in their own block, because their `--surface-hover` sits almost on
top of `--panel2` (gruvbox light, 1.01:1) or because the ramp's lightness order
inverts (charcoal light). The generic light block gets its own two hsl stops for
the same reason. `[data-mode='light'] .task-item.active`, the 83% stop eight
themes inherited without having the surfaces it assumed, is gone.

**3. The dots.** `LIFECYCLE_COLORS` in `lifecycle.ts` now holds `var(--dot-*)`
references instead of hexes, and the values live in `styles.css` per mode. It has
to be per mode: the panels a dot lands on run from `#000` on charcoal dark to
`#fff` on high-contrast light, and no one set of nine hexes clears 3:1 against
both ends. Dark mode wants them light (the lightest surface a dot sits on is
nord's selected row), light mode wants them dark. They now run 3.20-9.29:1
against every fill a row can have. `--dot-fg` came along for the lifecycle badge,
which uses a dot colour as a *fill*, so its text has to flip with the mode too.

**4. The control boundary.** `--border` is a divider and stays quiet. A new
`--control-border` carries the 3:1 SC 1.4.11 asks of an input's or a button's
edge, derived rather than hand-picked per theme:

```css
--control-border: color-mix(in oklab, var(--muted) 72%, var(--panel2));
```

`--muted` is already guaranteed 4.5:1 against every surface, so pulling most of
the way there lands at 3.26-7.88:1 in every palette without turning every
hairline in the app into a strong line.

## 6. What was deliberately not done

- **The done-row fade stays.** `--muted-tint`/`--muted-tint-dim` are still under
  AA (§3d) because an earlier request asked for exactly that. The audit marks those
  two pairs `deliberate`: they are measured and printed, and they do not fail the
  run. Flipping that decision is a one-line change to the probe list plus two
  token values.
- **A contrast floor as a setting.** "High Contrast" is a *theme* today, so
  wanting more than AA costs you Gruvbox. A floor (normal / AA / AAA) applied over
  whichever palette you picked would be a better answer, and it is a new
  configuration surface, so it is not this one's to take, per
  [`asking-first.md`](./asking-first.md).

## 7. Caveats

- The audit grades **pairs the app puts together**, enumerated by hand in
  `contrast-audit.html` from the rules in `styles.css`. It is not a DOM crawl: a
  surface nobody listed is a surface nobody measured. The probe list names the
  rule each pair comes from, so a pair can be checked against the CSS.
- Syntax highlighting inside code is out of scope here (it has its own guard in
  `check-word-diff-contrast.sh`, which still passes), as is everything
  non-colour.
- `--code-match-current-fg` is a fixed `#1b1b1b` on `--code-match-current-bg`,
  which *was* `--status-warning`. Darkening that warning for AA-as-text dragged
  the match background under the fixed dark text, so light mode now gives the
  current match its own light fill, `oklch(from var(--status-warning) 0.85 c h)`,
  and the two are decided together instead of fighting.
