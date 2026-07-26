# Side Sheets

The docked-right overlay surface the review uses for everything it wants to show
you *without* taking you out of the diff: what a symbol is, what the agent thinks
about a piece of code, what a whole file says. This document is the model behind
them — the kinds, where each can be opened from, and how they stack.

> Companion to [`review-view.md`](./review-view.md) (§7 defines the side question a
> deep-dive sheet drives) and [`mcp-contract.md`](./mcp-contract.md) §7 (how an
> agent references a file it wants read).

---

## 1. Kinds

Three, and they are kinds of *content*, not kinds of window:

| Kind | Shows | Panel |
| --- | --- | --- |
| **peek** | a language server's answer for one identifier: its definition and its other references, each expandable to a snippet | `lsp-peek.tsx`'s `PeekPanel` |
| **deep dive** | a side question: the code being asked about, the chat with the agent under it | `DeepDiveSheet.tsx`'s `DeepDivePanel` |
| **file** | one whole file, live from a tree — Markdown rendered, anything else through the shared code view | `FileSheet.tsx`'s `FilePanel` |

A file sheet always carries a **revision selector**, whichever tree it was opened
against. For a file in a project's repo that selector is the Codebase tab's, at
the sheet's own revision. For a file in a task's clone — the one a diff header
opens — `null` is that clone, and the rest of the list is the *project's*
revisions: the question a file over a diff invites is "what did this look like on
`main`?", and answering it shouldn't mean leaving the review. Picking one reads
through `readCodebaseFile` from there on, which also moves the sheet's source off
the task and so withholds the ask (see §2). The one sheet with no selector is a
Markdown *attachment*: a frozen snapshot with no tree behind it.

A fourth, the **check output** (`CheckOutputSheet.tsx`), shares the frame but not
the stack: nothing in a check's log names a file or a symbol, so there is nowhere
further to go from it.

Everything else about them is one implementation (`sheets.tsx`): the scrim, the
fixed slot that carries a sheet's place in the stack, the slide-in, the header
line (back · what this is · where it came from · close), the dimming of a covered
sheet, Escape, and the fan-out geometry. A panel component receives its
`SheetFrameProps` and spreads them; it never knows how any of that works.

![The side-sheet system: the code and text surfaces that can open a sheet, the single stack they open it on, and the three kinds of panel it holds](./side-sheets.svg)

## 2. Where a sheet can be opened from

Two gestures, and one rule: **any surface that renders code offers both**.

- **click an identifier** → peek it. Hovering first confirms the language server
  actually resolves that exact position, so only a token that will answer gets
  the "click me" highlight.
- **select a span** → *"Deep dive: Ask agent about this"*.

