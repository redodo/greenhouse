import React from 'react';
import { createPortal } from 'react-dom';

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

// The tree a code lookup runs against. The review view reads a task's reviewed
// clone; the Codebase tab reads a project's working tree (or a revision of it).
// Both drive the exact same sheets — only which IPC backs the lookup and the
// file reads differs, so it's captured here rather than forked.
export type LspSource =
  | { kind: 'task'; taskId: string }
  | { kind: 'codebase'; projectId: string; revision: string | null };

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
//  - `task`: a file in a task's reviewed clone (the tree the diff and the LSP
//    index are built from), read via readTaskFile. No revision selector: the
//    revision *is* the task's head.
//  - `attachment`: a frozen, non-revisioned Markdown snapshot — a human-attached
//    `.md` file, or a doc referenced before doc links went revision-aware.
// `line`, when set, is scrolled to and marked on open (a peek's location row
// opening the file it points into).
export type FileTarget =
  | { kind: 'attachment'; url: string; title: string; isPath: boolean }
  | { kind: 'repo'; projectId: string; path: string; revision: string | null; line?: number }
  | { kind: 'task'; taskId: string; path: string; line?: number };

// Passed to a repo/task file's own rendered Markdown so a plain relative link
// inside it — e.g. `[see also](../other.md)` in the raw file, never rewritten
// to a `repo-file://` URL — can resolve against the doc it's actually in, at
// the same revision.
export type FileLinkContext = { projectId: string; revision: string | null; dir: string };

// Which tree a file sheet's own code body looks things up in — so the code
// inside a file sheet is as clickable as the code in the diff that opened it.
// An attachment is a detached snapshot with no tree behind it.
export function fileTargetSource(target: FileTarget): LspSource | null {
  switch (target.kind) {
    case 'repo':
      return { kind: 'codebase', projectId: target.projectId, revision: target.revision };
    case 'task':
      return { kind: 'task', taskId: target.taskId };
    default:
      return null;
  }
}

// The file sheet that shows `path` as read from the tree `source` points at, so
// following a file reference keeps the whole trail in one revision.
export function fileTargetFor(source: LspSource, path: string, line?: number): FileTarget {
  return source.kind === 'task'
    ? { kind: 'task', taskId: source.taskId, path, line }
    : { kind: 'repo', projectId: source.projectId, path, revision: source.revision, line };
}

// ---- One level of the stack ------------------------------------------------

// A peek and a deep dive carry the tree they were opened against, rather than
// inheriting the stack's: a stack can wander across trees (a task diff → a peek
// → a doc link → that project's file at some commit), and a sheet must look
// things up in the tree its own code came from.
export type SheetEntry =
  | { kind: 'peek'; target: LspTarget; source: LspSource }
  | { kind: 'ask'; target: AskSelection; source: LspSource }
  | { kind: 'file'; target: FileTarget };

// What any sheet (or any surface that opened one) can open *next*, on the same
// stack. Handed down through SheetContext rather than threaded as callbacks
// through every intermediate component, because the things that want to open a
// sheet sit arbitrarily deep — a location row inside a section inside a peek, a
// Markdown link inside a chat message inside a deep dive.
export type SheetApi = {
  peek: (target: LspTarget, source: LspSource) => void;
  file: (target: FileTarget) => void;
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
  ask: ((target: AskSelection) => void) | null;
};

export function codeSheets(sheets: SheetApi | null, source: LspSource | null): CodeSheets | null {
  if (!sheets || !source) return null;
  return {
    peek: (target) => sheets.peek(target, source),
    file: (path, line) => sheets.file(fileTargetFor(source, path, line)),
    ask: sheets.ask && source.kind === 'task' ? (target) => sheets.ask!(target, source) : null,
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

// ---- Shared chrome --------------------------------------------------------

// The scrim every sheet stack sits on: one fixed backdrop, portaled to the body
// so it escapes whatever scroll container opened it, dismissing the whole stack
// on a click of the exposed left strip.
export function SheetScrim({
  closing,
  onDismiss,
  children,
}: {
  closing: boolean;
  onDismiss: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  return createPortal(
    <div className={`sheet-backdrop sheet-scrim ${closing ? 'closing' : ''}`} onMouseDown={onDismiss}>
      {children}
    </div>,
    document.body,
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
  // Width + body variant, emitted as `sheet-<kind>` / `sheet-body-<kind>`. Not a
  // visual detail the caller can pick freely — the kinds are the sheet kinds, so
  // a peek is always as wide as another peek.
  kind: 'peek' | 'file' | 'check';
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
        role="dialog"
        aria-label={ariaLabel}
      >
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
