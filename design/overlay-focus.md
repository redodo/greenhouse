# Overlays own the keyboard by holding the focus

Every click→expand surface in `app/` — enlarge an image, launch a live demo,
peek at a symbol, open a drawing, pin the shortkeys card — puts something *over*
the page that opened it. This is how each of them takes the keyboard while it's
up, why the answer is focus rather than a listener trick, and where each surface
stands after the review this document is the result of.

## The rule

**An overlay takes the focus when it opens, and its root is its keyboard root.**

Concretely: the element the whole overlay lives in — its backdrop — gets
`tabIndex={-1}`, is focused on open, and carries the `onKeyDown` that answers
Escape. Nothing spells that out by hand: **every overlay in the app renders the
same `Backdrop`** (`app/src/renderer/src/backdrop.tsx`), which owns the layer,
the `closing` class, the dismissing click and — through
`app/src/renderer/src/overlay-escape.ts` — the focus and the key:

```tsx
<Backdrop className="img-modal-backdrop" closing={closing} portal onEscape={requestClose} onDismiss={…}>
```

Every prop it takes is a behaviour. `onEscape` is what makes a backdrop a
keyboard root at all: given, it holds the focus and answers the press; withheld,
it's a plain scrim — a Shortkeys peek being held open by a chord, or the drawing
editor below. `onDismiss`/`dismissOn` say whether pressing the scrim dismisses
and on which press, `portal` covers a backdrop mounted inside a stacking context
that would cap its z-index, `closing` puts it into its exit.

