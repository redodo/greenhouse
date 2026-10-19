import React from 'react';
import { treeFor } from './source-tree';
import Backdrop from './backdrop';

// The side-sheet substrate: the vocabulary every docked-right sheet is written
// in, plus the chrome they all share. See design/side-sheets.md.
//
// There used to be one stack implementation per *kind* of sheet — the LSP peek
// owned one (lsp-peek.tsx), a doc reference owned another (DocSheet.tsx), and
// the check output was a third one-off panel — each with its own scrim, its own
// Escape handling, its own fan-out geometry and its own near-identical header
// markup. Two consequences: a fix or feature landed in one of them and not the
// others, and a sheet could only ever push *its own kind* on top of itself (a
// peek could open a deeper peek, a doc could open a deeper doc, and that was
// the end of it).
//
// So the stack is now one thing (sheet-stack.tsx's SheetStack) holding entries
// of any kind, and what a sheet can open is a capability it receives from the
// stack (SheetApi) rather than something it implements. Adding a kind of sheet,
// or a new place to open one from, is then a change in one place that every
// existing surface picks up.

// ---- What a sheet can be opened *against* ---------------------------------

// Where a review reads its code from. Every
// read the review view does — the diff, the commit list, the expand arrows, a file
// sheet, a string search, a peek — is a function of a `{repo, base, head}` triple
// plus a tree on disk, and a request's own work is only one way to fill those in; a
// GitHub PR is another. Mirrors the orchestrator's own union (its
// resolveReviewSource), and the *mutating* commands deliberately don't accept one:
// a PR review is read-only by the shape of the API, not by a check.
export type ReviewSource =
  | { kind: 'task'; taskId: string }
  | { kind: 'pr'; projectId: string; number: number };

// The tree a code lookup runs against: a review source's reviewed tree, or the
// Codebase tab's project working tree (or a revision of it). All of them drive the
// exact same sheets — only which IPC backs the lookup and the file reads differs,
// so it's captured here rather than forked.
export type LspSource = ReviewSource | { kind: 'codebase'; projectId: string; revision: string | null };

// One identifier to look up: where it is, and what it reads as.
export type LspTarget = {
  file: string;
  word: string;
  line: number; // 1-based line in the tree the source points at (RIGHT-side newNo)
  character: number; // 0-based column (identifier start)
};

// A text selection made in any rendered code, resolved back to code: which
// lines it covers, the exact character span on each, and the text itself.
export type CodeSelection = {
  startLine: number;
  endLine: number;
  text: string;
  ranges: { line: number; start: number; end: number }[];
};

// A plain string search over a tree. Its query starts as the selected text and
// is then the reviewer's to edit, so this is the *opening* query, not the search.
export type SearchTarget = { query: string };

// What the orchestrator stores for a side question (review-view.md §7).
export type AskTarget = {
  file: string;
  startLine: number;
  endLine: number;
  text: string; // the selected code itself — what the agent is asked about
};

// A deep-dive sheet's target: the chat's anchor plus the per-line spans needed
// to re-draw the selection in the snippet at the top of it.
export type AskSelection = AskTarget & { ranges: CodeSelection['ranges'] };

// A whole file shown in a sheet. Three flavours, by where the bytes come from:
//  - `repo`: a file in a project's repo, read live via readCodebaseFile keyed by
//    (project, path, revision) — so it carries a revision selector.
//  - `review`: a file in a review source's reviewed tree (the tree the diff and the
//    LSP index are built from), read via readSourceFile. It opens on that tree — a
//    task's head, which is nothing the host repo can name — but carries the same
//    revision selector, whose other entries are the *project's* revisions: the
//    question a file sheet over a diff invites is "what did this look like on
//    main?", and answering it shouldn't mean leaving the review for the
//    Codebase tab. Picking one reads through readCodebaseFile from there on.
//  - `attachment`: a frozen, non-revisioned Markdown snapshot — a human-attached
//    `.md` file, or a doc referenced before doc links went revision-aware.
// `line`, when set, is scrolled to and marked on open (a peek's location row
// opening the file it points into). `anchor`, when set, is the fragment of a
// link to one of a Markdown file's headings, scrolled to on open.
export type FileTarget =
  | { kind: 'attachment'; url: string; title: string; isPath: boolean }
  | { kind: 'repo'; projectId: string; path: string; revision: string | null; line?: number; anchor?: string }
  | { kind: 'review'; source: ReviewSource; path: string; line?: number };

// Passed to a repo/task file's own rendered Markdown so a plain relative link
// inside it — e.g. `[see also](../other.md)` in the raw file, never rewritten
// to a `repo-file://` URL — can resolve against the doc it's actually in, at
// the same revision.
export type FileLinkContext = { projectId: string; revision: string | null; dir: string };

