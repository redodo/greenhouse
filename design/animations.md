# Animations — the motion design system

How the `app/` renderer animates, and *why* each piece is done the way it is.
Greenhouse's UI leans on motion heavily — almost every appearance,
disappearance, reorder, and live value change is animated — while staying
**snappy**: short durations, interruptible, and never a barrier to the next
click. The vocabulary is **Material Design 3 (M3) "Emphasized" motion**, and the
workhorse technique for anything that moves rather than just fades is **FLIP**
(First / Last / Invert / Play).

This document collects findings accumulated one animation at a time (see the
`app:` commits — "ease … in", "slide …", "crossfade …", "FLIP …", and the
several "fix the … snapping / flashing / firing" follow-ups). It is the place to
look before adding a new animation, and the place to record the trap you just
hit so the next one doesn't.

> Companion to nothing in `orchestrator/` — this is purely `app/` renderer
> concern. The tokens live in `app/src/renderer/src/styles.css` (`:root` at the
> bottom); the JS FLIP helpers live in `App.tsx` (`useFlipMove`,
> `useAnimatedEntries`) and `ImageModal.tsx`. Behavioural contracts are pinned
> by `SidebarAnimations.test.tsx`, `ConvoTimelineAnim.test.tsx` and
> `TimelineCommits.test.tsx`.

---

## 1. Principles

1. **M3-inspired.** We borrow Material Design 3's *motion* system, not its
   look: the "Emphasized" easing family (a snappy take-off with a very soft
   landing) and its directional decelerate/accelerate variants for elements
   that enter/leave the screen. Durations sit in M3's short range.
2. **Animate most things, stay snappy.** The default answer to "should this
   change be animated?" is *yes* — a new row, a status colour, a reorder, a
   panel opening. But durations are short (70–360 ms; most are 180–240 ms),
   curves are front-loaded so motion *starts* fast, and nothing blocks input.
   The goal is that the UI feels alive and continuous, never that you wait on it.
3. **No hard cuts for live data.** The app is event-driven — `task:updated`,
   `checks:updated`, streamed agent output all mutate the UI mid-view. A value
   that changes under the user's eyes should *transition*, not flicker: crossfade
   a colour, morph a width, ease a new row in.
4. **Animate genuine events, not renders.** The hard part isn't playing an
   animation — it's *not* playing it at the wrong time. A mount, a tab switch, a
   task reload, or a stray re-render (a token-usage tick fires one per streamed
   chunk) must not replay entrance/arrival animations. Every entrance animation
   in the app is gated to fire only on a real arrival (§5).
5. **`prefers-reduced-motion` is not optional** (§8). Every animation has a
   reduced-motion escape hatch, in CSS and in JS.

---

## 2. Motion tokens

All easing is defined once in `styles.css`'s `:root` and referenced by variable,
so a curve is never copy-pasted per component. There are three curves plus a
bespoke loader curve.

| Token | Curve | Meaning | Use for |
|-------|-------|---------|---------|
| `--m3-emphasized` | `linear(…)` (sampled, see below) | on-screen morph: snappy take-off, very soft landing | things that stay on screen and change shape/position/colour (tab underline, check-colour crossfade, loader morph) |
| `--m3-emphasized-decelerate` | `cubic-bezier(0.05, 0.7, 0.1, 1)` | **entering**: fast in, soft landing | anything appearing (mount keyframes, sheets/modals/popovers sliding in, list rows) |
| `--m3-emphasized-accelerate` | `cubic-bezier(0.3, 0, 0.8, 0.15)` | **leaving**: soft start, quick out | anything disappearing (sheets/scrims closing, exit fades, the connector dot delivering into the box) |

The split is the core M3 idea: a continuously-present element uses the
symmetric-ish `--m3-emphasized`; an element crossing the screen boundary uses
the *directional* variant matching its direction (decelerate to arrive, accelerate
to depart). Pick by asking "is this thing entering, leaving, or already here?"

**JS mirrors of these strings.** The Web Animations API (`el.animate()`) wants a
plain easing string — `var(--m3-…)` resolves to nothing there — so the curves are
duplicated as string constants next to the code that uses them
(`M3_EMPHASIZED_DECELERATE` in `App.tsx`; `OPEN_EASING`/`CLOSE_EASING` in
`ImageModal.tsx`). Keep those in sync with the CSS token if you ever retune a
curve.

**The loader morph curve** (`--m3-emphasized` as a `linear()` with dozens of
samples) is generated, not hand-written: `gen-m3-shapes.mjs` samples M3's
two-segment Bézier path interpolator into a `linear()` easing so the loading
indicator can morph between shapes on the authentic M3 curve. Rotation is baked
into the morph keyframes (a fixed `rotate:` step per shape) so it rides the same
curve; a separate `scale` pulse throbs once every 4th beat as each morph settles
(see the `.spinner` / `m3-morph` / `m3-scale` block).