What it looks like stays a class the caller names, because the five in the app
differ in ways the CSS already expresses: the dim (0.75 behind an image or a
demo, 0.55 behind a modal or a confirm, nothing at all behind a sheet — only the
stack's `.sheet-scrim` paints), where the panel sits, stacking order, and
enter/exit curves tuned to the motion of the thing they back. Props for that
would be a second, poorer spelling of styles.css.

Everything else follows from how the browser already routes a keydown: it is
dispatched at the focused element and bubbles up through its ancestors, so

- the overlay's root sees the press, and `stopPropagation()` there keeps it off
  the `window` listeners of every layer behind — no capture phase, no registry
  of who is on top;
- anything *deeper* still gets it first. A sheet's composer, an autocomplete
  dropdown, the revision picker inside a file sheet — each can answer Escape for
  itself and stop it, and the sheet behind never steps back;
- the same handler generalizes to any other chord. The gallery's ←/→ are the
  lightbox's while it is open, in the same place, for the same reason;
- focus goes back where it came from on close, so Escape out of a lightbox
  opened from a compose box returns the caret to that box — the *page's* focus
  as it was before the overlay existed, read on the first render, since by the
  time the effect runs a dialog's own autoFocus'd button may already hold it;
- stacked overlays fall back to each other. A confirm dialog inside a modal
  hands the focus to the modal behind it, not to `<body>`, so the next press is
  the modal's.

## Why not just a listener on the overlay's root, without the focus?

Because without focus the overlay is not on the event path at all. Measured, with
the lightbox open over a new request (`app/scripts/screenshot-escape-claim.sh`
prints this on every run):

```
composing      lightbox closed  discard dialog closed  focus: rich-input
enlarged       lightbox open    discard dialog closed  focus: img-modal-backdrop
after Escape   lightbox closed  discard dialog closed  focus: rich-input
after Escape 2 lightbox closed  discard dialog OPEN    focus: confirm-backdrop
after Escape 3 lightbox closed  discard dialog closed  focus: rich-input
window.close() called 0 times
```

Four presses, four layers, and the caret back in the compose box each time it is
handed over.

Before the focus was taken, the middle line read `focus: body`: the press
targeted `<body>`, and since these overlays are portaled to `document.body` as
*siblings* of the app root, a handler on the overlay's own root never ran. That
is what made one Escape close the enlarged image **and** trip the request's
Cancel behind it — every layer's `window` listener answering the same press.

Two things follow that are worth stating, because both were tried:

- `stopPropagation()` from one `window` listener does not stop another. Same
  target, same phase: they all run.
- Claiming the press on `document` in the capture phase *does* work, but it wins
  by being early rather than by being the right layer, and it can only ever be
  spelled for one key at a time. It survives in exactly one place, below.

## What the overlay does not answer

The root only stops the keys the overlay answers (Escape, the lightbox's
arrows). Every other key bubbles past it to the window, where the app's
page-level shortcuts listen, and those used to act: 'r' filed a request behind
a modal, j/k moved the selection that owns an open sheet stack (unmounting the
stack), 'd' flipped the diff behind a sheet. And scrolling never reaches the
keyboard root at all: a wheel, a touch drag, or a scroll key's default action
goes to the nearest scrollable ancestor, and a fixed-position backdrop mounted
inside a scrollable pane is still in that pane's scroll chain. Two pieces
close those routes:

- `overlay-escape.ts` exports **`overlayHoldsKeyboard()`**, true while its
  focus stack is non-empty. Every page-level bare-letter handler (App.tsx's
  r/c and j/k, the request tabs' h/l, the review's n/p/d/f and Ctrl/⌘-F, the
  Codebase tab's j/k, '/', Space and Ctrl/⌘-F, the PR list's j/k, the hold-`u`
  peek) returns early on it. Window-level chords stay live: Ctrl/⌘-W, and the
  Ctrl/⌘+/ shortkeys peek, which renders above every scrim. The overlays that
  hold no focus keep no entry in the stack and need none: the drawing editor
  and the activity sheet stop keys themselves in the capture phase, and a held
  peek is deliberately transparent.
- **`scroll-block.ts`** (`useBackdropScrollBlock`) prevents wheel, touchmove
  and the scroll keys on a backdrop, except inside the overlay's own scroller,
  in text fields, and for Space on a button. The backdrops mounted inside
  scrollers use it: the file-rail sheet, the activity sheet, confirm dialogs,
  and the two modals stacked on Project settings (whose card is itself a
  scroll container). `overscroll-behavior: contain` on the overlay's own
  scroller stops wheeling past its ends from chaining into the pane behind.

## The one exception: the drawing editor

Excalidraw handles Escape inside its own canvas and does not let it out.
Measured with the canvas focused, listeners on every layer:

```
activeElement in the editor: excalidraw excalidraw-container theme--dark
Escape reached: ["document (capture)"]
```

Not the editor's own root, not `document`/`window` on the way up. Focus is in
the right place there — it just never comes back out — so the editor keeps
`useEscapeClaim` (same module, `document` + capture + stop). It is documented as
the exception; nothing else should need it, and an overlay that seems to should
be checked for holding focus first.

## Where each surface stands

| Surface | Backdrop class | Keyboard now |
| --- | --- | --- |
| Enlarged image (`ImageModal.tsx`) | `img-modal-backdrop`, portaled | Holds focus. Escape and ←/→ answered at the root and stopped there; caret handed back on close |
| Live-demo modal (`PreviewCard.tsx`) | `preview-modal-backdrop`, portaled | Holds focus, then hands it on to the demo iframe. Escape while focus is in the demo belongs to the demo — the ✕ and the backdrop are the way out |
| Side sheets (`sheets.tsx` `SheetScrim`, used by `sheet-stack.tsx` + `CheckOutputSheet.tsx`) | `sheet-backdrop sheet-scrim`, portaled | Holds focus for the whole stack. Escape steps back one sheet; in a deep dive's composer the first press leaves the box (and focus returns to the scrim), the second steps back |
| Files-changed rail (`ReviewView.tsx`) | `sheet-backdrop from-left` | Holds focus, Escape closes |
| App modals — Configuration, New project, Project settings / memories / local config | `modal-backdrop` | Hold focus, Escape closes. A modal opened *over* another (memories, local config) now closes only itself; both used to go at once |
| Confirm dialogs — new request, draft, request, project delete | `confirm-backdrop` | Hold focus, and answer Escape themselves. The `if (confirmOpen) …` branches their parents' key handlers carried are gone |
| Shortkeys card (`Shortkeys.tsx`) | `modal-backdrop` (+ `instant`), portaled | Pinned: holds focus, Escape closes. Held peek: passes no `onEscape`, so it takes neither — it is dismissed by releasing the chord, and stealing focus mid-hold would strand the caret |
| Revision picker in a file sheet (`CodebaseRevisionPicker.tsx`) | — (a popover, not a backdrop) | Escape closes the dropdown and stops, so the sheet behind it stays open |
| Drawing editor (`drawing.tsx`) | `modal-backdrop drawing-backdrop`, portaled | Backdrop for the layer and the dismiss, but no `onEscape`: the exception above, a `document` capture claim |
| Activity sheet (`ActivityPane.tsx`) | `sheet-backdrop activity-scrim` | Backdrop for the layer and the dismiss; keyboard unchanged — see below |

### Left as it is, and why

- **The activity sheet** still swallows *every* key in the capture phase at the
  window, precisely because it doesn't hold focus. It is the last surface where
  holding the focus would let that handler become an ordinary one on its own
  root, but its key handling is about scroll keys as much as Escape, so it is a
  change to make deliberately rather than in passing.
- **Compose windows** — the new-request and draft windows, the Configuration
  popout. These are real OS windows, not overlays; `window` is the right place
  for their Escape and Ctrl/⌘-W.
- **Popovers outside overlays** — `split-button.tsx`, the review's submit menu,
  the row context menu (`context-menu.tsx`). Same shape as the revision picker,
  and each closes on Escape from a `window` listener, but they have no scrim to
  be a backdrop and nothing stacks over them today.