// A file target's tag, destructured exactly once — the flat facts a file sheet
// needs, so its body reads them instead of re-asking `target.kind` at every turn
// (which is what it used to do, nine times over). Same rule as source-tree.ts's
// `treeFor`: take a union apart in one place, next to where it's declared.
//
//  - `path`/`title`/`isPath`/`line`/`anchor`: what the header shows and what to
//    scroll to.
//  - `initialRevision`: where the sheet's revision picker starts. A repo file opens
//    at the revision it was referenced at; anything else opens on its own tree,
//    which the picker spells `null`.
//  - `reviewSource`: the review whose tree it is, when it is one — the thing to
//    read the bytes through while the picker is still on that tree.
//  - `repoProjectId`: the project it reads through when it isn't a review's tree.
//  - `attachmentUrl`: a frozen snapshot with no tree behind it at all.
export type FileTargetFacts = {
  path: string | null;
  title: string;
  isPath: boolean;
  line: number | undefined;
  anchor: string | undefined;
  initialRevision: string | null;
  reviewSource: ReviewSource | null;
  repoProjectId: string | null;
  attachmentUrl: string | null;
};

export function fileTargetFacts(target: FileTarget): FileTargetFacts {
  const common = {
    anchor: undefined,
    initialRevision: null,
    reviewSource: null,
    repoProjectId: null,
    attachmentUrl: null,
  };
  switch (target.kind) {
    case 'attachment':
      return {
        ...common,
        path: null,
        title: target.title,
        isPath: target.isPath,
        line: undefined,
        attachmentUrl: target.url,
      };
    case 'repo':
      return {
        ...common,
        path: target.path,
        title: target.path,
        isPath: true,
        line: target.line,
        anchor: target.anchor,
        initialRevision: target.revision,
        repoProjectId: target.projectId,
      };
    case 'review':
      return {
        ...common,
        path: target.path,
        title: target.path,
        isPath: true,
        line: target.line,
        reviewSource: target.source,
      };
  }
}

// Which tree a file sheet's own code body looks things up in — so the code
// inside a file sheet is as clickable as the code in the diff that opened it.
// Not the tree it was *opened* against but the one it is currently *showing*:
// `revision` is where the sheet's own picker stands, and a review file pointed at
// a revision is being read out of the project's repo, so it resolves there.
// `taskProjectId` is the project behind that review, resolved lazily by the sheet
// (null until it is, and for a file still on its own reviewed tree).
// An attachment is a detached snapshot with no tree behind it.
export function fileSheetSource(
  target: FileTarget,
  revision: string | null,
  reviewProjectId: string | null,
): LspSource | null {
  const { reviewSource, repoProjectId, attachmentUrl } = fileTargetFacts(target);
  if (attachmentUrl) return null;
  // Still on the tree it was opened against; move the picker off it and it reads
  // the project's, once that project is known.
  if (reviewSource && revision == null) return reviewSource;
  const projectId = repoProjectId ?? reviewProjectId;
  return projectId ? { kind: 'codebase', projectId, revision } : null;
}

// The file sheet that shows `path` as read from the tree `source` points at, so
// following a file reference keeps the whole trail in one revision. Which kind of
// target that is belongs to the tree (source-tree.ts); this stays here because it
// is the vocabulary every surface reaches for.
export function fileTargetFor(source: LspSource, path: string, line?: number): FileTarget {
  return treeFor(source).fileTarget(path, line);
}

// ---- One level of the stack ------------------------------------------------

// A peek and a deep dive carry the tree they were opened against, rather than
// inheriting the stack's: a stack can wander across trees (a task diff → a peek
// → a doc link → that project's file at some commit), and a sheet must look
// things up in the tree its own code came from.
export type SheetEntry =
  | { kind: 'peek'; target: LspTarget; source: LspSource }
  | { kind: 'ask'; target: AskSelection; source: LspSource }
  | { kind: 'search'; target: SearchTarget; source: LspSource }
  | { kind: 'file'; target: FileTarget };

// What any sheet (or any surface that opened one) can open *next*, on the same
// stack. Handed down through SheetContext rather than threaded as callbacks
// through every intermediate component, because the things that want to open a
// sheet sit arbitrarily deep — a location row inside a section inside a peek, a
// Markdown link inside a chat message inside a deep dive.
export type SheetApi = {
  peek: (target: LspTarget, source: LspSource) => void;
  file: (target: FileTarget) => void;
  search: (target: SearchTarget, source: LspSource) => void;
  ask: ((target: AskSelection, source: LspSource) => void) | null;
};

