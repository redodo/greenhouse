---
name: excalidraw
description: Author a valid `.excalidraw` scene file by hand (no library, offline) — element types, required fields, colors, fonts, labelled shapes, bound arrows — validate it before sharing, and read a human's edit back without drowning in JSON. Use whenever you are asked for an Excalidraw drawing/diagram, or when you want to hand a human a picture they can edit and draw back at you.
---

# Writing `.excalidraw` scenes by hand

A `.excalidraw` file is plain JSON. You write it with `Write` and read a
human's edit back with `Read` — **nothing is installed in this container and
nothing needs to be**. There is no `npx excalidraw`, no headless browser step,
and no network round trip needed to get it right: this file is the reference
that saves you from discovering the schema by trial and error.

**A mistake in a scene is never reported to you.** The file is ordinary JSON, so
a wrong field name, an unknown element type or a half-written binding still
parses, opens and saves without complaint — it only shows up at render time, as
a shape that came out wrong or isn't there at all, by which point the human is
the one looking at it. Read the type list in "Elements" before you write your
first element, and run the validator before you hand a scene over:

```sh
python3 /opt/agent-skills/excalidraw/validate.py /tmp/system.excalidraw
```

It is dependency-free and offline, and it is the only error channel this format
has — details in "Validate before you share it" below.

## When a drawing is the right answer

- **The human asked for one** → that settles it; skip the rest of this section.
- **You are explaining something already decided** → write an **SVG** and attach
  it as an image. Not this skill.
- **You want the human to change the picture** — a system design you are working
  out together, where their answer is "no, this box goes *here*" → an
  `.excalidraw` scene, linked as a plain Markdown link at its absolute container
  path: `[system.excalidraw](/tmp/system.excalidraw)`. It opens in a real editor
  in the review and whatever they redraw comes back to you as a file attachment
  on their next message.

The link must point at a **file that already exists** at an **absolute path**
when you make the tool call — write it first, then reference it. (Referencing
`/tmp/x.excalidraw` before writing it fails the call with
`attachment error: drawing not found`.)

## The loop, end to end

A drawing is a conversation, not a deliverable — expect several rounds. Each one
is the same six steps, and each section below covers one of them:

1. **Write** the scene JSON ("The file wrapper", "Elements").
2. **Check** it — `validate.py`. The format reports nothing itself.
3. **Share** it: link the absolute path in your reply. The orchestrator copies
   the file out of your container; the human gets a chip they can click open.
4. **They redraw it** and send it back. It lands in your clone next turn, at
   `.agent/review-attachments/<turn>-<n>-<name>.excalidraw`.
5. **Read the change, not the file** — `--diff` against the copy you sent
   ("Reading back the human's edit"). It comes back fully serialized and is too
   big to read whole past ~50 elements.
6. **Edit in place** and go back to 2 ("Updating a scene without wrecking it").
   Never rebuild the scene from its summary — that silently drops their styling.

Keep the copy you sent them. Step 5 is much cheaper with something to diff
against, and it's the only way to see what they actually changed.

The format never changes across that loop — only how *filled in* the file is.
You may leave fields out; the human's save writes them all back, because
Excalidraw's serializer has no other mode. That is not a second format to learn,
and it is not what decides how you work: what decides that is **whether a file
already exists**. Step 1 authors one, step 6 edits one, and step 6 is the same
job whatever shape the file arrived in.

## The file wrapper

```json
{
  "type": "excalidraw",
  "version": 2,
  "source": "https://excalidraw.com",
  "elements": [],
  "appState": { "viewBackgroundColor": "#ffffff", "gridSize": null },
  "files": {}
}
```

`type` and `version` are exactly those literals. `elements` is a flat array —
z-order *is* array order, so put backgrounds first and labels last. `files` is
for embedded bitmaps; leave it `{}`.

## Elements

`type` must be one of these strings. Anything else is dropped without warning:

| `type` | what it is | notes |
| --- | --- | --- |
| `rectangle` | box | **not** `rect`, `box`, `square` |
| `ellipse` | ellipse/circle | **not** `circle`, `oval` |
| `diamond` | decision rhombus | **not** `rhombus` |
| `arrow` | arrow | binds to shapes; see below |
| `line` | unarrowed polyline | same fields as `arrow` |
| `text` | text | standalone, or bound into a shape |
| `freedraw` | pen stroke | `points` + `pressures` |
| `image` | embedded bitmap | needs a `files` entry |
| `frame` | named frame | groups a region visually |
| `magicframe` | AI frame | you won't need this |
| `iframe` / `embeddable` | embedded web content | you won't need these |

There is no `group` element — grouping is the `groupIds` field (below). There is
no `label` element — a label is a `text` element with `containerId`.

### Fields every element has

Only `type`, `x`, `y`, `width`, `height` and `id` really matter; the importer
fills sensible defaults for the rest, so a terse element is fine and *correct*.
Write them anyway when you care about the value:

| field | default if omitted | |
| --- | --- | --- |
| `id` | random | must be unique; needed for any binding |
| `x`, `y`, `width`, `height` | `0` | top-left origin, y grows **downward** |
| `strokeColor` | `#1e1e1e` | outline / text color |
| `backgroundColor` | `transparent` | fill color |
| `fillStyle` | `solid` | `hachure` \| `cross-hatch` \| `solid` \| `zigzag` |
| `strokeWidth` | `2` | `1` thin, `2` bold, `4` extra bold |
| `strokeStyle` | `solid` | `solid` \| `dashed` \| `dotted` |
| `roughness` | `1` | `0` architect (clean), `1` artist, `2` cartoonist |
| `roundness` | `null` | `null` = sharp corners; `{"type": 3}` = rounded box; see below |
| `opacity` | `100` | 0–100 |
| `angle` | `0` | radians |
| `groupIds` | `[]` | shared string ⇒ selected/moved together |
| `frameId` | `null` | id of a `frame` element |
| `boundElements` | `[]` | `[{"type":"text"\|"arrow","id":"…"}]` |
| `seed` | `1` | roughjs randomness; vary it per element or every hand-drawn shape wobbles identically |
| `version`, `versionNonce`, `updated`, `index`, `isDeleted`, `link`, `locked` | sane | omit them |

`roundness` values: `{"type": 3}` (adaptive radius) for `rectangle`/`diamond`/
`image`, `{"type": 2}` (proportional) for `line`/`arrow`. `null` gives sharp
corners and **straight arrow segments** — prefer `null` on multi-segment arrows,
whose curve smoothing otherwise balloons into wide loops.

### How little you can actually write

Less than it looks. `{"type": "rectangle", "x": 40, "y": 40, "width": 200,
"height": 80}` is a complete, valid element — the loader expands it to the full
26-field object on the way in. An `arrow` needs only `type`, `x`, `y` and
`points`. So write the fields that carry your intent and skip the rest: there is
no conversion step to run and no boilerplate to copy.

Three things a thinned-out scene must still spell out, because no default can
guess them:

- **Text size.** `width`, `height` and `fontSize` do **not** default to fitting
  the string — they default to `0`, and a 0×0 text element loads without
  complaint and draws nothing at all. Size every `text` yourself (`width ≈ 0.6 ×
  fontSize × longest-line-length`, `height ≈ 1.25 × fontSize × line-count`).
- **Labels.** A `label` key on a shape is **not** a thing the file format has —
  it is silently ignored and the shape opens with no text on it. A label is
  always the container/`text` pair with `containerId` + `boundElements`, both
  sides.
- **Arrow geometry.** An arrow needs real `points`. Writing `start`/`end`
  element references instead makes the loader **throw**, and the scene doesn't
  open at all.

