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

Four, and they are kinds of *content*, not kinds of window:

| Kind | Shows | Panel |
| --- | --- | --- |
| **peek** | a language server's answer for one identifier: its definition and its other references, each expandable to a snippet | `lsp-peek.tsx`'s `PeekPanel` |
| **deep dive** | a side question: the code being asked about, the chat with the agent under it | `DeepDiveSheet.tsx`'s `DeepDivePanel` |
| **search** | every place a string appears in the tree the selection came from — the Codebase tab's own results list, grouped per file | `SearchSheet.tsx`'s `SearchPanel` |
| **file** | one whole file, live from a tree — Markdown rendered, an image shown as the picture, anything else through the shared code view | `FileSheet.tsx`'s `FilePanel` |

The **search** is the answer to the question a peek structurally can't take: a
peek needs a *symbol*, and plenty of what a reviewer wants to trace isn't one — a
CSS class, a log line, a config key, a comment, a string literal. So it's a plain
literal grep (`searchSource` / `searchCodebase` → ripgrep or `git grep`, the same
backend the Codebase tab searches with, pointed at whichever tree the selection
came from) rather than anything language-aware. The selected text is only the
*opening* query: the field stays editable, because the string you happened to
select is rarely exactly the string you want to count.

Opening a hit pushes a **file** sheet at that line — the stack's own way from
"here are the places" to "here is the place" — and it does so wherever the search
was opened from, the Codebase tab included. The tab has a file view of its own,
but sending a hit *there* would end the trail (and drop the search you'd have to
re-run to try the next hit); stacking keeps it, and the way back out is the same
‹ / Escape as everywhere else.

Only a *single-line* selection offers it. The grep is literal and line-oriented,
so a query spanning a newline can never match anything; a multi-line selection
still offers the deep dive, which anchors to lines rather than to text.

The same search is also what a **peek** falls back to when the project
configures no language server for the file that was clicked
(`NoServerFallback` in `lsp-peek.tsx`): the matches for the clicked word take the
sheet, and the setup walkthrough moves under them, behind a note pinned to the
bottom saying a language server answers with the definition and the real
references instead. The two kinds meet there because a grep is exactly what is
left when nothing can resolve a symbol.

