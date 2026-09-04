// Fold regions from indentation, the way VS Code computes them when a language
// has no folding provider of its own (its `indentRangeProvider.ts`, minus the
// per-language `//#region` markers). A line starts a region when the lines under
// it are indented deeper than it is; the region runs to the last of those lines,
// so the line that closes the block (`}` back at the opening indent) stays in
// view when the region is folded. That is also what VS Code shows for languages
// that do have a provider: its TypeScript extension trims a range that ends on a
// closing bracket back one line for exactly this reading.
//
// Indentation is the one structural signal every text file has, so the same
// pass serves a Python module, a YAML manifest, a Markdown list and a TypeScript
// class alike, and it needs nothing from the language server the review may or
// may not have. The cost is that it is a guess about structure rather than a
// parse of it, and the fold controls should read as such: a region is only ever
// offered, never asserted.
//
// Everything here works in **rows** (0-based indices into whatever sequence of
// lines the caller shows), because the diff's rows are not a file's lines: a
// hunk is a window, the split layout pairs deletions against additions, and the
// caller decides which text a row is judged by. `start` is the row that stays
// visible and holds the control; `start + 1 .. end` are the rows a fold hides.

export type FoldRegion = { start: number; end: number; indent: number };

export type FoldOptions = {
  // How many columns a tab advances to, for comparing a tab-indented line with
  // a space-indented one. The renderer draws tabs at `--code-tab-size`.
  tabSize?: number;
  // Off-side languages (Python, YAML) end a block wherever the indentation
  // drops, with no closing token, so a blank line between two blocks belongs to
  // the block *before* it in reading order and is left out of the fold above.
  // For bracketed languages the blank line is inside the region, so folding
  // `function f() {` hides the blank line before `}` too. VS Code's languages
  // declare this per language (`folding.offSide` in their configuration).
  offSide?: boolean;
};

export const DEFAULT_TAB_SIZE = 4;

// hljs names of the languages whose blocks end on indentation alone (the ones
// VS Code's built-in language configurations mark `offSide`).
const OFF_SIDE_LANGS = new Set(['python', 'yaml', 'coffeescript', 'fsharp', 'markdown']);

export function offSideFor(lang: string | null): boolean {
  return lang != null && OFF_SIDE_LANGS.has(lang);
}

// The visual column the first non-blank character sits at, or -1 for a line
// that is blank or whitespace only.
export function indentLevel(text: string, tabSize = DEFAULT_TAB_SIZE): number {
  let indent = 0;
  let i = 0;
  for (; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 0x20) indent++;
    else if (ch === 0x09) indent = indent - (indent % tabSize) + tabSize;
    else break;
  }
  return i === text.length ? -1 : indent;
}

// The regions of `lines`, ascending by start row. Nested regions follow their
// parent (a parent always starts on an earlier row), and no two share a start.
//
// One pass from the bottom up, keeping a stack of the blocks still open above
// the current row, each with the row its indentation was last seen on
// (`endAbove`). A row indented less than the block on top of the stack closes
// every deeper block and becomes the start of a region reaching down to just
// above the nearest row at its own indent or shallower. Blank rows are skipped
// (an off-side language lets them pull `endAbove` up instead, see FoldOptions).
export function computeFoldRegions(lines: readonly string[], opts: FoldOptions = {}): FoldRegion[] {
  const tabSize = opts.tabSize ?? DEFAULT_TAB_SIZE;
  const offSide = opts.offSide ?? false;
  const out: FoldRegion[] = [];
  // The sentinel below every real block: shallower than any indent, "seen" one
  // row past the end, so the outermost region runs to the last row.
  const stack: { indent: number; endAbove: number }[] = [{ indent: -1, endAbove: lines.length }];
  for (let row = lines.length - 1; row >= 0; row--) {
    const indent = indentLevel(lines[row], tabSize);
    let top = stack[stack.length - 1];
    if (indent === -1) {
      if (offSide) top.endAbove = row;
      continue;
    }
    if (top.indent > indent) {
      do {
        stack.pop();
        top = stack[stack.length - 1];
      } while (top.indent > indent);
      const end = top.endAbove - 1;
      // A region has to hide at least one row to be worth a control.
      if (end - row >= 1) out.push({ start: row, end, indent });
    }
    if (top.indent === indent) top.endAbove = row;
    else stack.push({ indent, endAbove: row });
  }
  return out.reverse();
}

// The region starting on each row, for a renderer asking "does this row get a
// control?" per row.
export function foldStarts(regions: readonly FoldRegion[]): Map<number, FoldRegion> {
  const m = new Map<number, FoldRegion>();
  for (const r of regions) m.set(r.start, r);
  return m;
}

// Every row the folded regions hide: the rows after each folded start, up to
// and including its end. A region folded inside another folded region adds
// nothing new, and stays folded when the outer one opens again.
export function hiddenRows(regions: readonly FoldRegion[], folded: (r: FoldRegion) => boolean): Set<number> {
  const hidden = new Set<number>();
  for (const r of regions) {
    if (!folded(r)) continue;
    for (let row = r.start + 1; row <= r.end; row++) hidden.add(row);
  }
  return hidden;
}

// The regions that would hide `row` if folded: those it sits strictly inside.
// What has to open for a jump to that row to land on something visible.
export function regionsHiding(regions: readonly FoldRegion[], row: number): FoldRegion[] {
  return regions.filter((r) => r.start < row && row <= r.end);
}

// The regions nested inside `outer`, for folding or unfolding a block together
// with everything in it (Alt-click on the control, as in VS Code).
export function nestedIn(regions: readonly FoldRegion[], outer: FoldRegion): FoldRegion[] {
  return regions.filter((r) => r.start > outer.start && r.end <= outer.end);
}

// The fold set after a click on `region`'s control: folded if it was open, open
// if it was folded. With Alt held (`recursive`) every region nested inside it
// follows suit, which is VS Code's Alt-click. `keyOf` names a region in the set,
// since a caller with several row sequences (the diff, per hunk) keys them apart.
export function toggleFold<K>(
  folded: ReadonlySet<K>,
  regions: readonly FoldRegion[],
  region: FoldRegion,
  keyOf: (r: FoldRegion) => K,
  recursive: boolean,
): Set<K> {
  const next = new Set(folded);
  const wasFolded = folded.has(keyOf(region));
  for (const r of recursive ? [region, ...nestedIn(regions, region)] : [region]) {
    if (wasFolded) next.delete(keyOf(r));
    else next.add(keyOf(r));
  }
  return next;
}