// The same capabilities as seen by one code surface, with its own tree already
// bound in — what every renderer of code actually wants, and the reason a peek
// three sheets deep can't accidentally resolve against the wrong revision.
//
// `ask` is null when there's nobody to ask, and that falls out of the source:
// only a task's own reviewed tree has an agent behind it that can answer about
// these exact lines. The Codebase tab reads a project, and so does a file sheet
// opened at some other revision — peekable, not askable. (The stack applies its
// own gate on top, for a request whose container is already gone.)
export type CodeSheets = {
  peek: (target: LspTarget) => void;
  file: (path: string, line?: number) => void;
  // Unlike `ask`, never withheld: a string search is a grep over whichever tree
  // this surface reads, and every source kind has one.
  search: (query: string) => void;
  ask: ((target: AskSelection) => void) | null;
};

export function codeSheets(sheets: SheetApi | null, source: LspSource | null): CodeSheets | null {
  if (!sheets || !source) return null;
  return {
    peek: (target) => sheets.peek(target, source),
    file: (path, line) => sheets.file(fileTargetFor(source, path, line)),
    search: (query) => sheets.search({ query }, source),
    // Withheld unless the tree has an agent and side_question rows behind it —
    // which is the tree's own answer (its `taskId`), not a kind check here.
    ask: sheets.ask && treeFor(source).taskId ? (target) => sheets.ask!(target, source) : null,
  };
}

const SheetContext = React.createContext<SheetApi | null>(null);
export const SheetProvider = SheetContext.Provider;

export function useSheets(): SheetApi | null {
  return React.useContext(SheetContext);
}

// The stack capabilities bound to one tree, for a component inside a sheet.
export function useCodeSheets(source: LspSource | null): CodeSheets | null {
  const sheets = React.useContext(SheetContext);
  return codeSheets(sheets, source);
}

// How long the slide-out animation runs before a sheet is actually unmounted.
// Shared so the stack's timers and the CSS can't drift apart.
export const SHEET_OUT_MS = 180;

// ---- One width, the reviewer's ---------------------------------------------

// Every sheet is the same width, and that width is the reviewer's to set (drag
// the frontmost sheet's left edge, exactly like the sidebar's `.resizer`).
// Per-kind widths were the old model, and they made the trail unreadable: a
// narrower sheet on top of a wider one left a 90px slab of the covered sheet
// showing instead of the 14px step, so a file sheet over a peek didn't read as
// stacked at all. With one width, the only thing left of the top sheet is the
// fan-out — and stepping back always returns to the configured width.
export const SHEET_W_MIN = 420;
const SHEET_W_DEFAULT = 800;
const SHEET_W_KEY = 'sheetW';
// Never let a sheet cover the whole window: the strip left of it is what the
// scrim-click dismiss and the covered sheets' edges live in.
const SHEET_W_GUTTER = 120;

export function clampSheetWidth(w: number): number {
  return Math.min(Math.max(Math.round(w), SHEET_W_MIN), Math.max(SHEET_W_MIN, window.innerWidth - SHEET_W_GUTTER));
}

function storedSheetWidth(): number {
  const v = Number(localStorage.getItem(SHEET_W_KEY));
  return clampSheetWidth(Number.isFinite(v) && v > 0 ? v : SHEET_W_DEFAULT);
}

// The width is written straight onto the sheet elements — an inline `width`, not
// React state and not a custom property on the document root. A drag then
// repaints every sheet in the stack (and the check sheet, which isn't in one) at
// once without re-rendering any of them, and there's no state to thread through
// panels that don't otherwise care.
//
// It used to be `--sheet-w` on <html>, which is what made dragging a sheet
// crawl: a custom property is inherited, so writing it on the root marks the
// style of *every node in the document* dirty — the entire review diff behind
// the scrim included — and Chromium then recalculates all of it, once per
// mousemove, to resize one fixed-position panel. Measured on a review-sized
// document that was 189ms per frame, 163 of them style recalc; writing the width
// on the panels instead is 42ms with recalc all but gone — an inline width is
// inherited by nothing, so only the panel's own box is dirtied and the drag costs
// one layout of the sheet, which is the work the reviewer actually asked for. See
// design/sheet-resize-perf.md and scripts/bench-sheet-resize.sh.
//
// The current width lives here so it's one value shared by the imperative writes
// and by the render below (a sheet pushed onto the stack mid-session must mount
// at the dragged width, not the stored one).
let sheetWidth = 0;

function currentSheetWidth(): number {
  if (!sheetWidth) sheetWidth = storedSheetWidth();
  return sheetWidth;
}

function applySheetWidth(w: number): void {
  sheetWidth = w;
  for (const el of document.querySelectorAll<HTMLElement>('.sheet-panel')) el.style.width = `${w}px`;
}

