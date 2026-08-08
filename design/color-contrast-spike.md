# Colour contrast across the 14 themes: a measurement

**Spike.** Nothing in `app/src/renderer/src/styles.css` changes here. What lands
is the tooling that produces the numbers below
(`app/scripts/check-contrast.sh` + `app/scripts/contrast-audit.html`) and this
write-up of what it found, so the remediation can be chosen rather than guessed.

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
`hsl(var(--hue) calc(32% * var(--sat)) 83%)`. That number was chosen against the
*generic* light ramp, where `--panel` is 92% and `--panel2` is 86%, so 83% slots
neatly below both. Eight light themes (Charcoal, Gruvbox, Solarized, Dracula,
Nord, Monokai, One Dark, High Contrast) replace those surfaces with literal
palettes while still defining `--hue`/`--sat` for their swatch, so they inherit
an 83% stop that has nothing to do with the surfaces underneath it.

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

## 5. Three ways to fix it

All three share one mechanism, so they compose as levels rather than as
alternatives: move a token in **OKLCH lightness only**, keeping hue and chroma,
until it clears its floor against the worst surface it lands on. That is what a
careful hand-tune does. Doing it as a computation means it is the *smallest*
move that works, and it stays right for the next theme somebody adds.

| | What it touches | All 28 palettes | Sidebar | Visual cost |
| --- | --- | --- | --- | --- |
| **A: text to AA** | `--text`, `--muted`, `--accent`, `--status-*`, `--badge-fg`, `--diff-*`, `--activity-*` | 409 to 140 | 189 to 88 | 152 token values move, median 7.1 OKLCH-L points, under a tenth of the lightness range |
| **B: + dots and boundaries** | A, plus the 9 lifecycle dots and `--border` | 409 to 0 | 189 to 0 | 26 more values. `--border` gets visibly stronger, which is the one change you cannot miss |
| **C: + a highlight ladder** | B, plus `--row-hover`/`--row-selected` taken from the theme's own raised surfaces with only their lightness order corrected | 409 to 0 | 189 to 0 | selected-vs-panel is at least 1.38 (was as low as 1.07), selected-vs-hover at least 1.18 (was as low as 1.03). 9 of the 28 palettes already clear both and are left untouched |

With the done-row fade kept (§3d), each figure above has 34 added to it, and
those 34 stay below AA on purpose.

**B is the smallest thing that is actually AA.** A leaves every dot and every
input boundary failing, which is half the remaining problem. C is not about
compliance at all: it is the fix for §3a, the defect that is most visible and
least measurable.

### What C would look like in the stylesheet, and the trap in it

The obvious ladder is two steps off `--panel`'s own lightness. Do not build it
that way: a relative colour keeps its origin's chroma, and **every ramp gains
chroma as it rises**. Measured over the 28 palettes, `--panel2` carries about
1.3x `--panel`'s chroma in dark mode and about 1.5x in light, and
`--surface-hover` about 1.55x and 2.2x. A ladder stepped off `--panel` therefore
paints the highlight at the *panel's* chroma, which reads as grey sitting on the
tinted panel it is supposed to lift off.

So take hue and chroma from the theme's own highlight material and move only
lightness, the way `--row-divider` is already derived from `--panel2` in
`styles.css` ~2171:

```css
.task-list {
  /* Hover is the theme's raised surface as-is wherever that already clears the
     panel; selected is its next stop up, nudged only far enough to sit clear of
     hover. Hue and chroma come from those surfaces, never from --panel. */
  --row-hover: var(--panel2);
  --row-selected: oklch(from var(--surface-hover) calc(l + var(--row-sel-shift)) c h);
  --row-sel-shift: 0;
}
```

That is a sketch rather than the patch. What the audit says about the shifts:

- 9 of the 28 palettes need none at all, including every dark hue theme, so for
  them C is a no-op and the fills stay byte-identical.
- `--row-selected` needs up to +0.05 OKLCH lightness in dark mode and down to
  -0.092 in light, where the literal palettes put `--surface-hover` almost on top
  of `--panel2` (Gruvbox light is 1.01:1 between them).
- `--row-hover` needs a nudge on 13 palettes, between -0.028 and +0.030, where
  `--panel2` itself is too close to `--panel` (Solarized light, 1.07:1).

Those are not one constant per mode, so the shift wants to be a small per-theme
value next to each literal palette, defaulting to 0. Whatever is picked,
`check-contrast.sh` is what signs it off.

## 6. Two things that are decisions, not work

Both are flagged rather than done, per [`asking-first.md`](./asking-first.md):

- **The done-row fade** (§3d) sits against an explicit earlier request. Somebody
  has to say which one wins.
- **A contrast floor as a setting.** "High Contrast" is a *theme* today, so
  wanting AA costs you Gruvbox. A contrast floor (normal / AA / AAA) applied over
  whichever palette you picked would be a better answer, and it is a new
  configuration surface, so it is not this spike's to take.

## 7. Caveats

- The audit grades **pairs the app puts together**, enumerated by hand in
  `contrast-audit.html` from the rules in `styles.css`. It is not a DOM crawl: a
  surface nobody listed is a surface nobody measured. The probe list names the
  rule each pair comes from, so a pair can be checked against the CSS.
- Syntax highlighting inside code is out of scope here (it has its own guard in
  `check-word-diff-contrast.sh`), as is everything non-colour.
- `--code-match-current-fg` is a fixed `#1b1b1b` on `--code-match-current-bg`,
  which *is* `--status-warning`. Treating the two independently makes them fight:
  darkening the warning for AA-as-text drags the match background under the fixed
  dark text. Whichever option is chosen, that pair wants deciding together.
