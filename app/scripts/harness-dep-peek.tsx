// React entry for the "definition of something imported from a dependency"
// harness (harness-dep-peek.html / screenshot-dep-peek.sh). Mounts the REAL
// SheetStack with the REAL PeekPanel (lsp-peek.tsx) in it, so what gets captured
// is the production sheet — only the IPC underneath is stubbed.
//
// And it is stubbed with *recorded* answers, not invented ones: both cases below
// are verbatim output of the real LspManager (orchestrator/src/lsp.ts), run
// host-side (GREENHOUSE_LSP_HOST=1) against this repo and asked for the definition
// of `useCallback` at app/src/renderer/src/App.tsx:1 — the exact click the
// request's screenshot shows answering itself. The only difference between them
// is whether `app/node_modules` was present in the tree:
//   'missing'   — the shape a task's clone is in when its agent never ran an
//                 install: the server can't resolve `react`, and the peek passes
//                 on what it said about it.
//   'installed' — the same click with dependencies there: the lookup walks
//                 straight through the import into the dependency's own .d.ts,
//                 which is the answer to "do we stop at the app boundary?".
// scripts/screenshot-dep-peek.sh flips between them with window.harnessSetCase.
import React from 'react';
import { createRoot } from 'react-dom/client';
import SheetStack from '../src/renderer/src/sheet-stack';
import { renderSheetMarkdown } from '../src/renderer/src/markdown';
import type { SheetEntry } from '../src/renderer/src/sheets';
import type { LspResult } from '../src/renderer/src/env';
import { installStubApi } from './lib/stub-api';

const FILE = 'app/src/renderer/src/App.tsx';
const IMPORT_LINE = "import React, { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';";

// The usages, identical in both recordings (they're all in the clicked file).
const USAGES = [
  { path: FILE, line: 1, character: 16, preview: IMPORT_LINE },
  { path: FILE, line: 543, character: 24, preview: 'const clearPopReset = useCallback((key: string) => {' },
  { path: FILE, line: 550, character: 22, preview: 'const toggleGroup = useCallback(' },
  { path: FILE, line: 827, character: 20, preview: 'const selectRow = useCallback((id: string) => setSelected((cur) => (cur === id ? null : id)), []);' },
  { path: FILE, line: 828, character: 24, preview: 'const openRowWindow = useCallback((id: string) => window.api.openTaskWindow(id), []);' },
  { path: FILE, line: 1081, character: 28, preview: 'const toggleCodebaseDir = useCallback(' },
  { path: FILE, line: 1097, character: 29, preview: 'const selectCodebaseFile = useCallback((path: string) => {' },
  { path: FILE, line: 1103, character: 26, preview: 'const openCodebaseHit = useCallback((path: string, line: number) => {' },
  { path: FILE, line: 1110, character: 33, preview: 'const changeCodebaseRevision = useCallback(' },
];
const DECL = {
  path: 'app/node_modules/@types/react/index.d.ts',
  line: 2069,
  character: 13,
  preview: 'function useCallback<T extends Function>(callback: T, deps: DependencyList): T;',
};

type Case = 'missing' | 'installed';

const RECORDED: Record<Case, Record<string, LspResult>> = {
  missing: {
    definition: {
      status: 'ok',
      kind: 'definition',
      locations: [],
      note: "The language server can't resolve this import: Cannot find module 'react' or its corresponding type declarations.",
    },
    references: { status: 'ok', kind: 'references', locations: USAGES },
  },
  installed: {
    definition: { status: 'ok', kind: 'definition', locations: [DECL] },
    references: {
      status: 'ok',
      kind: 'references',
      locations: [...USAGES, DECL],
    },
  },
};

let current: Case = 'missing';

installStubApi({
  onEvent: () => () => {},
  lspQuery: async (_source, params) => RECORDED[current][params.kind],
  // Nothing in the captured states expands a location row, so no file bytes are
  // read — and inventing any would be the one thing this harness must not do.
  readSourceFile: async (_source, path, fromLine = 1) => ({ fromLine, totalLines: 0, lines: [], path }),
});

function Harness(): React.ReactElement {
  const [kase, setCase] = React.useState<Case>(current);
  React.useEffect(() => {
    (window as unknown as { harnessSetCase: (c: Case) => void }).harnessSetCase = (c) => {
      current = c;
      setCase(c);
    };
  }, []);
  const initial: SheetEntry = {
    kind: 'peek',
    // The taskId differs per case so the panel's fetch effect re-runs on a flip.
    source: { kind: 'task', taskId: `clone-${kase}` },
    target: { file: FILE, word: 'useCallback', line: 1, character: 16 },
  };
  return (
    <>
      <div className="harness">
        <h2>{kase === 'missing' ? 'An import the server can\u2019t resolve' : 'Imported from an installed dependency'}</h2>
        <p className="muted">
          Peeking <code>useCallback</code> on line 1 of <code>App.tsx</code>, in a reviewed tree{' '}
          {kase === 'missing' ? 'with no ' : 'with '}
          <code>node_modules</code> in it.
        </p>
      </div>
      <SheetStack
        key={kase}
        initial={initial}
        askable={false}
        renderMarkdown={renderSheetMarkdown}
        onClose={() => {}}
      />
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
