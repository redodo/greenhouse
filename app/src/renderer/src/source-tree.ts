import type { CodebaseSearchResponse, LspResult } from './env';
import type { FileTarget, LspSource } from './sheets';

// What a code surface can *do* with the tree it renders, resolved once from the
// plain `LspSource` it holds (sheets.tsx).
//
// The union itself has to stay a plain serializable value: it lives in React state,
// it is handed over IPC, and it keys caches. But every consumer used to re-derive
// behaviour from its `kind` tag — the peek's lookup, the file read, the image read,
// the string search, the cache key, the header label, whose drafts a snippet can go
// to — which meant a new kind of tree was a new arm in eight `if (source.kind ===
// …)` chains in six files, and nothing said which of them you had to remember.
//
// So the tag is destructured exactly once, here, into a table with one entry per
// kind. A surface calls `treeFor(source).readImage(path)` and never asks what it
// is looking at. Adding a kind is one entry; forgetting to handle it somewhere is
// no longer possible, because there is nowhere else to handle it.

export type SourceTree = {
  // The plain value back again, for the places that genuinely need it: a sheet
  // entry to push, an IPC call that takes the source itself.
  source: LspSource;
  // Stable identity for this tree, for cache keys, localStorage keys and React
  // effect deps. Distinct across kinds by construction.
  key: string;
  // What this tree is, for a sheet header.
  label: string;
  // How this tree names *itself* in a revision picker, where it is the entry that
  // isn't a project revision at all. Null for the Codebase tab's own source, which
  // has no such entry: it already *is* the project's tree at some revision.
  ownTree: { label: string; note: string } | null;
  // The task behind it, where there is one. Null for anything that isn't a
  // request's own work — which is what makes the deep dive (an agent, and
  // side_question rows) task-only without a check at the call site.
  taskId: string | null;
  // Whose drafts a selection from this tree can be added to. Async because a task
  // source carries only its task, and the project has to be looked up — one call,
  // and only when a menu is actually opened.
  projectId: () => Promise<string | null>;
  query: (params: {
    file: string;
    line: number;
    character: number;
    kind: 'definition' | 'references' | 'hover';
    queryId?: string;
  }) => Promise<LspResult>;
  readFile: (
    file: string,
    fromLine?: number,
    count?: number,
  ) => Promise<{ path: string; fromLine?: number; lines?: string[]; content?: string; totalLines: number }>;
  readImage: (file: string) => Promise<{ path: string; dataUrl: string }>;
  search: (query: string) => Promise<CodebaseSearchResponse>;
  // The file sheet that shows `path` out of *this* tree, so following a file
  // reference keeps the whole trail in one revision.
  fileTarget: (path: string, line?: number) => FileTarget;
};

// One entry per kind of tree. The only place any `LspSource` variant is taken
// apart — see the header above.
const TREES: { [K in LspSource['kind']]: (s: Extract<LspSource, { kind: K }>) => SourceTree } = {
  task: (s) => ({
    source: s,
    key: `task:${s.taskId}`,
    label: 'this request’s code',
    ownTree: { label: 'Task tree', note: 'the agent’s clone' },
    taskId: s.taskId,
    projectId: async () =>
      ((await window.api.getTask(s.taskId)) as { project_id?: string } | null)?.project_id ?? null,
    query: (params) => window.api.lspQuery(s, params),
    readFile: (file, fromLine, count) => window.api.readSourceFile(s, file, fromLine, count),
    readImage: (file) => window.api.readSourceImage(s, file),
    search: (query) => window.api.searchSource(s, query),
    fileTarget: (path, line) => ({ kind: 'review', source: s, path, line }),
  }),
  pr: (s) => ({
    source: s,
    key: `pr:${s.projectId}:${s.number}`,
    label: `PR #${s.number}`,
    ownTree: { label: 'PR head', note: `pull request #${s.number}` },
    // A PR has no agent and no clone of ours, so no deep dive — the same rule the
    // Codebase tab already lives under (design/side-sheets.md).
    taskId: null,
    projectId: async () => s.projectId,
    query: (params) => window.api.lspQuery(s, params),
    readFile: (file, fromLine, count) => window.api.readSourceFile(s, file, fromLine, count),
    readImage: (file) => window.api.readSourceImage(s, file),
    search: (query) => window.api.searchSource(s, query),
    fileTarget: (path, line) => ({ kind: 'review', source: s, path, line }),
  }),
  codebase: (s) => ({
    source: s,
    key: `codebase:${s.projectId}:${s.revision ?? ''}`,
    label: s.revision ? `codebase @ ${s.revision}` : 'codebase',
    ownTree: null,
    taskId: null,
    projectId: async () => s.projectId,
    query: (params) => window.api.lspQueryCodebase(s.projectId, s.revision, params),
    readFile: (file, fromLine, count) =>
      window.api.readCodebaseFileLines(s.projectId, s.revision, file, fromLine, count),
    readImage: (file) => window.api.readCodebaseImage(s.projectId, file, s.revision),
    search: (query) => window.api.searchCodebase(s.projectId, query, s.revision),
    fileTarget: (path, line) => ({ kind: 'repo', projectId: s.projectId, path, revision: s.revision, line }),
  }),
};

// The tree `source` points at. Cheap (it only closes over the source), so callers
// are free to call it per render — but memoize it where its identity is an effect
// dep, since a fresh object each render would re-trigger the effect.
export function treeFor(source: LspSource): SourceTree {
  return (TREES[source.kind] as (s: LspSource) => SourceTree)(source);
}