(Those two keys come from `convertToExcalidrawElements`, a *function* in the
Excalidraw npm package that expands a terse skeleton into elements. It is not a
file format — nothing reads it off disk, so don't write one.)

And three you should **not** write, even though a file the human saved has them:
`index`, `versionNonce` and `updated` are the loader's own bookkeeping. Omitting
them is safe — `index` (z-order) is derived from array order, and duplicates are
repaired. Inventing one is not: `index` is a fractional-index key with its own
validity rule, and a made-up value like `"zz"` doesn't degrade, it throws
`invalid order key` and the whole scene fails to open. Same for `seed`, which is
only a roughjs sketch seed: any integer is fine, so pick one rather than copying
someone else's.

There is only **one** file format here, and this is it — a field you leave out
isn't a different, terser format, it is the same format with a default. That
matters when the human's edit comes back: it arrives with every field filled in,
not converted into anything, so you keep editing the same document. See "Reading
back the human's edit" for handling its size, and "Updating a scene" for the one
rule that does change once a file exists.

### `text`

```json
{
  "type": "text", "id": "t1", "x": 40, "y": 40, "width": 160, "height": 25,
  "text": "Ingest worker", "originalText": "Ingest worker",
  "fontSize": 20, "fontFamily": 5,
  "textAlign": "left", "verticalAlign": "top",
  "containerId": null, "autoResize": true
}
```

- `fontFamily` is a **number**: `5` Excalifont (the hand-drawn default), `6`
  Nunito, `8` Comic Shanns, `1` Virgil (legacy hand-drawn), `2` Helvetica,
  `3` Cascadia (mono), `7` Lilita One, `9` Liberation Sans.
- `fontSize`: 16 small, 20 medium (default), 28 large, 36 x-large.
- `textAlign`: `left` \| `center` \| `right`. `verticalAlign`: `top` \|
  `middle` \| `bottom`.
- Set `originalText` to the same string as `text`, and omit `lineHeight` — the
  importer derives it from the font.
- Size it yourself: `width ≈ 0.6 × fontSize × longest-line-length`,
  `height ≈ 1.25 × fontSize × line-count`. Being a little off is cosmetic.

### A labelled shape (container + bound text)

This is how you put text *inside* a box — two elements pointing at each other:

```json
{ "type": "rectangle", "id": "box1", "x": 100, "y": 100, "width": 220, "height": 80,
  "strokeColor": "#1971c2", "backgroundColor": "#a5d8ff", "fillStyle": "solid",
  "roundness": {"type": 3}, "seed": 101,
  "boundElements": [{"type": "text", "id": "box1-label"}] }

{ "type": "text", "id": "box1-label", "containerId": "box1",
  "x": 105, "y": 128, "width": 210, "height": 25,
  "text": "Orchestrator", "originalText": "Orchestrator",
  "fontSize": 20, "fontFamily": 5,
  "textAlign": "center", "verticalAlign": "middle" }
```

The container's `boundElements` **and** the text's `containerId` must both be
set — one without the other and the label floats loose or vanishes.

**Position the label yourself.** Excalidraw lays bound text out for you while
you type or drag *in the editor*, but not when a scene is loaded from a file: it
renders at exactly the coordinates in the JSON. A label is centred only if you
centred it, and one whose coordinates don't match its container renders stranded
where you left it. So:

```
text.x = container.x + (container.width  − text.width)  / 2
text.y = container.y + (container.height − text.height) / 2
```

`textAlign: "center"` centres the glyphs *within the text element's own box* —
it does nothing about where that box sits, which is why both are needed. Move a
container and you must move its label by the same delta. `validate.py` checks
this and prints the corrected `x`/`y`.

Its `width` matters too, because that's what the text wraps at. Usable width is
`container.width - 10` for a rectangle, `container.width / 2 - 20` for a
diamond, and `container.width × 0.707 - 20` for an ellipse — make the shape big
enough for the words rather than letting them wrap into it.

### An arrow bound between two shapes

```json
{ "type": "arrow", "id": "a1",
  "x": 320, "y": 140, "width": 120, "height": 0,
  "points": [[0, 0], [120, 0]],
  "roundness": null, "seed": 202,
  "startArrowhead": null, "endArrowhead": "arrow",
  "startBinding": {"elementId": "box1", "focus": 0, "gap": 8},
  "endBinding":   {"elementId": "box2", "focus": 0, "gap": 8} }
```

- `points` is relative to the element's own `x`/`y` and **must start at
  `[0, 0]`**. `width`/`height` must equal the points' bounding box, or the arrow
  renders in the wrong place.
- An arrow is anchored at the point it *starts from*, so one that goes right to
  left runs to a **negative** offset — `x: 640, points: [[0,0],[-260,0]]`, not a
  positive delta from the left-hand end. (`width`/`height` stay positive: they
  are the bounding box, so `260`.) Reversing the points array instead is the
  easy mistake; it puts the arrowhead at the wrong end and fails the `[0, 0]`
  rule.
- Multi-segment routing is just more points: `[[0,0],[0,60],[200,60],[200,120]]`
  with `roundness: null` gives clean right angles.
- A binding also needs the *other* end recorded on the shape:
  add `{"type": "arrow", "id": "a1"}` to **both** `box1` and `box2`'s
  `boundElements`. Then the human dragging a box drags the arrow with it — which
  is the entire point of handing them an editable scene.
- `focus` (-1…1) is where on the shape it attaches (0 = centre), `gap` the pixel
  standoff. `startArrowhead`/`endArrowhead`: `null`, `arrow`, `triangle`,
  `triangle_outline`, `bar`, `dot`, `circle`, `circle_outline`, `diamond`,
  `diamond_outline`, `crowfoot_one`, `crowfoot_many`, `crowfoot_one_or_many`.
- To **label an arrow**, bind a `text` to it exactly as for a shape
  (`containerId` on the text, `boundElements` on the arrow).

## Colors

Use Excalidraw's own palette — a scene in these colors looks native, and the
human editing it finds the same swatches in the picker. Stroke and fill are
picked from the same hue at different weights:

| hue | fill (light, weight 200) | stroke (dark, weight 800) |
| --- | --- | --- |
| gray | `#e9ecef` | `#343a40` |
| red | `#ffc9c9` | `#e03131` |
| pink | `#fcc2d7` | `#c2255c` |
| grape | `#eebefa` | `#9c36b5` |
| violet | `#d0bfff` | `#6741d9` |
| blue | `#a5d8ff` | `#1971c2` |
| cyan | `#99e9f2` | `#0c8599` |
| teal | `#96f2d7` | `#099268` |
| green | `#b2f2bb` | `#2f9e44` |
| yellow | `#ffec99` | `#f08c00` |
| orange | `#ffd8a8` | `#e8590c` |
| bronze | `#eaddd7` | `#846358` |

Neutrals: `#1e1e1e` (default stroke — "black"), `#ffffff`, `transparent`.
Canvas backgrounds: `#ffffff`, `#f8f9fa`, `#f5faff`, `#fffce8`, `#fdf8f6`.

Never encode meaning with color alone — pair it with a second channel (shape,
`strokeStyle: "dashed"`, an icon, a text label), and put a small legend in the
scene if you use more than three categories.

## Layout that comes out readable

- Pick one flow direction (top→bottom or left→right) and keep it.
- Grid the geometry: a fixed column x and a fixed row pitch (e.g. `x = 80 +
  col*300`, `y = 80 + row*160`) beats hand-placed coordinates and makes the
  scene easy to regenerate.
- Leave ≥60px between shapes so arrows have room; route around boxes rather
  than through them.
- Generate the scene from a small node/edge model in a script (Python or Node)
  rather than typing 200 elements — then a layout tweak is a one-line change,
  not a rewrite. Keep the generator out of the commit unless the diagram is
  meant to be regenerated.
- One question per diagram. Don't mix abstraction levels (no function names in
  a diagram of services).

