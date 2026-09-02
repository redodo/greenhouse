# Request header: layout options for the scrolled state

The request detail header (`app/src/renderer/src/RequestDetail.tsx`, morph in
`app/src/renderer/src/sticky-head.ts`, shared with the pull-request page) shows
three things above the tab strip: the title, a row of properties (Pause, the
lifecycle badge, the id, base, tip, model, effort, account, context) and the
actions (Terminal, Live Revision, Abandon with Delete behind its caret). At
rest the title has a row of its own and the properties and actions sit on the
row below it. Over the first 120px of scroll the title shrinks from 22px to
15px and the property row is lifted out of the flow and slid up beside it, so
the compact header is one row plus the tabs.

This note records why that compact row overflows, what other tools do with
the same three things, and five layouts to choose between. The layouts can be
looked at, scrubbed and measured in the options widget:

```sh
cd app && bash scripts/build-widget-header-options.sh /tmp/header-options.html
```

The widget draws a mock of the header rather than mounting the real one,
because the options change the markup the real one is made of. Its "Today"
option ports `sticky-head.ts`'s `measure()` and `apply()` as they are, so its
overflow is the shipped behaviour.

## 1. The overflow, measured

Measured on the real `RequestDetail` mounted alone in a `.detail` scroller
(the account-visibility harness with a WORKING request that has every badge:
tip, a second account, two context directories), title of 95 characters, blue
theme, dark mode:

| pane width | at rest, past the edge | scrolled 120px, past the edge | compact row width |
| ---------: | ---------------------: | ----------------------------: | ----------------: |
|     1100px |                    0px |                         521px |            1614px |
|      760px |                   89px |                         861px |            1614px |

Two symptoms, with one cause each:

**Scrolled, the row leaves the pane.** `measure()` in `sticky-head.ts` reads
the compact endpoint of the subhead from a row laid out under
`.flip-measuring`, where the title is `white-space: nowrap`. A 95-character
title at 15px is 760px wide, so the subhead's compact `left` is measured at
782px whatever the pane's width, and `apply()` slides the subhead to that
`left` with its right edge pinned at the head's padding. Nothing in the row
can give: the action cluster is `flex-shrink: 0`, the badges have their
min-content width, the subhead itself has `min-width: 0` but its children do
not. So the row starts wherever the unwrapped title ends and runs on from
there. At 1100px every action button sits past the pane's right edge (the
Abandon button's box measured at x=1541..1631 against a pane ending at 1116),
and the `.detail` scroller, which is `overflow-y: auto` and therefore
`overflow-x: auto` too, grows a horizontal scrollbar.

**At rest, every badge breaks in two.** The same row at rest is a flex row
with no wrapping. Once it is fuller than the pane, the `.base` spans shrink
to their min-content width, which puts `base:` on one line and `main` on the
next inside each badge, while the action cluster (which cannot shrink) is
pushed past the edge. This one is independent of the scroll morph and has a
one-line fix that every option below includes: let the row wrap whole badges
(`flex-wrap: wrap` on the row, `white-space: nowrap` on a badge).

## 2. What other tools do

Every tool with a persistent header solves the same problem with the same
three moves, in different combinations.

| tool | what stays pinned when scrolled | the title | the properties | the actions |
| --- | --- | --- | --- | --- |
| GitHub pull request | a compact bar plus the tab strip | cut to one line with an ellipsis, state badge at its left | one small line under the title ("wants to merge N commits into base from head") | not in the bar |
| Slack channel | one fixed row, never changes | ellipsized | the topic, ellipsized; the rest behind a click on the name | icon cluster, folded into ⋮ when narrow |
| Discord channel | one fixed row, never changes | as is | the topic, ellipsized, click to expand | icon cluster, folded into a more menu when narrow |
| VS Code editor | tabs, breadcrumbs, the editor toolbar | breadcrumb segments ellipsize | none in the header | icon toolbar with a ... overflow menu |
| Linear, Jira issue | a breadcrumb bar | in the body, scrolls away | a properties column beside the body | in the bar, icons |
| Notion page | a breadcrumb bar that names the page once its title scrolls off | ellipsized in the bar | in the body, scroll away | in the bar |
| Material 3 large top app bar, iOS large titles | the app bar | collapses from large into the bar, one line | none in the bar | up to three icons plus an overflow menu |

Three rules fall out of that table. The compact title is always one line with
an ellipsis; nothing lets it wrap or run. The properties never sit beside the
title in the compact form: they scroll away, shrink to one small line, or go
behind a hover or a click. The actions survive as icons, and fold into one
overflow button when the row is too narrow for icons.

## 3. The options

All five share the compact title row: the lifecycle badge at the left, the
title on one line with an ellipsis and the full title in its tooltip, and the
actions as icon buttons (Pause, Terminal, Live Revision, then the Abandon
split button), folding into one ⋯ button when even that does not fit. They
differ in what happens to the properties, and in how the two states are
joined. Heights are the widget's, at an 800px pane with the long title and
all six properties; the shipped header measures 173px at rest and 96px
compact there.