**Duration palette.** Roughly 70–360 ms, chosen by role, not arbitrarily:

- **70–120 ms** — micro-feedback that must feel instant (opacity hover fades,
  small popover/menu open, hover affordances).
- **140–160 ms** — scrims, exit/close motions (exits are shorter than their
  matching entrance — soft-start-quick-out).
- **180–220 ms** — the bread-and-butter entrance range: list rows, sheets,
  modals, timeline entries, thought flip, image-enlarge FLIP open (220 ms).
- **240 ms** — the list-reorder FLIP move.
- **320 ms** — the activity-sheet container transform (a larger travel, so a
  touch longer to read as one continuous grow).
- **260 ms** — the check-status colour crossfade (deliberately slower so a
  live status change reads as a transition, not a blink).
- **360 ms** — the one "playful" beat, the `tgh-pop` "caught it" swell.

Note the asymmetry convention: an exit is usually ~⅔ its entrance
(e.g. sheet in 220 ms / out 160 ms; enlarge open 220 ms / close 160 ms).

---

## 3. Choosing a technique

Three tools, in rough order of preference (cheapest / most declarative first):

1. **CSS `@keyframes` on mount** — for an *appearance* where a genuinely new DOM
   node exists. A new React key is a new node, so the entrance is just an
   `animation:` on the element's base rule; no JS. This is how list rows,
   timeline entries, sheets, and popovers enter (`m3-list-in`, `m3-act-in`,
   `sheet-in-*`, `popover-in`).
2. **CSS `transition:`** — for a *state morph* on an element that stays mounted:
   a colour, a width, a `transform: scaleX()`. Used for the check-status
   crossfade and the tab underline handoff. Cheap, interruptible, reversible for
   free.
3. **JS FLIP (`el.animate()`)** — only when neither of the above can express the
   motion, i.e. a **layout change the browser gives you no transition for**: a
   pure reorder (positions swap but no add/remove — nothing for CSS to animate),
   or a morph between two *different* elements/positions (a thumbnail growing
   into a lightbox). See §4.

An **exit** is the awkward case: React unmounts the node immediately, leaving
nothing to animate. The pattern is to keep the departing node mounted an extra
beat with an `.exiting`/`.closing` class carrying the exit transition, then
unmount on a timer (`useAnimatedEntries` for list rows; the `closing` state in
the sheet components). See §5.

---

## 4. FLIP, in depth

FLIP = measure **First** position, let the DOM reach its **Last** position,
**Invert** the delta with a transform so it *looks* unmoved, then **Play** the
transform back to zero. Two canonical implementations, worth studying before
writing a third.

### 4.1 List reorder — `useFlipMove` (`App.tsx`)

Animates the request list and nav-rail project list reordering. Findings baked
into this ~100-line hook, each earned from a bug:

- **No dependency array, no separate "First" capture.** React has already moved
  the DOM nodes by the time the effect runs, so the changed position *is* the
  Last; the previous commit's stashed positions are the First. Every commit
  re-measures and diffs.
