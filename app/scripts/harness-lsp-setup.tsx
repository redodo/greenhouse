// React entry for the "no language server" harness (harness-lsp-setup.html /
// screenshot-lsp-setup.sh). Mounts the REAL SheetStack with the REAL PeekPanel
// (lsp-peek.tsx) in it, so what gets captured is the production sheet — only the
// IPC underneath is stubbed, and stubbed with *recorded* answers rather than
// invented ones: both payloads below are verbatim output of the real LspManager
// (orchestrator/src/lsp.js), run host-side against a scratch tree.
// The engine's answer is deliberately thin — one of three tagged shapes, no prose
// beyond an error's reason; all the copy on screen is the peek's own
// (LspSetupHelp in lsp-peek.tsx).
//   'unmapped'     — status 'no-server': a .zig file in a project that
//                    configures no server for it.
//   'notInstalled' — status 'error': a configured command whose binary isn't in
//                    the project's image, so it stays a one-liner.
// scripts/screenshot-lsp-setup.sh flips between them with window.harnessSetCase,
// and clicks through to the compose form the walkthrough's button opens.
import React from 'react';
import { createRoot } from 'react-dom/client';
import SheetStack from '../src/renderer/src/sheet-stack';
import NewRequestWindow from '../src/renderer/src/NewRequestWindow';
import { renderSheetMarkdown } from '../src/renderer/src/markdown';
import type { SheetEntry } from '../src/renderer/src/sheets';

type Case = 'unmapped' | 'notInstalled';

const RECORDED: Record<Case, Record<string, unknown>> = {
  "unmapped": {
    "status": "no-server",
    "ext": ".zig"
  },
  "notInstalled": {
    "status": "error",
    "reason": "greenhouse-no-such-lsp is not installed in this project's image — add it to .greenhouse/Containerfile (language \"typescript\")"
  }
};

const TARGET: Record<Case, { file: string; word: string; line: number; character: number }> = {
  unmapped: { file: 'src/main.zig', word: 'frobnicate', line: 1, character: 3 },
  notInstalled: { file: 'src/app.ts', word: 'Widget', line: 12, character: 9 },
};

let current: Case = 'unmapped';
// Spawning a real window is the main process's job, which a harness page has no
// business doing — so the button's `openNewRequest(projectId, prefill)` lands
// here instead and the harness renders the REAL compose form with exactly those
// values, the same way main.tsx does with the ones it reads back off the hash.
let onNewRequest: (projectId: string, prefill: { title?: string; text?: string }) => void = () => {};

(window as unknown as { api: Record<string, unknown> }).api = {
  onEvent: () => () => {},
  lspQuery: async () => RECORDED[current],
  // The button resolves the peeked task's project before opening the form.
  getTask: async () => ({ id: 'clone', project_id: 'p1' }),
  openNewRequest: (projectId: string, prefill: { title?: string; text?: string } = {}) =>
    onNewRequest(projectId, prefill),
  getConfig: async () => ({ settings: {}, accounts: [], models: ['opus', 'sonnet'], efforts: ['low', 'medium', 'high'], defaultModel: 'opus' }),
  getProject: async (id: string) => ({ id, name: 'greenhouse', host_gitdir: '/home/you/code/greenhouse/.git', last_used_branch: 'main' }),
  listBranches: async () => ['main'],
  listDirs: async () => [],
  readSourceFile: async (_source: unknown, path: string, fromLine = 1) => ({ fromLine, totalLines: 0, lines: [], path }),
};

function Harness(): React.ReactElement {
  const [kase, setCase] = React.useState<Case>(current);
  const [compose, setCompose] = React.useState<{ projectId: string; title: string; text: string } | null>(null);
  React.useEffect(() => {
    onNewRequest = (projectId, prefill) =>
      setCompose({ projectId, title: prefill.title ?? '', text: prefill.text ?? '' });
    (window as unknown as { harnessSetCase: (c: Case) => void }).harnessSetCase = (c) => {
      current = c;
      setCompose(null);
      setCase(c);
    };
  }, []);
  if (compose) {
    return (
      <NewRequestWindow
        projectId={compose.projectId}
        initialTitle={compose.title}
        initialText={compose.text}
      />
    );
  }
  const initial: SheetEntry = {
    kind: 'peek',
    source: { kind: 'task', taskId: `clone-${kase}` },
    target: TARGET[kase],
  };
  return (
    <>
      <div className="harness">
        <h2>
          {kase === 'unmapped'
            ? 'A language this project configures no server for'
            : 'A configured server the project image doesn\u2019t have (a failure, not a gap)'}
        </h2>
        <p className="muted">
          Peeking <code>{TARGET[kase].word}</code> in <code>{TARGET[kase].file}</code>.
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