### A. Truncate (GitHub's sticky pull-request bar)

The compact form is two lines above the tabs: the title row, then every
property on one muted 11.5px line that ellipsizes as a whole. Nothing is
hidden and nothing can overflow, because both lines are allowed to shrink.
Compact height 92px. The badge and the actions fly from the property row to
the title row; the properties shrink in place into the line.

Costs one more line than the others, which is about the height the shipped
compact row already spends. To build: `.flip-measuring` becomes a two-row
layout, and `measure()` records an endpoint per moving part (badge, actions,
property line) instead of one for the whole subhead.

### B. Collapse (Material 3 large top app bar, iOS large titles)

Only the title collapses into the bar, with the badge at its left and the
icons at its right; the property row fades out where it is and its height
goes with it. Compact height 72px, the shortest of the five. The properties
are one hover away while scrolled: the badge lists them in a popover (the
same portaled popover the context badge already uses).

The least in the bar, which is also its cost: nothing about base, model or
effort is visible while reading. To build: the same per-part endpoints as A,
with the property row fading rather than moving.

### C. Bar appears (GitHub pull request page, Notion)

No morph at all. The big title and the property row are ordinary content at
the top of the pane, which lets the row wrap whole badges freely. The tab
strip pins on its own, and the moment it does a fixed 44px bar with the
badge, the truncated title and the icons slides in above it over about
200ms. Compact height 81px.

Two clearly different states and the least code: `useStickyHead` would stop
measuring anything and keep only the `--head-h` publishing that the review's
other sticky layers offset themselves by, plus a threshold class. `.detail-head`
moves out of `.detail-sticky`, and the bar is a new element in it above
`.req-tabs`. Gives up the scroll-scrubbed motion, which was asked for
deliberately (the July request for a scroll-driven FLIP of this header).

### D. Overflow chip (VS Code toolbar overflow, Discord's channel topic)

Keeps today's single compact row and its scroll-scrubbed flight, but what
flies up is bounded: the badge, the title cut to one line, one chip naming
the usual properties (`main · opus · high`, plus `+3` when tip, account or
context are set) and the icons. The chip and the title both shrink, so the
row fits any pane; hovering the chip lists every property. Compact height
72px.

To build: a chip with a portaled popover, `min-width` and ellipsis on the
title in the compact layout, and per-part endpoints so the property group
flies into the chip while the badge and the actions fly to their own places.

### E. Priority+ (responsive toolbars)

Today's row and flight, made to fit: the title keeps at least 40% of the row
and ellipsizes, then as many property badges as fit stay in their shipped
`label: value` form, the rest fold into a `+N` chip with the same popover,
and after that the actions fold into ⋯. A wide pane shows everything as
today; at 800px with the long title only `base: main` stays out, and at
560px every property is behind `+6`. Compact height 72px.

The most adaptive and the most code: a fit loop in `measure()` that hides
badges from the right until the compact row no longer overflows, re-run on
every width change (the ResizeObserver `useStickyHead` already keeps is the
trigger).

## 4. Comparison

| | properties while scrolled | compact height | keeps the scrubbed morph | build cost |
| --- | --- | ---: | --- | --- |
| Today | all, but past the pane edge | 96px | yes | none |
| A. Truncate | all, on one clipped line | 92px | yes | medium |
| B. Collapse | none; badge hover lists them | 72px | yes | medium |
| C. Bar appears | none; badge hover lists them | 81px | no | low |
| D. Overflow chip | three named in a chip; hover lists all | 72px | yes | medium |
| E. Priority+ | as many as fit; hover lists the rest | 72px | yes | high |

## 5. Recommendation

D. It keeps the flight this header was given on purpose, it fits every pane
because the two things in the row that can shrink (the title and the chip)
are the two that hold text, and it keeps the three properties a reviewer
glances at most in view with the rest one hover away. If, having used it,
every property turns out to be wanted while scrolled, A is the same
mechanism with a line instead of a chip. C is the one to pick if the morph is
worth less than the code it costs.

Whichever is chosen, two things come with it: the at-rest row wraps whole
badges instead of breaking each badge in two, and the pull-request page's
header (`PrDetail.tsx`) inherits the same compact form through
`useStickyHead`.

## 6. Outcome

D was chosen and is built on the branch this note was written on. Two
details differ from the widget's drawing of it. The lifecycle badge stays in
the row that flies, between Pause and the chip, instead of moving to the
title's left, so the header keeps one moving block and `sticky-head.ts` one
pair of endpoints. And the actions do not fold into a ⋯ menu: the compact row
fits any pane wider than about 470px, which is narrower than the tab strip
under it. The at-rest row now wraps whole badges, and the pull-request page's
header has the same chip, naming its base and head.
