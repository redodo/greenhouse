# Why dragging a side sheet's width was slow

A reviewer dragging a side sheet's left edge (`app/src/renderer/src/sheets.tsx`'s
`useSheetWidth`) got a drag that crawled — and it looked like it shouldn't,
because nothing re-renders: no React state changes, the sheets aren't rebuilt,
the handler writes one value per `mousemove` and CSS does the rest. That reading
was right. The cost wasn't rendering; it was *where* the one value was written.

## The mechanism

The width was written as `--sheet-w` on `document.documentElement`:

```js
document.documentElement.style.setProperty('--sheet-w', `${w}px`);
```

A CSS custom property is **inherited**. Setting one on the root marks the
computed style of *every node in the document* dirty, so Chromium recalculates
the whole tree — including the entire review diff sitting behind the scrim, which
is not changing size and is by far the biggest thing on the page — once per
`mousemove`, to resize one `position: fixed` panel.

The fix is to say the same thing somewhere nothing inherits from: an inline
`width` on the `.sheet-panel` elements themselves (there are only ever a handful
— the stack's trail, or the check sheet). Style invalidation then stops at the
panel, and the drag costs one layout of the sheet, which is the work the reviewer
actually asked for.

## Measurements

`app/scripts/bench-sheet-resize.sh` — a harness that mounts the **real**
`SheetStack` → `FileSheet` → `CodeView` on a ~2000-line file over a synthetic
review-sized diff (92.6k DOM nodes total), loads the real stylesheet, and drags
the real `.sheet-resizer` through the production handler with one `mousemove` per
frame: 32 frames, 800px → 460px → 800px. Chromium's own `Performance.getMetrics`
counters, deltas over the drag:

| phase | ms/frame (avg) | recalc style | layout | total task |
| --- | --- | --- | --- | --- |
| `old` — `--sheet-w` on `<html>` | 189.4 | 5.07s | 0.57s | 6.23s |
| `scrim-var` — `--sheet-w` on the scrim | 84.1 | 1.63s | 0.59s | 2.77s |
| `new` — inline width on the panels | **41.7** | **0.30s** | 0.57s | 1.34s |

(One run; frame times move a few ms between runs, the ratios don't.)

So: **4.5× faster per frame**, with style recalc — 163ms of the old 189ms per
frame — essentially gone. What's left is the sheet's own layout (~18ms/frame for
a 2000-line file), which is the real work of re-flowing the code at a new width.

Run it yourself with `bash app/scripts/bench-sheet-resize.sh old scrim-var new`,
or feel it with `bash app/scripts/bench-sheet-resize.sh --serve 30000` (the page
has a checkbox that puts the width back on the document root).

## What was ruled out

- **Scoping the property to the scrim instead of the root** (`scrim-var` above)
  is the tempting half-measure: it keeps the CSS declarative and does help
  (189 → 84ms). It still isn't right, though, because the sheets' own subtrees
  are most of the nodes that matter — a sheet showing a whole file is tens of
  thousands of them — and they all get recalculated to change one box's width.
- **`table-layout: fixed` on the sheet's code table**, to cut the remaining
  layout: measured *worse*, 89ms/frame vs 41ms (and it would break horizontal
  overflow for long lines, which `.codebase-lines` relies on).
- **`content-visibility: auto` on the code rows**, so off-screen lines don't lay
  out: 35.4 vs 37.3ms/frame, i.e. noise — Chromium doesn't skip table rows this
  way. Virtualizing that table is a real (separate) piece of work; it isn't what
  made the drag slow.
- **rAF-coalescing the `mousemove` handler** (what `TaskDetail.tsx`'s scroll
  effect needed): not needed here once the write is cheap. Several writes in one
  frame still produce one recalc and one layout, and each write now dirties a
  handful of nodes.