## Validate before you share it

```sh
python3 /opt/agent-skills/excalidraw/validate.py /tmp/system.excalidraw
```

It checks exactly the mistakes that are invisible otherwise: unknown element
types, duplicate or dangling ids, one-sided container/label and arrow bindings,
`points` not starting at `[0,0]` or disagreeing with `width`/`height`, bad enum
values, and labels too wide for their container. It prints `OK` or a list of
`error:`/`warn:` lines; fix every `error:` before sharing.

Don't go looking for an upstream one: `@excalidraw/excalidraw` publishes no CLI
(no `bin`), no JSON Schema and no validator, and neither does any other package
on npm. The nearest thing is the library's own `restore()`, which is a function
inside a React/DOM bundle — reaching it means installing the package and driving
a headless browser, and it *repairs and drops* silently rather than reporting,
so you'd still be diffing element counts by hand to find out what went wrong.
Hence this script.

To *see* what you drew, you still need a renderer — but you rarely do: the
validator catches the structural mistakes, and the human is going to open the
real editor anyway. If you genuinely need a pixel check, remember the
attachment rule — share the `.excalidraw`, never a rasterization of it.

## Reading back the human's edit

Their redrawn scene arrives as a file attachment: a path under
`.agent/review-attachments/` in your clone, named in your turn's prompt.