A file whose path is an **image** (`png/jpg/gif/webp/svg`) is the picture itself,
not content: it renders as an `<img>` with the same cap, border and
click-to-enlarge as an image embedded in any rendered Markdown
(`image-file.tsx`, shared with the Codebase tab's file view). Otherwise a PNG
opened from a diff's file header was "Binary file — not shown" and an `.svg` was
its own XML. The bytes come from whichever tree the sheet is pointed at —
`readSourceImage` for a review's tree, `readCodebaseImage` for a project revision —
and one past the 4 MB cap is a one-line notice naming why, not a partial read.
What a *diff* of two revisions of the same image should look like is a separate
question (review-gaps-spike.md A3).

A file sheet always carries a **revision selector**, whichever tree it was opened
against. For a file in a project's repo that selector is the Codebase tab's, at
the sheet's own revision. For a file in a task's clone — the one a diff header
opens — `null` is that clone, and the rest of the list is the *project's*
revisions: the question a file over a diff invites is "what did this look like on
`main`?", and answering it shouldn't mean leaving the review. Picking one reads
through `readCodebaseFile` from there on, which also moves the sheet's source off
the task and so withholds the ask (see §2). The one sheet with no selector is a
Markdown *attachment*: a frozen snapshot with no tree behind it.

A **Markdown** file sheet also carries a **table of contents** of its own
headings (`markdown-toc.tsx`), because the design docs this app opens in a sheet
are long and a sheet is otherwise a scroll with no shape. It is read back out of
the *rendered* body rather than out of the source — `mdToHtml` already turned
`##` into an `<h2>`, so nothing in `markdown.tsx` grows an anchor scheme it has
no other use for, and every flavour of file sheet (repo, task, attachment) gets
it from one implementation. Which layout it takes is the width the reviewer
dragged the sheet to: wide enough and it's a sticky column right of the prose,
Wikipedia-style, marking the section being read; narrower and the same list
moves behind a button in the sheet header, dropping over the content. A doc with
fewer than two headings gets neither.

A fifth, the **check output** (`CheckOutputSheet.tsx`), shares the frame but not
the stack: nothing in a check's log names a file or a symbol, so there is nowhere
further to go from it.

Everything else about them is one implementation (`sheets.tsx`): the scrim, the
fixed slot that carries a sheet's place in the stack, the slide-in, the header
line (back · what this is · where it came from · close), the dimming of a covered
sheet, Escape, and the fan-out geometry. A panel component receives its
`SheetFrameProps` and spreads them; it never knows how any of that works.

The layout is one as well: a header of one fixed height (`--sheet-head-h`, 48px)
on `--panel2`, and under it the body on `--panel`, whatever the kind puts in
either. A kind lays out its own body and nothing else.

![The side-sheet system: the code and text surfaces that can open a sheet, the single stack they open it on, and the three kinds of panel it holds](./side-sheets.svg)

## 2. Where a sheet can be opened from

Two gestures, and one rule: **any surface that renders code offers both**.

- **click an identifier** → peek it. Hovering first confirms the language server
  actually resolves that exact position, so only a token that will answer gets
  the "click me" highlight.
- **select a span** → a floating row of actions: the search icon (search that
  string in this tree), the add-to-a-request icon (see below) and *"Deep dive:
  Ask agent about this"*. Any may be absent — the search off a multi-line
  selection, the deep dive where there's no agent — and with none there's no
  popup at all.

Both are built once (`lsp-peek.tsx`'s `codeGestures` / `useAskSelection`) and
wired into every code surface, so a new surface gets them by wiring and an
improvement to either lands everywhere. The selection reader
(`selectionInCode`) keys on the per-line `data-code-line` that `CodeCell` writes,
which is also what decides *askability* per line: a diff's LEFT side and its
deleted lines have no line number in the tree the agent has, carry no
`data-code-line`, and are skipped by a sweep that crosses them.

**One action on that row opens nothing** — *add this snippet to a request*
(`snippet-request.tsx`). It's on the row because it belongs to the same gesture
(you have selected some code and want to do something with it), but where the
other two answer a question about the code, this one keeps it: it writes the
selection into a request the human is composing, as a fenced block tagged with the
file's language and preceded by the `path:line-range` it came from, so the code
that prompted the request is *in* the request rather than described from memory.
The picker is a small menu — **New request**, or any draft already open in this
project (the drafts the sidebar shows: a freshly-created, untouched one is state
[1] of the new-request machine, listed nowhere and discarded on navigate-away, so
offering it here would name a request the human can't see — `drafts.ts`'s
`isEmptyDraft`, shared with `App.tsx`) — and the write itself is `Orchestrator#appendToDraft`, which owns the
draft row and so can add to a draft whose compose form is open at the same time
(the form adopts the append; see `DraftDetail.tsx`). Picking a draft leaves the
reviewer where they are and says where the snippet went; **New request** pops the
new draft open, since nothing on this screen would otherwise show it. Which
project's drafts are on offer follows the source the same way `ask` does — a
`codebase` source names its project, a `task` source is asked for its — and
unlike `ask` it's never withheld: an integrated request's diff can still be
quoted into a new one.

A third gesture belongs to text rather than code: **click a file reference** in
any rendered Markdown → open that file. The agent writes those as ordinary
Markdown links and the orchestrator rewrites them to `repo-file://` URLs
([`mcp-contract.md`](./mcp-contract.md) §7).

| Opened from | peek | deep dive | search | file |
| --- | --- | --- | --- | --- |
| the review diff (both layouts) | ✅ | ✅ | ✅ | ✅ its header path |
| a peek's snippets | ✅ | ✅ | ✅ | ✅ its location paths |
| a deep dive's snippet | ✅ | ✅ | ✅ | — |
| a file sheet's code | ✅ | ✅ *(task tree only)* | ✅ | — |
| a search sheet's hits | — | — | — | ✅ the hit's file, at its line |
| a file sheet's Markdown | — | — | — | ✅ |
| agent text in the conversation / a comment / a deep-dive answer | — | — | — | ✅ |
| the Codebase tab's file view | ✅ | — *(no agent)* | ✅ | ✅ via a peek |

**Why `ask` is withheld where it is.** A side question anchors to
`(file, line range)` in the tree the agent is working in, and only a task's own
reviewed clone *is* that tree. So the capability follows the source: a
`{kind:'task'}` source can be asked, a `{kind:'codebase'}` one (the Codebase tab,
or a file sheet read at some other revision) can only be peeked. That single
rule replaces what used to be a per-call-site decision, and it's applied in one
place (`codeSheets`). The stack adds one gate of its own on top: an integrated
request (`ADOPTED`/`MERGED`) still peeks off its materialized revision, but its
container and session are gone, so nothing can be asked at all.

The **search** is deliberately not gated by any of that: it's a grep over the
tree the surface already reads, and every source kind has one — a task's clone (or
an integrated request's materialized revision) via `searchSource`, a project
revision via `searchCodebase`.

**One trigger leaves the app instead of opening a sheet.** Every header that
names a file — a diff's file header, a file sheet's own header, the Codebase
tab's file view — carries **Open in editor** (`open-in-editor.tsx`), which hands
that file to the human's editor: where reading turns into editing, or into
running something on it. It follows the source exactly as the gestures above do,
so what opens is the file on screen — a request's clone, a PR head, the Codebase
tab's revision — and a file sheet moved onto another revision opens that
revision's copy. The renderer only ever names the source and the repo-relative
path; the orchestrator resolves the tree and confines the path to it
(`sourceFilePath`, one entry per source kind in `SOURCE_TREE_DIRS`), and the main
process spawns the editor from the command template in Configuration → Code review
(`app/src/main/editor.ts`), the same split as the Terminal action on a request.
With no template set the file goes to the platform's own handler for its type. A
deleted file is the one case with nothing to open.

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
`SearchTarget`, `FileTarget`, `SheetEntry`, `SheetApi`) plus the shared chrome. `sheet-stack.tsx`
is the only module that knows the full set of *sheet* kinds: it owns the stack state
machine and dispatches an entry to its panel. Panels depend on `sheets.tsx` and
never on each other or on the stack.

`source-tree.ts` is the same rule one level down, for the kinds of *tree* a sheet
can be opened against. `LspSource` has to stay a plain serializable value — it
lives in React state, goes over IPC and keys caches — so `treeFor(source)` resolves
it once into what a surface can actually *do* with that tree: its lookup, its file
and image reads, its string search, its stable key, its header label, whose drafts
a selection can go to, and whether a deep dive is even offered. Every surface calls
those; none of them asks what kind of tree it is looking at. `FileTarget` gets the
same treatment from `fileTargetFacts`, and each union is taken apart in exactly one
place, next to where it is declared. The alternative is a `kind` check per question
per file, so adding a third kind of tree means finding eight of them, and nothing
tells you you have missed one.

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
