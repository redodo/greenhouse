# Spike: request counts on a project item

What it would look like if a nav-rail project carried its request counts, and
where those counts could go. Explored as a widget rather than as a change to the
app: the whole question is whether numbers *fit* on a 52px item inside a 64px
strip (`styles.css` `.rail-item` / `.nav-rail`), and that is a looking question.

The widget is `app/scripts/widget-project-counts.ts`, built by
`scripts/build-widget-project-counts.sh` and captured at the size a
widget frame gives it by `scripts/screenshot-project-counts-widget.sh`
(`?on=attn,active&v=ring` narrows the buckets and picks the blow-up, so a
particular state can be captured). Nothing in `app/src/` changed.

## The buckets

The five are the sidebar's own sections (`App.tsx`'s `GROUPS`) — Draft, Needs
you, In progress, Done, Abandoned — and each count wears that section's dominant
lifecycle dot (`--dot-draft` / `--dot-review` / `--dot-working` / `--dot-merged`
/ `--dot-abandoned`). That mapping is the reason a count means anything: it is
the number of rows you would see under that header if you switched to the
project. The sketch's own five (Draft / Working / Ready for review / Done /
Abandoned) split "Needs you" by lifecycle instead; the sidebar's split is the one
already on screen.

The reference project throughout is this repo: 231 requests across the five
buckets, near its real 259. That single number, Done = 215, is what most of the
options break on.

## The nine placements

| Option | Reads a number | Costs layout | Notes |
| --- | --- | --- | --- |
| Right column (the sketch) | yes, all five | +26px per item | disc comes off the rail's centre line; digits at 7.5px |
| Left column | yes, all five | +26px per item | worse than right: counts land before the disc, and the drag lift already grows rightwards |
| Top row | yes | +20px, moves the disc | 52px holds ~3 chips with digits, so five wrap |
| Bottom row | yes | +20px | doesn't move the disc; doubles the item's text block |
| Ring | no | none | arcs around the disc; Done swamps it unless Done is off |
| Corner badge | one number | none | legible at a real size; no breakdown |
| Spectrum bar | no | +5px | scans well down a column; reads as a progress bar |
| Section headers | yes | none | not on the rail at all — the numbers go where the requests are, but only for the selected project |
| Total + hover | on demand | none | keeps the rail's geometry; nothing to scan at rest |

## What the toggles show

Switching buckets off is not just a preference — it is what makes the whole idea
work. With all five on, every option is either illegible (five 7.5px numbers) or
dominated by Done (ring, bar, badge). With **Needs you + In progress** on, the
rail stays exactly as tall as it is today, every count is a single digit, and the
proportional options start saying something. So the interesting question isn't
the placement, it's which buckets are worth a permanent mark: "how much is
waiting on me here" is a rail-sized fact, "how much has this project ever
finished" is not.

## Open decisions

- **Which buckets, and is it configurable?** A fixed pair (Needs you, In
  progress) needs no setting. Letting the human choose is a new preference — and
  if it were ever per project rather than per install, a new project-config
  surface, which `design/asking-first.md` says is not the agent's call.
- **Zero-state.** Should a project with nothing waiting show a `0`, a dimmed
  chip, or nothing at all? The widget shows nothing, which is why the near-empty
  project reads calmer than the busy one.
- **Where the numbers come from.** The renderer already has every task in
  `tasks` and buckets them with `GROUPS` for the selected project; counting all
  projects is the same reduce over the same map (`workingProjects` /
  `unreadCounts` in `App.tsx` are the existing shape of it), so no new
  orchestrator command or column is needed.

## Settled in review

The corner badge, carrying **the unread count** rather than any of the five
buckets — the one number that is about the human's own attention, and the only
one whose "0" means "nothing here for you". It landed as `.rail-badge` in
`styles.css` with `App.tsx`'s `unreadCounts`, replacing the `unreadProjects` set
that fed the bold label; the bold label stays exactly as it was.

Five details the review settled with it:

- **Equal 4px insets**, top and right, so the badge sits in the corner of the
  `.rail-item` box. It overlaps the avatar's top-right by a couple of px at that
  offset, which is what the badge's ring is for.
- **The ring follows the item's fill** (`--nav-rail`, `--rail-hover`,
  `--rail-active`), not a fixed colour — otherwise the selected project's badge
  wears a dark halo. The selected fill is a token precisely so the ring and the
  item can't drift apart.
- **On every project, selected included.** Selecting a project doesn't read its
  requests, so a count that vanished on selection would hide something still
  true. That is deliberately unlike the bold label, which is redundant on the
  selected project rather than merely quieter.
- **A raised neutral, not the accent**, at 11px with 6px digits, over a selected
  item that moved from `--panel2` to `--surface-hover` — dialled in review with
  a second widget, `app/scripts/widget-badge-style.ts`, which carries every one
  of those declarations as a control and prints the CSS back.
- **The selected project's badge takes the accent**, since a neutral pill on the
  selected item's own lighter fill is two neighbouring steps of one ramp. It
  lines up with the accent disc it overlaps, and the ring — the item's fill —
  is what keeps the two apart. Picked from the four the widget's last row offers
  (accent, a lifted neutral, the rail colour, inverted).

The other eight placements stay in the first widget as the record of what was
compared, and the "which buckets earn a permanent mark" question above is now
moot: the answer was a bucket the spike didn't have.

## Amended in use: the badge counts running requests

Living with the badge showed that its colour said something its number did not.
On the selected project the badge takes the accent, which is the same colour as
the avatar's working loader right beside it, so the number read as "this many
requests are running here" while it was really counting unread ones.

The number now says what its colour already said: how many of the project's
requests an agent is working on right now, `runningCounts` in `App.tsx` (the same
running-and-not-paused test the avatar loader and the per-row spinner use). It
shows **from two upwards**, because at one the loader already says everything a
"1" would, and a badge that appears only when there is more than one thing to
count keeps the rail quiet for the common case.

The unread signal keeps the bold `.rail-label` on an unselected project, which is
what it was before the badge existed, and `unreadProjects` is a set again.

*Since amended:* the rail became a compact icon strip with no project labels,
which removed the bold-label unread mark. Its replacement is a 4px dot on the
left edge of the project's icon (`.rail-unread`), drawn on any project that
holds an unread request. Positions out in the 8px gutter beside
the item were tried first and read as a mark on the rail rather than on the
project. It keeps the bold label's colour, `--text` rather than the accent. It
does not keep the bold label's other property, of being withheld on the selected
project: that was asked for back, because the request list beside the rail
scrolls and filters, so a bold title can be out of view while the icon is not.
The dot and the selection stripe are drawn at the same time and share no pixels,
the stripe being out in the gutter. The badge remains, and both marks are
captured with the rest by `app/scripts/screenshot-rail-markers.sh`. Where the
badge has `app/scripts/widget-badge-style.ts` for trying another set of values
on, the dot has `app/scripts/widget-unread-dot.ts`: the strip with a slider for
the distance between the dot and the icon and one for its diameter.