**Don't `Read` it whole.** It comes back through Excalidraw's own serializer,
which writes every field of every element — about **865 bytes and 40 lines per
element**, whatever you sent in. That is 380 lines for a ten-box sketch, ~1,900
for fifty, ~7,600 for a two-hundred-element system diagram. `Read` gives you
2,000 lines by default, so anything past roughly **50 elements** comes back
truncated, and truncated JSON doesn't parse.

Ask for the shape instead — 12× smaller and the same information you actually
need:

```sh
# What is in the scene they sent back?
python3 /opt/agent-skills/excalidraw/validate.py --summary theirs.excalidraw

# What did they change about the one you sent?
python3 /opt/agent-skills/excalidraw/validate.py --diff mine.excalidraw theirs.excalidraw
```

`--summary` prints one line per element (type, id, position, size, its text,
what it binds to). `--diff` prints what actually differs between two scenes,
element by element — a nine-element round trip is 10 lines instead of 353. It
compares **every** field, not just the summarised ones, and normalizes the
loader's defaults first, so a terse scene you wrote compares cleanly against the
dense one that came back. Then `Read` with `offset`/`limit`, or `python3 -c`,
for the handful of elements you need the full JSON of.

Two ceilings worth knowing, both far out: the review's editor refuses to open a
drawing over 1 MB (~1,200 elements), and the copy-out of a drawing you share
caps at 15 MB.

## Updating a scene without wrecking it

The file itself is **not lossy** — a save/load/save round trip through
Excalidraw is byte-identical, and `--summary`/`--diff` only read, they never
write. What loses information is *you*: the summary is a view, not a
serialization, and everything it leaves out (colors, fill style, roundness,
seeds, `groupIds`, `frameId`, arrow routing, fonts, z-order) is real state the
human may have set.

So **edit in place — never re-author the scene from its summary.** Load the
JSON, change the elements you mean to change, write it back:

```python
import json
scene = json.load(open("theirs.excalidraw"))
els = {e["id"]: e for e in scene["elements"]}
dx, dy = 660, 200
for el in [els["box3"], *(els[b["id"]] for b in els["box3"]["boundElements"])]:
    el["x"] += dx          # a container's bound label does NOT follow it —
    el["y"] += dy          # shift both by the same delta
json.dump(scene, open("updated.excalidraw", "w"), indent=2)
```

Then prove you only changed what you meant to — this is what makes the
full-field comparison worth having:

```sh
python3 /opt/agent-skills/excalidraw/validate.py --diff theirs.excalidraw updated.excalidraw
python3 /opt/agent-skills/excalidraw/validate.py updated.excalidraw
```

A regenerated-from-summary scene shows up immediately as a wall of
`backgroundColor '#a5d8ff' → 'transparent'` / `roundness {'type': 3} → None`
lines. If you see those and didn't intend them, you rebuilt the scene instead of
editing it — start again from their file.
