// React entry for the commit-by-commit peek harness
// (harness-lsp-commit-peek.html / screenshot-lsp-commit-peek.sh). Mounts the
// REAL ReviewView on a single commit's diff, so the capture clicks a real
// identifier in a real diff row and gets the production peek sheet, with only
// the IPC underneath stubbed.
//
// And it is stubbed with *recorded* answers, not invented ones: everything in
// `window.__COMMIT_PEEK__` comes out of scripts/lsp-commit-peek-seed.mjs, which
// builds a two-commit branch, asks orchestrator/src/git.ts for that commit's own
// diff and for its line map to head, and asks a real
// typescript-language-server, over the real head tree, for the definition and
// references at each of the two positions below. `lspQuery` here answers from
// that recording by the position it is asked about, so what a case shows is what
// a language server really says about the line that case sends.
//
// The two cases differ in one thing, the `headLineMap` answer:
//   'unmapped': the identity map, which is what the click effectively sent
//               before this change: the commit's own line number, taken for a
//               line of the tree. The sheet is titled with the word under the
//               pointer and filled with the symbol that line holds at head.
//   'mapped':   the real map, so the click asks about the line the tree has
//               the clicked identifier on.
// scripts/screenshot-lsp-commit-peek.sh flips between them with
// window.harnessSetCase.
import React from 'react';
import { createRoot } from 'react-dom/client';
import ReviewView from '../src/renderer/src/ReviewView';
import { makeCommit, makeReview, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { DiffFile, LineMap, LspResult, Review } from '../src/renderer/src/env';

type Recorded = Record<string, { definition: LspResult; references: LspResult }>;
type Data = {
  file: string;
  commits: { sha: string; subject: string }[];
  diff: { files: DiffFile[] };
  map: LineMap;
  word: string;
  clickedLine: number;
  treeLine: number;
  column: number;
  commitLines: string[];
  headLines: string[];
  recorded: Recorded;
};

const DATA: Data = (window as unknown as { __COMMIT_PEEK__: Data }).__COMMIT_PEEK__;
const TASK_ID = 'demo-task';
const [REVIEWED, HEAD] = DATA.commits;
const SOURCE = { kind: 'task' as const, taskId: TASK_ID };

type Case = 'unmapped' | 'mapped';
const IDENTITY: LineMap = { path: DATA.file, segments: [{ from: 1, to: null, delta: 0 }] };
let current: Case = 'unmapped';

const review = (): Review =>
  makeReview({
    task: makeTask({ id: TASK_ID, title: 'Count renders', head_commit: HEAD.sha }),
    diff: { files: JSON.parse(JSON.stringify(DATA.diff.files)) },
    commits: DATA.commits.map((c) => makeCommit({ sha: c.sha, shortSha: c.sha.slice(0, 7), subject: c.subject })),
    headCommit: HEAD.sha,
  });

installStubApi({
  onEvent: () => () => {},
  getConfig: async () => ({ settings: {} }) as never,
  getReview: async () => review(),
  getDiff: async (_source, ref) => ({ ref, files: JSON.parse(JSON.stringify(DATA.diff.files)) }),
  // The diff's own syntax highlighting reads the whole file at the commit it is
  // showing (diff-highlight.ts), which is that commit's version of it.
  getDiffContext: async (_source, _ref, _file, fromLine = 1, count = 1) => ({
    lines: DATA.commitLines.slice(fromLine - 1, fromLine - 1 + count),
  }),
  listSideQuestions: async () => [],
  headLineMap: async () => (current === 'mapped' ? DATA.map : IDENTITY),
  lspQuery: async (_source, params) => {
    const at = DATA.recorded[String(params.line + 1)];
    if (!at || params.character !== DATA.column) return { status: 'ok', kind: params.kind, locations: [] };
    return params.kind === 'references' ? at.references : at.definition;
  },
  // The peek's snippets are read out of the tree, which is the head one.
  readSourceFile: async (_source, path, fromLine, count) =>
    fromLine == null
      ? { path, content: DATA.headLines.join('\n'), totalLines: DATA.headLines.length }
      : {
          path,
          fromLine,
          lines: DATA.headLines.slice(fromLine - 1, fromLine - 1 + (count ?? 1)),
          totalLines: DATA.headLines.length,
        },
});

function Harness(): React.ReactElement {
  const [kase, setCase] = React.useState<Case>(current);
  React.useEffect(() => {
    (window as unknown as { harnessSetCase: (c: Case) => void }).harnessSetCase = (c) => {
      current = c;
      setCase(c);
    };
  }, []);
  return (
    <>
      <div className="harness">
        <h2>
          Reviewing <code>{REVIEWED.subject}</code>, one commit of two
        </h2>
        <p className="muted">
          {kase === 'unmapped' ? (
            <>
              Clicking <code>{DATA.word}</code> on line {DATA.clickedLine} sends that line number as it stands, so the
              language server answers about line {DATA.clickedLine} of the tree at head.
            </>
          ) : (
            <>
              Clicking <code>{DATA.word}</code> on line {DATA.clickedLine} asks about line {DATA.treeLine}, where the
              tree at head has it.
            </>
          )}
        </p>
      </div>
      <div className="detail">
        <ReviewView key={kase} source={SOURCE} tab="files" view={REVIEWED.sha} setView={() => {}} onOpenCommit={() => {}} />
      </div>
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
