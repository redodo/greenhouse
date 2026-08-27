// React entry for the side-sheet-stack harness (harness-sheet-stack.html /
// screenshot-sheet-stack.sh). Mounts the REAL SheetStack (sheet-stack.tsx) with
// the REAL panels inside it — a peek (lsp-peek.tsx) and a whole file
// (FileSheet.tsx) — so what gets captured is the production geometry: one width
// for every kind, each covered level stepped 14px left, and the drag handle on
// the frontmost sheet's left edge that sets that width (sheets.tsx).
//
// Only the IPC underneath is stubbed: the LSP answers, the file bytes and the
// revision list come from the fixtures below instead of an indexed clone. Every
// push in the captured sequence is a real click on real markup (a peek's
// location path opens the file; an identifier in the file's code opens a deeper
// peek), which is the whole point — the trail is what the reviewer's clicks
// build, not something the harness assembles.
import React from 'react';
import { createRoot } from 'react-dom/client';
import SheetStack from '../src/renderer/src/sheet-stack';
import { renderSheetMarkdown } from '../src/renderer/src/markdown';
import type { SheetEntry } from '../src/renderer/src/sheets';
import { installStubApi } from './lib/stub-api';

const PROJECT_ID = 'greenhouse';

const SHEETS_TS = `// The side-sheet substrate: the vocabulary every docked-right sheet is
// written in, plus the chrome they all share.
export const SHEET_W_MIN = 420;

export function clampSheetWidth(w: number): number {
  const max = Math.max(SHEET_W_MIN, window.innerWidth - 120);
  return Math.min(Math.max(Math.round(w), SHEET_W_MIN), max);
}

// The width lives in a CSS variable, not React state: a drag repaints every
// sheet in the stack at once without re-rendering any of them.
export function applySheetWidth(w: number): void {
  document.documentElement.style.setProperty('--sheet-w', w + 'px');
}

export function SheetPanel(props: SheetPanelProps): React.ReactElement {
  const startResize = useSheetWidth();
  return (
    <div className="sheet-slot" style={{ '--stack-depth': props.depth }}>
      <aside className={'sheet-panel sheet-' + props.kind}>
        {props.active && <div className="sheet-resizer" onMouseDown={startResize} />}
        <header className="sheet-head">{props.title}</header>
        <div className="sheet-body">{props.children}</div>
      </aside>
    </div>
  );
}
`;

const STACK_TS = `import { clampSheetWidth, SheetPanel } from './sheets';

// One stack, holding entries of any kind: a peek, a deep dive, a whole file.
export function SheetStack({ initial }: { initial: SheetEntry }) {
  const [stack, setStack] = useState<SheetEntry[]>(() => [initial]);
  const width = clampSheetWidth(window.innerWidth / 3);
  const top = stack.length - 1;
  return stack.map((entry, i) => renderEntry(entry, { depth: top - i, width }));
}
`;

const FILES: Record<string, string> = {
  'app/src/renderer/src/sheets.tsx': SHEETS_TS,
  'app/src/renderer/src/sheet-stack.tsx': STACK_TS,
};

function lines(path: string): string[] {
  return (FILES[path] ?? '').split('\n');
}

// Where `clampSheetWidth` is defined and used across the two fixture files —
// what the stubbed language server answers with. The declaration, the import
// binding, and one indented call site, so the peek shows each kind of row.
const DEF = { path: 'app/src/renderer/src/sheets.tsx', line: 5, character: 16 };
const REFS = [
  DEF,
  { path: 'app/src/renderer/src/sheet-stack.tsx', line: 1, character: 9 },
  { path: 'app/src/renderer/src/sheet-stack.tsx', line: 6, character: 16 },
];

function withPreview(l: { path: string; line: number; character: number }) {
  // Trimmed exactly the way the orchestrator cuts previews (lsp.ts's
  // _addPreviews), so the harness matches production behavior: `character`
  // counts the untrimmed line, the preview text does not include the indent.
  return { ...l, preview: (lines(l.path)[l.line - 1] ?? '').trim().slice(0, 200) };
}

installStubApi({
  onEvent: () => () => {},
  lspQueryCodebase: async (_p, _rev, params) => ({
    status: 'ok',
    kind: params.kind,
    locations: (params.kind === 'definition' ? [DEF] : REFS).map(withPreview),
  }),
  readCodebaseFileLines: async (_p, _rev, path, fromLine = 1, count = 40) => {
    const all = lines(path);
    return { path, fromLine, totalLines: all.length, lines: all.slice(fromLine - 1, fromLine - 1 + count) };
  },
  readCodebaseFile: async (_p, path) => {
    const content = FILES[path];
    if (content == null) throw new Error(`no such file: ${path}`);
    return { path, size: content.length, truncated: false, binary: false, content };
  },
  listCodebaseRevisions: async () => ({ branches: ['main'], currentBranch: 'main' }),
});

const initial: SheetEntry = {
  kind: 'peek',
  source: { kind: 'codebase', projectId: PROJECT_ID, revision: null },
  target: { file: DEF.path, word: 'clampSheetWidth', line: DEF.line, character: DEF.character },
};

function Harness(): React.ReactElement {
  return (
    <>
      <div className="harness">
        <h2>Sheet stack harness</h2>
        <p className="muted">
          A peek is open over this page. Clicking a location path opens that whole file on the same stack; clicking an
          identifier in it peeks again.
        </p>
      </div>
      <SheetStack initial={initial} askable={false} renderMarkdown={renderSheetMarkdown} onClose={() => {}} />
    </>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <React.StrictMode>
    <Harness />
  </React.StrictMode>,
);
