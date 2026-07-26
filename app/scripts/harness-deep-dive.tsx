// React entry for the "Deep dive: ask agent about this" harness
// (harness-deep-dive.html / screenshot-deep-dive.sh). Mounts the REAL LspSheet
// (src/renderer/src/lsp-peek.tsx) — the peek stack, the selection gesture, the
// floating ask button, and the REAL chat sheet it pushes
// (src/renderer/src/DeepDiveSheet.tsx) — so the whole select → ask → answer
// flow can be driven and captured without a live orchestrator, container or
// language server.
//
// Everything downstream of the stubbed `window.api` is production code. The
// stub plays the orchestrator's part: it keeps a side-question chat in memory,
// and when one is asked it answers a beat later and pushes the same
// `side_question:updated` event the real orchestrator emits when the agent's
// answer_side_question signal lands — so the sheet's "Thinking…" → answer
// transition is the real one, driven the real way.
//
// Rendered inside <React.StrictMode>, matching how the real app mounts
// (main.tsx) — see harness-image-flip.tsx for why that's load-bearing for
// animation capture.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { LspSheet, type LspTarget } from '../src/renderer/src/lsp-peek';

const FILE = 'orchestrator/src/proxy.js';

// The file the peek reads its snippets out of (readTaskFile serves windows of
// it, exactly as the orchestrator does off the task's clone).
const LINES = `// Package-index proxy.
//
// A project declares its indexes in .greenhouse/proxy.json; the router is
// (re)started fresh whenever that file changes, on a port that only has to
// survive as long as the orchestrator process itself.

// The client-side env var(s) that point a task's toolchain at this task's
// already-running proxy router — driven entirely by each proxy entry's own
// \`env\` templates, so this has zero built-in knowledge of any particular
// ecosystem. \`baseUrl\` is \`http://host.containers.internal:<port>\` (or
// \`127.0.0.1:<port>\` in a test harness) — the orchestrator-allocated proxy
// port for this task, reachable with zero extra container network config.
// Two proxies templating the SAME env var name
// (e.g. two Python indexes both wanting \`UV_INDEX\`) are merged
// space-separated, the shape uv/pip/etc. already expect for a multi-value
// env var — the templates don't need to know about each other.
export function proxyEnvVars(proxies, baseUrl) {
  const merged = new Map(); // envVarName -> value[]
  for (const proxy of proxies) {
    const proxyUrl = \`\${baseUrl}/\${proxy.name}\`;
    for (const [key, template] of Object.entries(proxy.env)) {
      const value = interpolate(template, { PROXY_URL: proxyUrl });
      merged.set(key, [...(merged.get(key) || []), value]);
    }
  }
  const env = {};
  for (const [key, values] of merged) env[key] = values.join(' ');
  return env;
}

// Flatten the same map into \`podman exec -e K=V\` arguments, for a container
// that is already running and whose env therefore can't be changed at
// creation time.
export function proxyExecEnvArgs(proxies, baseUrl) {
  return Object.entries(proxyEnvVars(proxies, baseUrl)).flatMap(([k, v]) => ['-e', \`\${k}=\${v}\`]);
}
`.split('\n');

const DEF_LINE = 17; // `export function proxyEnvVars(...)`
const REF_LINE = 35; // the call inside proxyExecEnvArgs

type Msg = { id: string; author: 'human' | 'agent'; body: string; turn_id: string | null; created_at: number };
type Question = {
  id: string;
  task_id: string;
  file: string;
  start_line: number;
  end_line: number;
  snippet: string;
  head_commit: string | null;
  created_at: number;
  updated_at: number;
  messages: Msg[];
};

const questions: Question[] = [];
const listeners: ((evt: { name: string; data: unknown }) => void)[] = [];
const emit = (): void => {
  for (const cb of listeners) cb({ name: 'side_question:updated', data: { taskId: 'demo' } });
};

const ANSWER =
  "Because they're not competing — they're two entries of one multi-value variable. " +
  '`UV_INDEX` (like `PIP_EXTRA_INDEX_URL`) is space-separated by design, so uv walks each URL in ' +
  'order until a package resolves. Erroring would make the common case — a private index plus the ' +
  'public one as fallback — impossible to express.\n\n' +
  'The merge is deliberately dumb: it never parses the value, so a template for some ecosystem I ' +
  "haven't heard of still works as long as that ecosystem also splits on spaces.";

(window as unknown as { api: Record<string, unknown> }).api = {
  lspQuery: async (_taskId: string, params: { kind: string }) => {
    if (params.kind === 'definition') {
      return {
        supported: true,
        kind: 'definition',
        locations: [{ path: FILE, line: DEF_LINE, character: 16, preview: LINES[DEF_LINE - 1] }],
      };
    }
    return {
      supported: true,
      kind: 'references',
      locations: [
        { path: FILE, line: DEF_LINE, character: 16, preview: LINES[DEF_LINE - 1] },
        { path: FILE, line: REF_LINE, character: 24, preview: LINES[REF_LINE - 1] },
      ],
    };
  },
  readTaskFile: async (_taskId: string, _file: string, from = 1, count = 5) => ({
    path: FILE,
    fromLine: from,
    lines: LINES.slice(from - 1, from - 1 + count),
    totalLines: LINES.length,
  }),
  listSideQuestions: async () => JSON.parse(JSON.stringify(questions)),
  askSideQuestion: async (a: {
    questionId?: string;
    file: string;
    startLine: number;
    endLine: number;
    snippet: string;
    body: string;
  }) => {
    let q = questions.find(
      (x) => x.id === a.questionId || (x.file === a.file && x.start_line === a.startLine && x.end_line === a.endLine),
    );
    if (!q) {
      q = {
        id: 'q1', task_id: 'demo', file: a.file, start_line: a.startLine, end_line: a.endLine,
        snippet: a.snippet, head_commit: 'a99ea30', created_at: Date.now(), updated_at: Date.now(), messages: [],
      };
      questions.push(q);
    }
    q.messages.push({ id: `m${q.messages.length}`, author: 'human', body: a.body, turn_id: 't1', created_at: Date.now() });
    emit();
    // The agent's turn: scheduled, run, answered. The delay stands in for it.
    setTimeout(() => {
      q!.messages.push({ id: `m${q!.messages.length}`, author: 'agent', body: ANSWER, turn_id: 't1', created_at: Date.now() });
      emit();
    }, 2600);
    return { questionId: q.id, turnId: 't1' };
  },
  onEvent: (cb: (evt: { name: string; data: unknown }) => void) => {
    listeners.push(cb);
    return () => listeners.splice(listeners.indexOf(cb), 1);
  },
};

const target: LspTarget = {
  file: FILE,
  word: 'proxyEnvVars',
  line: REF_LINE,
  character: 24,
};

function Harness(): React.ReactElement {
  return (
    <>
      <div className="harness">
        <div className="harness-hint">
          Files changed · <code>{FILE}</code>
        </div>
      </div>
      <LspSheet source={{ kind: 'task', taskId: 'demo' }} target={target} onClose={() => {}} />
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