- **Measure with `offsetTop`/`offsetLeft`, never `getBoundingClientRect()`.**
  This is the crux of the "list randomly drifts as one" bug. A rect folds in
  *every current transform* — the `m3-list-in` entrance keyframe and FLIP's own
  in-flight transform. Sampling a rect mid-transform records a displaced
  baseline; the next stray commit (a token tick, a selection change) samples it
  settled, sees a phantom delta, fires a fresh transform — a self-sustaining
  feedback loop that nudges the whole list ~6 px on every re-render.
  `offsetTop` is a *layout* offset: it excludes transforms and is invariant
  under scroll, so only a genuine reflow/reorder registers. (`.task-list` is
  `position: relative` so each row's `offsetParent` is the list itself.)
- **`composite: 'add'`, not the default `'replace'`.** `.task-list > li` carries
  a permanent `scaleX(-1)` (it undoes the list's own mirror, used to move the
  scrollbar to the left edge). `'replace'` would own the transform property for
  the animation and blow that static value away — the row would render backwards
  for every move. `'add'` composes the FLIP translate *on top of* the permanent
  mirror. `m3-list-in`'s mount keyframe has the identical issue, fixed with
  `animation-composition: add` in CSS. (This is what commit *"stop the
  request-list FLIP/mount animations flashing mirrored"* fixed.)
- **Suppress on switch and on exit-collapse.** A project switch swaps in a
  disjoint list; a shared `data-flip-key` between the two projects (e.g. both
  have a `section:active` header) is coincidental, not a move — animating it
  reads as headers sliding to new spots. And while any row is mid-`.exiting`,
  its height collapse already reflows the rows below (a real layout change CSS
  animates for free); FLIP must not *also* animate that reflow or the two fight.
  Both cases keep re-snapshotting positions (to keep the baseline fresh) but
  skip the `el.animate()`, and each latches suppression for one extra commit
  (`wasSwitchedRef` / `wasExitingRef`) because the disjoint/collapsed DOM lands
  one commit after the trigger. Genuine reorders are key-stable, so they never
  create an `.exiting` node and always animate.
- **Optional scale-on-cross, single continuous curve.** The nav rail opts into
  scaling the two swapping items as they cross (one reads as hopping over the
  other). All three keyframes share *one* `--m3-emphasized-decelerate` curve
  rather than splitting it ease-in / ease-out around the 50 % peak: a split
  gives each half its own zero-velocity endpoint at the seam, which reads as a
  jarring stall right at the peak.

### 4.2 Element-to-element morph — `ImageModal.tsx` (click-to-enlarge)

A clicked thumbnail grows into a centered lightbox and shrinks back on close.

- The caller captures the thumbnail's `getBoundingClientRect()` **at click time**
  (`sourceRect`), before the modal covers it. Once the enlarged `<img>` has its
  real laid-out rect, `transformOnto()` computes the transform mapping the image
  onto the thumbnail, and WAAPI interpolates from "covering the thumbnail" back
  to "natural position". Close runs the same transform in reverse, then unmounts.
- **Use `el.animate()` keyframes, not a toggled inline CSS transition.** WAAPI
  applies the first keyframe as the animation's own starting value and
  interpolates from there *regardless of whether that state was ever painted* —
  so it has no dependency on rAF/paint ordering or a forced-reflow baseline. The
  transition-toggle approach worked in production builds but under a
  dev/StrictMode double-invoked layout effect the invert-then-clear dance re-ran
  across the first paint and the modal **snapped open** instead of animating.
  Keyframing both endpoints removes the timing dependence entirely. (Commits
  *"fix the message-image enlarge FLIP snapping open …"* and *"… under
  dev/StrictMode"*.)
- The modal is **portaled to `document.body`** so ancestor stacking contexts
  (`.msg-card`, `.timeline-action` — `position: relative` + `z-index`) can't cap
  its backdrop below sibling sticky headers/rows.
- **Stepping between a message's images (←/→, or the two arrow buttons flanking
  the "X / N" counter) plays no morph.** There is no
  element to morph from — the neighbouring thumbnail isn't what you're looking
  at — so the swap is a plain src change (any pending open animation, scroll-zoom
  and drag-to-pan are dropped with it). What the arrows *do* change is where the
  close morph lands: it targets the thumbnail of whichever image is showing now
  (`rectFor(index)`), not the one originally clicked.
- **The direct-manipulation gestures are deliberately un-animated.** Wheel-zoom
  and, once zoomed, drag-to-pan write `transform` straight to the element on each
  event: a transition there would lag the cursor, and it would also fight WAAPI
  for the same property (which is why zooming stays gated until the open morph
  has finished, and why closing or stepping abandons a drag in flight rather
  than letting both write at once).

### 4.3 Drag-to-reorder — `project-drag.ts` (nav rail)

A project dragged with the mouse to a new place in the rail. Motion-wise this is
§4.1's problem from the other side: the *human* is doing the moving, and the
layout change only happens afterwards, when the reorder comes back from the
orchestrator.

- **The rendered order doesn't change until the drop lands.** The carried item
  gets an inline `translateY` tracking the pointer (no transition — a transition
  on the thing under the cursor is lag), and each item it has crossed gets a
  one-slot `translateY` of its own *with* the 240 ms move transition, so they
  slide aside. An item counts as crossed once the carried one is *half* on top of
  it — its leading edge past that item's midpoint — so the rail opens the gap
  while the pointer is still on its way, not a full slot later.
  Reordering the list live instead would put this in a fight with
  `useFlipMove` over the carried item, and re-render the app on every mousemove.
- **The transforms are inline styles, not a class.** React owns these buttons'
  `className` (it flips `active`), but never their `style` — so a style written
  from outside React survives every re-render, and can be dropped in the same
  breath as the reorder it stood in for. Via a stylesheet class, clearing the
  transform *and* removing the transition in one commit is not expressible: the
  transition would animate the handoff backwards by a slot.
- **The handoff needs FLIP held off for one commit.** When the new order lands,
  every item's transform already has it sitting at its new layout position, so
  clearing them all is a visual no-op — but `offsetTop` genuinely changed, which
  is exactly what `useFlipMove` animates. Hence its `hold` option: keep
  re-snapshotting the baseline, animate nothing. The one motion that *is* wanted
  there — the carried item easing from under the pointer into its slot — is a
  one-element FLIP fired by hand from the same commit.
- **A multi-row reorder arrives as several events, so wait for quiet.** Every
  renumbered project comes back as its own `project:updated`, i.e. its own
  commit, with intermediate orders in between. Each of those re-anchors the frozen
  positions (an untransitioned no-op on screen); the drop only settles once the
  ranking has stopped changing for 50 ms, with a longer give-up timer behind it so
  a reorder that never lands puts the item back rather than leaving it adrift.
- **Damped overshoot, not a hard stop.** Travel is clamped to the box the item
  could be dropped in, but any overshoot past either end still moves the item,
  through a rubber band that tracks the pointer 1:1 at the boundary and decays
  from there, approaching but never reaching three fifths of the item's own
  height — so meeting the limit reads as friction that builds rather than as a
  wall. That box is the part of the list **in view**, not the list itself: a
  project held out where it cannot be seen is a project that cannot be placed,
  and the friction is what says so. In a rail short enough not to scroll the two
  are the same box, and in one that scrolls the limits move with the view.
- **The carried item is lifted out of the scroller.** That list scrolls, so it
  clips, and the two edge fades standing in for its missing scrollbar paint over
  everything inside it — which used to cut the carried item off at the box's edge
  and dissolve it into the fade, hiding the overshoot above entirely and taking
  half of any project dropped near an edge with it. So for the length of the
  gesture the item is `position: fixed` at the box it was picked up from, above
  the fades, with a stand-in of its own height holding its slot: nothing else in
  the rail moves, and the metrics the fades are sized from
  (`scrollHeight - clientHeight`) stay exactly as they were, so the drag can't
  summon a fade over itself in a rail with nothing to scroll. The lift lasts
  until the landing has *finished*, not until the release — hand the item back
  when the pointer lets go and the clip and the fade both come back mid-flight,
  in one frame, which is the one thing this arrangement exists to avoid.
- **Pushed past the edge, the list comes to the item.** With travel held to the
  view, a slot the rail has scrolled past would otherwise be somewhere a project
  cannot be taken without letting go, scrolling and picking it up again. So the
  pointer going past the edge scrolls the list that way, and what pushing further
  buys is *speed* rather than distance: the item stays in view under the friction
  while the rate follows the friction's own curve, from nothing at the edge up to
  a cap it approaches without reaching (800 px/s). Measured in the real rail: 233
  px/s with the pointer on the edge, 537 px/s with it 230 px past, and the item
  itself never more than its slack outside the box either way. The rate depends on
  *how far past* and not on how long, because the item is pinned to the screen
  while it is lifted — the list moves under it, so a pointer standing still keeps
  the same distance past the edge however far the list has travelled. That also
  makes travel a distance in the list's own coordinates rather than pointer
  movement, and it is why the pin has to be shifted by each frame's scroll: the
  offset the item carries means the same thing as every other item's only if the
  two move together.

**FLIP checklist for a new one:** capture First before the layout change; diff
against the settled Last; invert with a transform; play to zero; and mind
whatever *static* transform already sits on the element (compose, don't replace)
and whatever *paint timing* your environment gives you (prefer WAAPI keyframes
over rAF/reflow tricks).

---

## 5. Entrances, exits, and the "don't replay" contract

### 5.1 Mount keyframes

Appearance is a mount keyframe on the element's base rule — `m3-list-in`
(`opacity 0` + `translateY(-6px)` → settled) for list rows/headers, `m3-act-in`
for timeline/activity entries and the various eased-in affordances (token
banner, inline validation errors, diff comment composer, "ease … in" commits).
All use `--m3-emphasized-decelerate` at 180–220 ms.

### 5.2 Exit collapse (`useAnimatedEntries` + `.exiting`)

React unmounts immediately, so departing list rows/headers are kept mounted for
`LIST_EXIT_MS` with an `.exiting` class, re-inserted at the position of their
nearest surviving neighbour so they **collapse in place** rather than the list
snapping shorter. The height collapse reflows the rows below for free — no
separate "move" animation. Findings:

- **Collapse the whole box on one curve to zero.** `height: 0` alone floors at
  `padding + border` (border-box), leaving a *sliver* that only vanishes at
  unmount — the section's bottom divider visibly snaps up at the very end. So
  height, both paddings, and the bottom border all transition to 0 together.
- **Specificity trap.** An earlier, more specific `.task-item` padding rule
  once outranked `.task-item.exiting`'s padding, which is exactly how that
  sliver survived — the collapse rule is written as physical longhands with
  `.task-list` prefixed to win specificity.
- **`ease-in-out`, not an M3 curve, for the collapse.** This transition drives
  every row below it; the asymmetric emphasized curves dump ~half the travel
  into two frames at one end, seen as a visible jump of the section's bottom
  edge. `ease-in-out` is gentle at both ends. (Opacity still uses the accelerate
  fade — content should vanish early.)
- **`interpolate-size: allow-keywords`** lets the collapse run from the row's
  real `height: auto`. An earlier `max-height` version spent ~80 % of its
  duration in the dead zone above the row's natural height and read as a
  late snap. (Chromium-only, which is all Electron needs.)

### 5.2b Fold-away (a box that stays mounted) — the commit changelog

The conversation's commit lists (`CommitsAction`, `.timeline-commits-list`) fold
away behind their "N commits" count and back. Same recipe as §5.2 — whole box
model to zero on one `ease-in-out` curve, `interpolate-size` so it runs from the
box's real height — with three differences worth knowing before writing the next
collapsible thing:

- **Mounted while folded, so this is a plain CSS transition, not an exit.** No
  `useAnimatedEntries`-style timer keeping a departing node around: the `<ul>`
  stays in the DOM with a `.collapsed` class, which also makes the gesture
  free to reverse mid-flight (click twice quickly and the box turns around
  where it is). `visibility` is transitioned alongside the geometry — it
  interpolates discretely, and `visible` wins for the whole of any transition
  with it at one end, so the rows stay painted all the way down and drop out
  of the tab order (and the a11y tree) exactly at the end.
- **A JS FLIP would be the wrong tool, and would fight this one.** Everything
  below the box moves because the fold is a *real* layout change, which is
  §3's case 2, not case 3 — the same reason `useFlipMove` suppresses itself
  while a row is mid-`.exiting`.
- **Don't let the folding box be a flex item.** `.timeline-commits` was a flex
  column (action row + box); a flex item's `flex-basis: auto` defers to the
  height property only while that is a *definite* length, and an interpolated
  `auto → 0` height is a `calc-size()`, which is not — so flex layout sized the
  box from its content for the whole transition and honoured only the `0px`
  endpoint. On screen: the box sits still for 200 ms and then snaps shut
  (measured 100 px → 88.7 px over the first 167 ms, then 0). Stacking those two
  children as plain blocks instead ramps it 100 → 61 → 33 → 5 → 0. The 6 px
  between row and box moved from the parent's `gap` to the box's own
  `margin-top` in the same breath, so it folds away *with* the box rather than
  leaving a fixed 6 px of dead space behind.
- **Gate the transition on a real gesture**, per §5.4: the box's default state
  depends on data that arrives late (`liveShas`, with the review meta), and
  animating that would fold a box nobody touched. The class carries `no-anim`
  until the human's first click, which is also the commit that starts the first
  fold — CSS takes `transition` from the *after*-change style, so adding it and
  changing the geometry in one commit still animates.

`scripts/screenshot-commit-collapse.sh` records the whole gesture (all three
listings, folded and unfolded) over the real component headlessly.

### 5.3 Sheets, scrims, modals, popovers

The side sheets (LSP peek, check output), the live-preview modal, the confirm
dialogs and menus all follow the same shape: a `scrim-in` (140 ms linear) backing
a directional slide/scale-in on `--m3-emphasized-decelerate` (200–220 ms), and a
matching `closing` class that plays a shorter `sheet-out-*`/`scrim-out` on
`--m3-emphasized-accelerate` (`forwards`) before unmount.

### 5.4 The "don't replay on mount / switch / reload" contract

This is the most-tested behaviour in the animation system, because getting it
wrong is what makes animations feel broken. The rule: **entrance and arrival
animations fire only on a genuine live event**, never on initial populate, tab
switch, or task reload.

- **Sidebar** (`useAnimatedEntries`, guarded by `SidebarAnimations.test.tsx`): a
  project switch swaps straight to the new entries flagged `noAnim` (skips the
  mount keyframe — `.no-anim`) and clears exit bookkeeping; a same-signature
  re-render just refreshes in-place data without touching exit state; only a
  real add/remove/reorder animates. `useFlipMove` mirrors the switch suppression.
- **Conversation timeline** (`useFreshEntries`, guarded by
  `ConvoTimelineAnim.test.tsx`): only keys that are genuinely *new since the last
  render of a populated track* ease in — the initial populate, the
  empty→loaded async fetch, and switching away-and-back (which tears down to
  empty then reloads whole) all animate nothing. A fresh key animates once, then
  clears.
- **Activity feed** (`ActItem`'s `history`, guarded by `ActivitySheet.test.tsx`):
  the expanded sheet mounts a whole turn's steps in one go, and those are
  history — every row the feed *opens with* carries `.act.no-anim` and plays no
  `m3-act-in`; only a step landing while the sheet is up arrives. Written onto
  the row for good rather than toggled off a wrapper: a suppressing rule
  *removed* later would **start** the animation then, i.e. the same few hundred
  rows arriving at once, just at the wrong moment. This one is not only a
  don't-replay bug — a few hundred concurrent arrival keyframes is a style
  recalc per row per frame for 200 ms, and it was starving the open morph's own
  frames (§7).
- **Peek box pictures** (`PeekImages` in `ActivityPane.tsx`): a picture or the
  agent display arriving fades and scales in, and the tiles it pushes aside get a
  FLIP translate measured with `offsetLeft`, the same way `useFlipMove` measures.
  It is gated on `ActivityPeek`'s `appearing` and `settled`, and the display also
  on `useDisplayFrame`'s `seeded`: a frame read when the view opens was already
  showing, even though it lands after the first paint. A picture is 0px wide
  until it loads, so its entrance and the move it causes wait for the load event.
- **`tgh-pop`** (the "caught it" swell on a collapsed section header when a task
  lands in it) is keyed by a per-section nonce so it replays only on real
  arrival, and explicitly *not* on an unrelated tab switch — a case
  `SidebarAnimations.test.tsx` pins directly.

When adding a new entrance animation, the first question is not "what curve" but
"how do I know this is a real arrival and not a re-render?"

---

## 6. Live-value transitions (no hard cuts)

Because the UI mutates under live events, discrete value changes are softened:

- **Check status colour** crossfades over 260 ms (`background-color` + `color`
  on `--m3-emphasized`) as a check goes pending → running → passed/failed — the
  glyph still swaps, but the colour reads as a transition, not a flicker.
- **Tab underline** (Requests/Codebase, project pages): the underline lives on
  *every* tab as a `::after` scaled to `scaleX(0)`, and switching shrinks the old
  and grows the new at once (`transform 180ms var(--m3-emphasized)`) so it *hands
  off* between tabs instead of teleporting. Crucially the **label colour/weight
  is not transitioned** — the clicked tab must read active instantly, or fading
  its colour in makes it look de-emphasized for a beat.
- **`tgh-count`** (the collapsed-section row count) scale-ins on each change
  (remounted by its count), and the numbers ease.
- **Codebase tree rows** ease in when a folder expands; **attachment thumbnails**
  ease into the strip; the **diff "add comment" affordance** fades in on row
  hover; the **inline comment composer** eases open.

---

## 7. Signature motifs (bespoke)

The elaborate, hand-tuned pieces that give the app its character — each documents
its own tuning in-code:

- **Activity sheet container transform** (`ActivitySheet`, `ActivityPane.tsx`):
  M3's signature "container transform", played as a **JS-driven FLIP** (320 ms,
  `--m3-emphasized`) of the peek design: the expanded sheet is the peek box
  writ large — one box at the peek's own 50px indent below the sticky header,
  topped by a full-width head strip holding the timeline row's own label and
  stats (the ✕ ending the strip; no spinner of its own) — while the row's
  *node stays put on the timeline* as the open activity's anchor and only
  loading indicator, the box hanging off it by a **retraced line**
  (`retraceRoute`: constructed, not generated — the ends can be hundreds of px
  apart — but keeping the generator's manners, radial off the node's rim and
  square-on into the box) that draws itself up the gutter on open and pulls
  back into the node on close (`connector-retract`), **quicker than the box
  both ways** (240/180 ms against the morph's 320) so the box never settles
  with its line still animating, and that keeps delivering each arriving step
  as a travelling dot. The morph is
  split so nothing inside ever stretches or reflows: the *box* travels on one
  `transform` from the peek box's spot (pure translate — same indent, same
  column); its reveal animates `height` alone (one trivial layout per frame —
  the feed inside is frozen at its expanded pixels and cropped by its own
  wrapper, `.activity-sheet-feedclip`, so the box needn't clip and the head
  content can fly outside it); the head's label and stats fly on their own
  transforms between the row and the strip (measured *at rest* and offset by
  the box's own end-of-travel delta, since they ride its ancestor transform —
  the sum of two same-curve lerps is the straight line between row and
  strip); and, expanding from a live peek box, the feed rides a `margin-top`
  counter-offset on the same clock so its tail stays glued to the box's
  bottom edge — the rows the peek showed never jump-cut, the earlier steps
  just unroll out above them (margin, not transform, so it can't slip off the
  height's main-thread clock). A finished turn's row has no box to grow from:
  its box unfurls from under the row while the line draws on (edge and shadow
  fading in with the reveal — the peek box has neither, so both also fade
  back out on close rather than popping off with the unmount). While open the
  inline entry is marked `lifted` — label/stats/box withheld, node kept, so
  the rail stays capped at it; the two pieces the landing sheet does *not*
  pixel-cover — the entry's squiggle and the thought text in its strip — fade
  across the lift/unlift instead of popping. Mechanics: **clear every inline
  pixel the morph owns** (`clearMorph`), lay the sheet out at
  its target
  rect, measure, set `transition: none` and apply the *inverted* (collapsed)
  geometry, force a commit (`void sheet.offsetWidth`), then **two**
  `requestAnimationFrame`s later turn the transitions on and release everything
  to rest — the line's own draw-on included, so nothing starts ahead of the
  box; a hidden `position: fixed` probe (`fixedOrigin`) detects whether an
  ancestor became the containing block so all rects share one origin. The
  clearing comes first because the FLIP's "Last" is measured off the live box
  (`box.offsetHeight`) and React **double-invokes a layout effect in a dev
  build** (main.tsx mounts under `StrictMode`): the second invocation was
  measuring that height through the first's *inverted* `height`, reading the
  collapsed height as the expanded one, so the reveal and the feed's
  counter-offset had nothing to animate — the box travelled at the peek box's
  height the whole way and reached its real one in a single frame when the
  settle cleared those styles. Same failure as the FLIP in `ImageModal.tsx`
  (which answered it by keyframing both ends through WAAPI), and the reason
  `scripts/harness-activity-sheet.tsx` mounts under `StrictMode` too — without
  it the harness captures an open the app never plays. Two
  frames rather than one because the sheet mounts a whole turn's feed at once,
  and a single rAF runs *inside* the frame that first resolves and paints it: a
  morph started there spends that frame starved — `transform` carries on over
  on the compositor while `height` and the feed's `margin-top` stand still on
  the blocked main thread, then land wherever the clock has got to — which is
  the reveal snapping open at the end of an otherwise smooth travel. Waiting
  for that frame to be over costs the open a beat and buys the reveal every one
  of its own frames — and taking the arrival keyframe off the rows the feed
  *opened with* (§5.4) is what shortened it. Measured over a
  412-step turn (a real one runs hundreds): held 148 ms then 56% of the travel
  in one frame, against held 98 ms then eased from the first; over 1512 steps,
  two painted frames against twelve. The close needs none of this, which is why
  it always looked right: everything it animates is already laid out and
  painted. The
  chevron→close glyph is the **same element type** in both states so React
  never remounts it — otherwise the rotate/opacity crossfade would just snap.
  Its scrim animates `background-color`, **not opacity**: an ancestor's
  opacity multiplies through its whole subtree, so fading the scrim's opacity
  would fade the growing box too; painting only `background-color` keeps the
  box opaque while the backdrop darkens. (LSP peek sheets stack the same way
  with two *composed* transforms — the slot glides between depths while the
  sheet slides in.) `scripts/screenshot-activity-sheet.sh` captures the whole
  gesture headlessly, as a gif on the production clock.
- **Loading indicator** (`.spinner` / `m3-morph`): an M3 shape morph on the
  generated `linear()` curve with rotation baked into the keyframes and a subtle
  scale throb once every 4th beat as each shape settles. Reduced motion (and the
  `loadingIndicator: dot` setting) fall back to a plain `pulse` disc.
- **Activity connector** (`.connector-line` / `.connector-dot`,
  `ActivityPane.tsx`): the line from the working node into the peek box is
  **generated per turn** (`connector-path.ts`) rather than chosen from a set, so
  no two turns get the same squiggle — a curvature walk (drift + one wave + one
  localised bump) fitted onto the connector's two fixed endpoints and then vetted
  against bounds, a node/box keep-out, a length band, a minimum bend radius and
  "at most two self-crossings, none of them a pinch". Two of those rules the walk
  is *built* to satisfy rather than vetted into, because a line that meets the
  disc or the box at a glancing angle reads as a mistake: it **attaches
  perpendicular at both ends** (its net turning pinned to the angle between the
  two attachments, and its chord solved for by bisection so the fit's rotation
  lands them both), and its curvature **fades out over the tails**, so it runs
  straight into each join instead of still turning as it lands. How much either
  may drift, like everything else worth arguing about, is a field of one `TUNING`
  object rather than a number in the generator — and
  `scripts/build-widget-connector.sh` builds a slider per field of it into a
  single self-contained page, so those get dialled in by looking rather than by
  describing (which is how the ones in there now were picked). The seed is the
  turn id, so the shape
  holds for a whole turn (coming back to the request re-draws the same line)
  while the next turn's is unrelated. It is **drawn on** as the peek box appears:
  a `stroke-dashoffset` sweep over `--m3-emphasized-decelerate`, with
  `pathLength="100"` on the `<path>` normalising every route to the same dash
  pair. A dot then runs that route's `offset-path` just before each step lands —
  reading as *delivering* the step. One dot is mounted per step (siblings, so
  overlapping deliveries don't cut each other short; each removes itself on
  `animationend`), and none is mounted until the line's own `animationend` says
  it has finished being drawn, so a dot never sets off along a line that isn't
  there yet. Travel uses `--m3-emphasized-accelerate` (soft push, speeds into the
  box) on `--connector-travel`, which is the route's own length ÷ a fixed speed,
  so a longer route isn't a faster dot; the fade is a **separate keyframe track**
  so it doesn't fragment `offset-distance` into eased sub-segments and flatten
  the acceleration. `offset-path` is set inline from the same route the line is
  drawn with — one source of truth, in the component.
- **Thought flip-replace** (`.thought-card`): the latest agent thought, pinned at
  the top of the peek, swaps with a sequential `rotateX` flip — the outgoing card
  tilts to edge-on and holds (`forwards`), then the incoming card (delayed,
  `fill: both`) tilts in — so the two never overlap face-on. A CSS grid stacks
  both cards in one cell so the box sizes to the taller; `perspective` +
  `backface-visibility: hidden` give the depth.

---

## 8. `prefers-reduced-motion`

A standing requirement, honoured in both layers:

- **CSS** — ~25 `@media (prefers-reduced-motion: reduce)` blocks, one beside each
  animation, setting `animation: none` / `transition: none` (or `display: none`
  for the purely decorative connector dot). When adding an animation, add its
  reduced-motion opt-out in the same block.
- **JS** — the WAAPI animations check `window.matchMedia('(prefers-reduced-motion:
  reduce)')` before animating and fall back to an instant state change:
  `useFlipMove` skips the transform, `ImageModal` appears/disappears with just
  the backdrop fade, `ActivityPane` skips its motion. (Note `window.matchMedia`
  may be absent under test — guard with `?.`.)

---

## 9. Recurring pitfalls — a checklist

Distilled from the bugs above; skim before shipping a new animation:

1. **Reading a rect mid-transform** → feedback loop / drift. Prefer layout
   offsets (`offsetTop`) or WAAPI's own keyframe baseline; never diff a
   `getBoundingClientRect()` that may include an in-flight transform.
2. **An animation clobbering a static transform.** If the element carries a
   permanent transform (e.g. the `scaleX(-1)` scrollbar-mirror-undo), either
   compose — `composite: 'add'` (WAAPI) / `animation-composition: add` (CSS) — or,
   if you own the keyframes, bake the static transform into every keyframe's
   `from`/`to` (how `tree-row-in` keeps its `scaleX(-1)` instead of matrix-morphing
   through a horizontal flip). Replacing it renders the element backwards.
3. **Depending on rAF/paint order for a FLIP baseline** → snaps open under
   StrictMode / dev double-invoke. Keyframe both endpoints so WAAPI supplies the
   start value itself.
4. **Replaying entrances on mount / switch / reload.** Gate every entrance on a
   real arrival (`noAnim` / fresh-key set / per-arrival nonce). This is the
   default bug, not the edge case.
5. **`height: 0` leaving a border-box sliver.** Collapse padding + border on the
   same curve, and check no higher-specificity rule out-ranks your exit padding.
   And if the box is a **flex item**, take it out of the flex flow first: an
   interpolated `auto → 0` height is indefinite, so `flex-basis: auto` sizes it
   from its content until the very last frame and the collapse snaps (§5.2b).
6. **Asymmetric (emphasized) curves on a transition that drives sibling
   layout.** Use `ease-in-out` when a collapse/grow reflows other rows, so their
   edge doesn't jump at one end.
7. **Splitting one continuous motion into ease-in + ease-out halves** → a
   zero-velocity stall at the seam. One curve across all keyframes.
8. **Fading the colour of a control the user just clicked** → it looks
   de-emphasized for a beat. Transition the indicator, snap the active state.
9. **Opacity on a scrim/wrapper fades its children too** — an ancestor's opacity
   multiplies through the whole subtree. Animate `background-color` (this
   element's own layer) when a box inside must stay opaque as the backdrop darkens.
10. **Remounting the element you're trying to crossfade** → the transition snaps.
    Keep it the same element type across states (swap contents, not the node), and
    guard bubbled child `animationend` with `e.currentTarget === e.target`.
11. **Not honouring `prefers-reduced-motion`** in either CSS or JS.