// Wires the width up and returns the drag handler for a sheet's left edge.
function useSheetWidth(): { width: number; startResize: (e: React.MouseEvent) => void } {
  // Shrinking the window can push the stored width past the gutter; re-clamping
  // keeps the strip exposed without forgetting what the reviewer picked.
  React.useEffect(() => {
    const onResize = (): void => applySheetWidth(storedSheetWidth());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return {
    // Rendered by the panel itself rather than applied in an effect: an effect
    // runs after paint, so a sheet would flash at the stylesheet's default width
    // before snapping to the reviewer's.
    width: currentSheetWidth(),
    startResize: (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = currentSheetWidth();
      const widthAt = (ev: MouseEvent): number => clampSheetWidth(startW - (ev.clientX - startX));
      const onMove = (ev: MouseEvent): void => applySheetWidth(widthAt(ev));
      const onUp = (ev: MouseEvent): void => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        document.body.style.cursor = '';
        const w = widthAt(ev);
        applySheetWidth(w);
        localStorage.setItem(SHEET_W_KEY, String(w));
      };
      document.body.style.cursor = 'col-resize';
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
  };
}

// ---- Shared chrome --------------------------------------------------------

// The scrim every sheet stack sits on: one fixed backdrop, portaled to the body
// so it escapes whatever scroll container opened it, dismissing the whole stack
// on a click of the exposed left strip.
//
// It is also the sheets' focus holder and keyboard root (overlay-escape.ts):
// opening a sheet moves focus here, so a press inside any panel bubbles to this
// one element, and `onEscape` — the stack's own "step back one sheet" — answers
// it without the review behind ever seeing the key.
export function SheetScrim({
  closing,
  onDismiss,
  onEscape,
  children,
}: {
  closing: boolean;
  onDismiss: () => void;
  onEscape: (target: HTMLElement | null) => void;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <Backdrop
      className="sheet-backdrop sheet-scrim"
      portal
      closing={closing}
      dismissOn="mousedown"
      onDismiss={onDismiss}
      onEscape={onEscape}
    >
      {children}
    </Backdrop>
  );
}

// Where a panel sits in the stack and how it gets out of it. Passed down by the
// stack and forwarded verbatim to SheetPanel, so a panel component never has to
// know how any of it works — it spreads `...frame`.
export type SheetFrameProps = {
  depth: number;
  active: boolean;
  leaving: boolean;
  canBack: boolean;
  onBack: () => void;
  onCloseAll: () => void;
  onActivate: () => void;
};

// One panel's frame: the fixed slot that carries its place in the stack, the
// sliding sheet inside it, and the header line every sheet has (back, what this
// sheet is, where it came from, close). Only the body differs between kinds, so
// only the body is the caller's.
//
// `depth` is how far back in the stack this panel is (0 = frontmost); the slot
// is nudged left per level so the trail fans out Datadog-style. A covered panel
// dims and, on a click of its exposed edge, pops the stack back to it.
export function SheetPanel({
  kind,
  title,
  loc,
  extra,
  ariaLabel,
  bodyClassName,
  depth,
  active,
  leaving,
  canBack,
  onBack,
  onCloseAll,
  onActivate,
  children,
}: SheetFrameProps & {
  // Body variant, emitted as `sheet-<kind>` / `sheet-body-<kind>`. Not a width:
  // every sheet is as wide as the reviewer set the sheets to be.
  kind: 'peek' | 'file' | 'check' | 'search';
  title: React.ReactNode;
  // Where this sheet's subject lives, right of the title (ellipsised from the
  // left, so the identifying tail survives).
  loc?: string;
  // Header controls a kind adds of its own (a file's revision picker).
  extra?: React.ReactNode;
  ariaLabel?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}): React.ReactElement {
  const { width, startResize } = useSheetWidth();
  return (
    <div
      className={`sheet-slot${active ? '' : ' inactive'}${leaving ? ' leaving' : ''}`}
      style={{ '--stack-depth': depth } as React.CSSProperties}
      onMouseDown={(e) => {
        e.stopPropagation(); // interacting with any sheet must not dismiss the stack
        if (!active && !leaving) onActivate();
      }}
    >
      <aside
        className={`sheet-panel sheet-${kind}${leaving ? ' closing' : ''}`}
        style={{ width }}
        role="dialog"
        aria-label={ariaLabel}
      >
        {/* Only the frontmost sheet carries the handle — a covered one's left
            edge is already the "step back to here" target. */}
        {active && (
          <div
            className="sheet-resizer"
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize"
            onMouseDown={startResize}
          />
        )}
        <header className="sheet-head">
          {canBack && (
            <button className="rail-icon-btn sheet-back" onClick={onBack} title="Back (Esc)">
              ‹
            </button>
          )}
          {title}
          {loc != null && (
            <span className="sheet-loc" title={loc}>
              {loc}
            </span>
          )}
          {extra}
          <button className="rail-icon-btn sheet-close" onClick={onCloseAll} title="Close (Esc)">
            ✕
          </button>
        </header>
        <div className={`sheet-body sheet-body-${kind}${bodyClassName ? ` ${bodyClassName}` : ''}`}>{children}</div>
      </aside>
    </div>
  );
}
