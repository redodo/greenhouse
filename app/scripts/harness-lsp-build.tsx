// React entry for the "peek waits out the project image build" harness
// (harness-lsp-build.html / screenshot-lsp-build.sh). Mounts the REAL SheetStack
// with the REAL PeekPanel (lsp-peek.tsx) in it, so what gets captured is the
// production sheet — only the IPC underneath is stubbed, and stubbed with
// *recordings* rather than invented text:
//
//   BUILD — a verbatim `podman build` log, recorded through the new streaming
//     path itself (podman.js's ensureProjectImage with an `onLog`), building a
//     language-server layer of exactly the shape a project's
//     `.greenhouse/Containerfile` has (`RUN npm install -g bash-language-server@5
//     vscode-langservers-extracted@4` / `pyright@1`). Its base image is the one
//     the recording machine had rather than greenhouse-agent:real, so the FROM
//     line names node:22-alpine; every line, and the ms it arrived at, is what
//     podman actually printed. The build took 19.3s cold.
//   ANSWER — the lookup that follows, from the same LspManager recording
//     harness-dep-peek.tsx uses (real engine, host mode, `useCallback` on line 1
//     of App.tsx with dependencies present).
//
// The status events replay the way the engine emits them: the whole tail of the
// log each time (LspManager#_imageLog), then the phases that follow a build —
// container, server, indexing, query — and then the answer. window.harnessPlay
// starts the replay, at whatever speed the capture script asks for.
import React from 'react';
import { createRoot } from 'react-dom/client';
import SheetStack from '../src/renderer/src/sheet-stack';
import { renderSheetMarkdown } from '../src/renderer/src/markdown';
import type { SheetEntry } from '../src/renderer/src/sheets';
import type { LspResult, LspStatus } from '../src/renderer/src/env';
import { installStubApi } from './lib/stub-api';

// [ms since the build started, the line podman printed].
const BUILD: [number, string][] = [
  [23, 'STEP 1/3: FROM docker.io/library/node:22-alpine'],
  [38, 'STEP 2/3: RUN npm install -g bash-language-server@5 vscode-langservers-extracted@4'],
  [3865, 'added 72 packages in 4s'],
  [3865, '14 packages are looking for funding'],
  [3865, '  run `npm fund` for details'],
  [3866, 'npm notice'],
  [3866, 'npm notice New major version of npm available! 10.9.8 -> 12.0.2'],
  [3866, 'npm notice Changelog: https://github.com/npm/cli/releases/tag/v12.0.2'],
  [3866, 'npm notice To update run: npm install -g npm@12.0.2'],
  [3866, 'npm notice'],
  [9560, '--> dfdc917c82c'],
  [9570, 'STEP 3/3: RUN npm install -g pyright@1'],
  [13360, 'added 1 package in 4s'],
  [13420, 'COMMIT docker.io/library/node:22-alpine-project-2c6b3dc604c4'],
  [18610, '--> a9f10ca8396'],
  [18611, 'Successfully tagged docker.io/library/node:22-alpine-project-2c6b3dc604c4'],
  [19269, 'a9f10ca8396ba59c618cb12d37b157a610e6d7c5b57aad0cd29c62f4019d0773'],
];

// What the engine reports once the image is there, in order, with the gap after
// each (ms) — a cold container start, then the server, then its first index.
const AFTER: [LspStatus['phase'], number][] = [
  ['container', 2200],
  ['server', 900],
  ['indexing', 2600],
  ['query', 700],
];

const FILE = 'app/src/renderer/src/App.tsx';
const IMPORT_LINE =
  "import React, { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';";
const USAGES = [
  { path: FILE, line: 1, character: 16, preview: IMPORT_LINE },
  { path: FILE, line: 543, character: 24, preview: 'const clearPopReset = useCallback((key: string) => {' },
  { path: FILE, line: 550, character: 22, preview: 'const toggleGroup = useCallback(' },
  {
    path: FILE,
    line: 827,
    character: 20,
    preview: 'const selectRow = useCallback((id: string) => setSelected((cur) => (cur === id ? null : id)), []);',
  },
  {
    path: FILE,
    line: 828,
    character: 24,
    preview: 'const openRowWindow = useCallback((id: string) => window.api.openTaskWindow(id), []);',
  },
  { path: FILE, line: 1081, character: 28, preview: 'const toggleCodebaseDir = useCallback(' },
  { path: FILE, line: 1097, character: 29, preview: 'const selectCodebaseFile = useCallback((path: string) => {' },
];
const DECL = {
  path: 'app/node_modules/@types/react/index.d.ts',
  line: 2069,
  character: 13,
  preview: 'function useCallback<T extends Function>(callback: T, deps: DependencyList): T;',
};
const ANSWER: Record<string, LspResult> = {
  definition: { status: 'ok', kind: 'definition', locations: [DECL] },
  references: { status: 'ok', kind: 'references', locations: [...USAGES, DECL] },
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// The renderer's own event bus, as the preload gives it to it: one listener, and
// the harness pushes `lsp:status` at it.
const listeners = new Set<(evt: { name: string; data: unknown }) => void>();
// Resolved when the replay reaches the answer, so both of the peek's queries
// (definition and references) hang for exactly as long as the engine would.
let answered: () => void = () => {};
const waiting = new Promise<void>((r) => { answered = r; });
let queryId = '';

installStubApi({
  onEvent: (cb) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
  lspQuery: async (_source, params) => {
    queryId = params.queryId as string;
    await waiting;
    return ANSWER[params.kind as string];
  },
  readSourceFile: async (_source, path, fromLine = 1) => ({ fromLine, totalLines: 0, lines: [], path }),
});

function emit(status: Omit<LspStatus, 'queryId'>): void {
  for (const cb of listeners) cb({ name: 'lsp:status', data: { queryId, ...status } });
}

// Replay the recording at `speed`× its recorded rate (1 = real time).
async function play(speed = 1): Promise<void> {
  emit({ phase: 'image' });
  let at = 0;
  const tail: string[] = [];
  for (const [ms, line] of BUILD) {
    await sleep(Math.max(0, (ms - at) / speed));
    at = ms;
    tail.push(line);
    emit({ phase: 'image', log: tail.join('\n') });
  }
  for (const [phase, gap] of AFTER) {
    await sleep(gap / speed);
    emit({ phase });
  }
  await sleep(500 / speed);
  answered();
}

function Harness(): React.ReactElement {
  React.useEffect(() => {
    (window as unknown as { harnessPlay: (speed?: number) => Promise<void> }).harnessPlay = play;
  }, []);
  const initial: SheetEntry = {
    kind: 'peek',
    source: { kind: 'task', taskId: 'clone-building' },
    target: { file: FILE, word: 'useCallback', line: 1, character: 16 },
  };
  return (
    <>
      <div className="harness">
        <h2>A peek on a project whose image is still being built</h2>
        <p className="muted">
          Peeking <code>useCallback</code> in <code>App.tsx</code>, in a project no task has built an
          image for yet. The sheet waits for the build and shows it.
        </p>
      </div>
      <SheetStack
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