Both are built once (`lsp-peek.tsx`'s `codeGestures` / `useAskSelection`) and
wired into every code surface, so a new surface gets them by wiring and an
improvement to either lands everywhere. The selection reader
(`selectionInCode`) keys on the per-line `data-code-line` that `CodeCell` writes,
which is also what decides *askability* per line: a diff's LEFT side and its
deleted lines have no line number in the tree the agent has, carry no
`data-code-line`, and are skipped by a sweep that crosses them.

A third gesture belongs to text rather than code: **click a file reference** in
any rendered Markdown → open that file. The agent writes those as ordinary
Markdown links and the orchestrator rewrites them to `repo-file://` URLs
([`mcp-contract.md`](./mcp-contract.md) §7).

| Opened from | peek | deep dive | file |
| --- | --- | --- | --- |
| the review diff (both layouts) | ✅ | ✅ | ✅ its header path |
| a peek's snippets | ✅ | ✅ | ✅ its location paths |
| a deep dive's snippet | ✅ | ✅ | — |
| a file sheet's code | ✅ | ✅ *(task tree only)* | — |
| a file sheet's Markdown | — | — | ✅ |
| agent text in the conversation / a comment / a deep-dive answer | — | — | ✅ |
| the Codebase tab's file view | ✅ | — *(no agent)* | ✅ via a peek |

**Why `ask` is withheld where it is.** A side question anchors to
`(file, line range)` in the tree the agent is working in, and only a task's own
reviewed clone *is* that tree. So the capability follows the source: a
`{kind:'task'}` source can be asked, a `{kind:'codebase'}` one (the Codebase tab,
or a file sheet read at some other revision) can only be peeked. That single
rule replaces what used to be a per-call-site decision, and it's applied in one
place (`codeSheets`). The stack adds one gate of its own on top: an integrated
request (`ADOPTED`/`MERGED`) still peeks off its materialized revision, but its
container and session are gone, so nothing can be asked at all.

## 3. Stacking

One stack, holding entries of any kind. Opening a sheet from a sheet pushes onto
the trail rather than replacing it or portaling a second scrim: the levels below
slide left 14px each, dim, and a click of an exposed edge pops back to that
level. Escape steps back one; from the root it closes.

The header's **‹ is on every sheet**, the root one included, where "back" is out
of the stack — the same thing the ✕ beside it does, and the same thing Escape
does. It's deliberately not hidden at the root: the control that means "leave
this sheet" shouldn't appear and disappear depending on how deep you happen to
be, and two ways out of one sheet costs nothing.

**One width, and it's the reviewer's.** Every kind is exactly as wide as every
other (dragged by the handle on the frontmost sheet's left edge and remembered in
`localStorage`, the same gesture as the sidebar's resizer — written onto the
panels themselves, for the reason in
[sheet-resize-perf.md](./sheet-resize-perf.md)), so the
only thing visible left of the top sheet is the 14px-per-level trail, and
stepping back lands on the configured width again. Per-kind widths were the
earlier model and they broke the illusion: a narrower kind pushed onto a wider
one left a slab of the covered sheet showing, which reads as two overlapping
panels rather than a stack.

The consequence is the point. The trail is *whatever the reviewer followed* —
diff → peek → the file that definition lives in → a peek of something in it → a
question about a span of that — and none of those steps needed to know about the
others.

**Each entry carries its own tree.** A stack can wander across trees: a task's
diff → a peek → a doc link in the agent's answer → that project's file at some
commit. A peek pushed from *that* file must resolve in *that* commit, not in
whatever the stack started from — so `SheetEntry` records the `LspSource` with
the target, and each code surface binds its own source into the capabilities it
hands down (`codeSheets`). Getting this wrong is a silent, plausible-looking
wrong answer rather than an error, which is why it's in the type rather than in a
convention.

## 4. Module shape

`sheets.tsx` is the vocabulary (`LspSource`, `LspTarget`, `AskSelection`,
`FileTarget`, `SheetEntry`, `SheetApi`) plus the shared chrome. `sheet-stack.tsx`
is the only module that knows the full set of kinds: it owns the stack state
machine and dispatches an entry to its panel. Panels depend on `sheets.tsx` and
never on each other or on the stack.

Two things are injected rather than imported, because `markdown.tsx` and
`lsp-peek.tsx` both sit *downstream* of the sheets that render their output:

- `renderMarkdown` — how a sheet renders Markdown (a file's body, an agent's
  answer). Supplied by whoever mounts the stack, as `renderSheetMarkdown` from
  `markdown.tsx`. Required, not optional: a caller who forgot it would render
  blank message bodies, so it's a type error instead.
- `renderSnippet` — the code a deep dive is about, which is `lsp-peek.tsx`'s own
  `CodeSnippet`.

Both keep the import graph one-directional; the alternative was two modules
importing each other.

## 5. Not on this stack

- The **files-changed rail sheet** (narrow windows) slides in from the *left* and
  is navigation, not content — it shares only `.sheet-backdrop`.
- The **activity sheet** is a container transform: the clicked peek box grows
  into place rather than sliding in from an edge.
- The **image modal** is centred, not docked.

These stay separate deliberately. The stack is for "here is more about the thing
you were looking at", and its geometry (a right-docked trail you walk back out
of) is what encodes that.
