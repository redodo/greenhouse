// React entry for the "no language server" harness (harness-lsp-setup.html /
// screenshot-lsp-setup.sh). Mounts the REAL SheetStack with the REAL PeekPanel
// (lsp-peek.tsx) in it, so what gets captured is the production sheet — only the
// IPC underneath is stubbed, and stubbed with *recorded* answers rather than
// invented ones. Every payload below is verbatim output of the real engine, run
// host-side against this very repo: the two lookups come from `LspManager#query`
// (orchestrator/src/lsp.ts) handed this repo's own `.greenhouse/lsp.json`, and
// the matches from `searchWorkingTree` (orchestrator/src/git.ts), the same
// ripgrep call the sheet's fallback makes.
// The engine's answer is deliberately thin — one of three tagged shapes, no prose
// beyond an error's reason; all the copy on screen is the peek's own
// (NoServerFallback / LspSetupHelp in lsp-peek.tsx).
//   'unmapped'     — status 'no-server': a prompt template (.njk) in a project
//                    that configures no server for it, where the sheet answers
//                    with a text search for the clicked word and offers the setup.
//   'notInstalled' — status 'error': a configured command whose binary isn't in
//                    the project's image, so it stays a one-liner.
// scripts/screenshot-lsp-setup.sh flips between them with window.harnessSetCase,
// expands the walkthrough, and clicks through to the compose form its button
// opens.
import React from 'react';
import { createRoot } from 'react-dom/client';
import SheetStack from '../src/renderer/src/sheet-stack';
import RequestWindow from '../src/renderer/src/RequestWindow';
import { makeTask } from '../src/renderer/src/test-fixtures';
import type { Task } from '../src/renderer/src/env';
import { renderSheetMarkdown } from '../src/renderer/src/markdown';
import type { SheetEntry } from '../src/renderer/src/sheets';
import type { CodebaseSearchResponse } from '../src/renderer/src/env';

type Case = 'unmapped' | 'notInstalled';

const RECORDED: Record<Case, Record<string, unknown>> = {
  "unmapped": {
    "status": "no-server",
    "ext": ".njk"
  },
  "notInstalled": {
    "status": "error",
    "reason": "greenhouse-no-such-lsp is not installed in this project's image — add it to .greenhouse/Containerfile (language \"typescript\")"
  }
};

const TARGET: Record<Case, { file: string; word: string; line: number; character: number }> = {
  unmapped: {
    file: 'orchestrator/prompts/reasons/review_batch.njk',
    word: 'reply_to_comment',
    line: 6,
    character: 38,
  },
  notInstalled: { file: 'src/app.ts', word: 'Widget', line: 12, character: 9 },
};

// What ripgrep answers for that word over this repo. It is the whole of what the
// fallback shows, and the reason the unmapped case is a real file in a real tree:
// a name a reviewer meets in a template and can chase by searching for it.
//
// It is a snapshot of the answer at the moment it was taken, and it stays one:
// every row below contains the word, so a re-record over the current tree would
// find this array as well and grow by its own length each time.
const RECORDED_SEARCH: CodebaseSearchResponse = {
  truncated: false,
  fileMatches: [],
  results: [
  {"path": "CLAUDE.md", "line": 395, "text": "  then frees the concurrency slot. Non-terminal tools (`reply_to_comment`,", "ranges": [[56, 72]]},
  {"path": "CLAUDE.md", "line": 593, "text": "  `reply_to_comment`) so the human can see the result without", "ranges": [[3, 19]]},
  {"path": "app/scripts/harness-review.tsx", "line": 514, "text": "  \"> (`reply_to_comment` / `dispute_comment`) mutate the\",", "ranges": [[7, 23]]},
  {"path": "app/src/renderer/src/RequestDetail.tsx", "line": 257, "text": "          recorded before f8d3f35, when submit_for_review/reply_to_comment still", "ranges": [[58, 74]]},
  {"path": "design/mcp-contract.md", "line": 80, "text": "| `reply_to_comment`      | non-terminal |", "ranges": [[3, 19]]},
  {"path": "design/mcp-contract.md", "line": 306, "text": "// reply_to_comment \u2014 threads a reply, whether or not the agent changed code", "ranges": [[3, 19]]},
  {"path": "design/mcp-contract.md", "line": 514, "text": "  \u21b3 reply_to_comment(c1, \"fixed \u2014 see the commit\")  [non-terminal]", "ranges": [[4, 20]]},
  {"path": "design/mcp-contract.md", "line": 516, "text": "  \u21b3 reply_to_comment(c3, \"handled in c1's fix\")    [non-terminal]", "ranges": [[4, 20]]},
  {"path": "design/mcp-contract.md", "line": 530, "text": "`submit_for_review.reply`, `reply_to_comment.text`, `dispute_comment.reasoning`):", "ranges": [[28, 44]]},
  {"path": "design/orchestrator.md", "line": 298, "text": "| `reply_to_comment`   | insert agent `comment`; `thread.agent_action='reply'`.                          |", "ranges": [[3, 19]]},
  {"path": "design/review-evidence-gaps.svg", "line": 116, "text": "  <text x=\"500\" y=\"652\" class=\"msg\">reply_to_comment \u00d7N \u2192 submit_for_review(reply)</text>", "ranges": [[36, 52]]},
  {"path": "design/review-gaps-spike.md", "line": 1115, "text": "  `reply_to_comment`/`dispute_comment` go through `recordAgentReply(taskId,", "ranges": [[3, 19]]},
  {"path": "design/review-view.md", "line": 9, "text": "> (`reply_to_comment` / `dispute_comment`) mutate the", "ranges": [[4, 20]]},
  {"path": "design/review-view.md", "line": 225, "text": "| `reply_to_comment`  | insert `comment(author='agent')`; `thread.agent_action='reply'`          |", "ranges": [[3, 19]]},
  {"path": "orchestrator/prompts/reasons/review_batch.njk", "line": 6, "text": "For each comment, at your discretion: reply_to_comment (including to say you made the change", "ranges": [[38, 54]]},
  {"path": "orchestrator/sandbox/mcp-server/server.js", "line": 1104, "text": "    name: 'reply_to_comment',", "ranges": [[11, 27]]},
  {"path": "orchestrator/sandbox/mcp-server/server.js", "line": 1187, "text": "// them: a call that named a field slightly off \u2014 `reply` where reply_to_comment", "ranges": [[64, 80]]},
  {"path": "orchestrator/sandbox/scripts/demo.sh", "line": 120, "text": "    \"{\\\"jsonrpc\\\":\\\"2.0\\\",\\\"id\\\":3,\\\"method\\\":\\\"tools/call\\\",\\\"params\\\":{\\\"name\\\":\\\"reply_to_comment\\\",\\\"arguments\\\":{\\\"comment_id\\\":\\\"c1\\\",\\\"text\\\":\\\"Working on it.\\\"}}}\" \\", "ranges": [[84, 100]]},
  {"path": "orchestrator/sandbox/scripts/test-mcp.sh", "line": 14, "text": "# reply_to_comment straight into that channel, and the orchestrator would apply", "ranges": [[2, 18]]},
  {"path": "orchestrator/sandbox/scripts/test-mcp.sh", "line": 24, "text": "'{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"reply_to_comment\",\"arguments\":{\"comment_id\":\"c1\",\"text\":\"Working on it.\"}}}'", "ranges": [[65, 81]]},
  {"path": "orchestrator/src/orchestrator.ts", "line": 422, "text": "  reply_to_comment: 'text',", "ranges": [[2, 18]]},
  {"path": "orchestrator/src/orchestrator.ts", "line": 6439, "text": "      case 'reply_to_comment':", "ranges": [[12, 28]]},
  {"path": "orchestrator/src/signals.ts", "line": 25, "text": "  reply_to_comment: { comment_id?: string; text?: string };", "ranges": [[2, 18]]},
  {"path": "orchestrator/test/cast-attachments.test.ts", "line": 73, "text": "  const asImage = await callTool('reply_to_comment', {", "ranges": [[34, 50]]},
  {"path": "orchestrator/test/cast-attachments.test.ts", "line": 79, "text": "  const asLink = await callTool('reply_to_comment', {", "ranges": [[33, 49]]},
  {"path": "orchestrator/test/cast-attachments.test.ts", "line": 87, "text": "  const missing = await callTool('reply_to_comment', {", "ranges": [[34, 50]]},
  {"path": "orchestrator/test/cast-attachments.test.ts", "line": 94, "text": "  const relative = await callTool('reply_to_comment', {", "ranges": [[35, 51]]},
  {"path": "orchestrator/test/cast-attachments.test.ts", "line": 104, "text": "  const tooBig = await callTool('reply_to_comment', {", "ranges": [[33, 49]]},
  {"path": "orchestrator/test/cast-attachments.test.ts", "line": 125, "text": "    ['reply_to_comment', 'text'],", "ranges": [[6, 22]]},
  {"path": "orchestrator/test/drawing-attachments.test.ts", "line": 65, "text": "  const ok = await callTool('reply_to_comment', {", "ranges": [[29, 45]]},
  {"path": "orchestrator/test/drawing-attachments.test.ts", "line": 71, "text": "  const missing = await callTool('reply_to_comment', {", "ranges": [[34, 50]]},
  {"path": "orchestrator/test/drawing-attachments.test.ts", "line": 77, "text": "  const relative = await callTool('reply_to_comment', {", "ranges": [[35, 51]]},
  {"path": "orchestrator/test/drawing-attachments.test.ts", "line": 94, "text": "    ['reply_to_comment', 'text'],", "ranges": [[6, 22]]},
  {"path": "orchestrator/test/image-attachments.test.ts", "line": 70, "text": "  const ok = await callTool('reply_to_comment', {", "ranges": [[29, 45]]},
  {"path": "orchestrator/test/image-attachments.test.ts", "line": 76, "text": "  const bad = await callTool('reply_to_comment', {", "ranges": [[30, 46]]},
  {"path": "orchestrator/test/image-attachments.test.ts", "line": 98, "text": "    ['reply_to_comment', 'text'],", "ranges": [[6, 22]]},
  {"path": "orchestrator/test/mcp-server.test.ts", "line": 188, "text": "  const reply = await callTool('reply_to_comment', { comment_id: 'c1', text: 'noted' });", "ranges": [[32, 48]]},
  {"path": "orchestrator/test/mcp-server.test.ts", "line": 195, "text": "  assert.deepEqual(signalTypes(), ['reply_to_comment', 'submit_for_review']);", "ranges": [[36, 52]]},
  {"path": "orchestrator/test/mcp-server.test.ts", "line": 207, "text": "    ['reply_to_comment', { comment_id: 'c1', reply: 'a Nerd Font is a base font plus icons' }, /`text` is required/],", "ranges": [[6, 22]]},
  {"path": "orchestrator/test/mcp-server.test.ts", "line": 208, "text": "    ['reply_to_comment', { comment_id: 'c1', text: '   ' }, /`text` is required/],", "ranges": [[6, 22]]},
  {"path": "orchestrator/test/mcp-server.test.ts", "line": 223, "text": "  const ok = await callTool('reply_to_comment', { comment_id: 'c1', text: 'noted' });", "ranges": [[29, 45]]},
  {"path": "orchestrator/test/mcp-server.test.ts", "line": 225, "text": "  assert.deepEqual(signalTypes(), ['reply_to_comment']);", "ranges": [[36, 52]]},
  {"path": "orchestrator/test/media-attachments.test.ts", "line": 69, "text": "  const asImage = await callTool('reply_to_comment', {", "ranges": [[34, 50]]},
  {"path": "orchestrator/test/media-attachments.test.ts", "line": 75, "text": "  const asLink = await callTool('reply_to_comment', {", "ranges": [[33, 49]]},
  {"path": "orchestrator/test/media-attachments.test.ts", "line": 83, "text": "  const missing = await callTool('reply_to_comment', {", "ranges": [[34, 50]]},
  {"path": "orchestrator/test/media-attachments.test.ts", "line": 89, "text": "  const relative = await callTool('reply_to_comment', {", "ranges": [[35, 51]]},
  {"path": "orchestrator/test/media-attachments.test.ts", "line": 98, "text": "  const unsupported = await callTool('reply_to_comment', {", "ranges": [[38, 54]]},
  {"path": "orchestrator/test/media-attachments.test.ts", "line": 116, "text": "    ['reply_to_comment', 'text'],", "ranges": [[6, 22]]},
  {"path": "orchestrator/test/widget-demos.test.ts", "line": 181, "text": "  for (const name of ['ask_human', 'reply_to_comment', 'answer_side_question']) {", "ranges": [[36, 52]]},
  ],
};

let current: Case = 'unmapped';
// Spawning a real window is the main process's job, which a harness page has no
// business doing, so the draft the button creates and fills (drafts.ts's
// openDraftWindow: createDraft, updateDraft, openTaskWindow) is kept here, and
// the harness renders the REAL request window on it, the same RequestWindow
// main.tsx mounts for a #task= hash, which shows a DRAFT as the compose form.
let draft: Task | null = null;
let onOpenDraft: (taskId: string) => void = () => {};

(window as unknown as { api: Record<string, unknown> }).api = {
  onEvent: () => () => {},
  lspQuery: async () => RECORDED[current],
  // The fallback's search, over the tree the peek was opened against.
  searchSource: async () => RECORDED_SEARCH,
  // The button resolves the peeked task's project before creating the draft;
  // the request window then reads the draft row back by its id.
  getTask: async (id: string) => (id === draft?.id ? draft : { id, project_id: 'p1' }),
  createDraft: async (projectId: string) => {
    draft = makeTask({
      id: 'draft1',
      project_id: projectId,
      lifecycle: 'DRAFT',
      title: '',
      request_text: '',
      base_branch: 'main',
      draft_saved: 0,
    });
    return draft.id;
  },
  updateDraft: async (_id: string, patch: { title?: string; requestText?: string }) => {
    if (!draft) return;
    draft = { ...draft, title: patch.title ?? draft.title, request_text: patch.requestText ?? draft.request_text };
  },
  openTaskWindow: (taskId: string) => onOpenDraft(taskId),
  // The request window asks whether the orchestrator has died before it shows
  // anything (ServerCrashBanner); here it never has.
  serverExitInfo: async () => null,
  getConfig: async () => ({ settings: {}, accounts: [], models: ['opus', 'sonnet'], efforts: ['low', 'medium', 'high'] }),
  getProject: async (id: string) => ({ id, name: 'greenhouse', host_gitdir: '/home/you/code/greenhouse/.git', last_used_branch: 'main' }),
  listBranches: async () => ['main'],
  listDirs: async () => [],
  readSourceFile: async (_source: unknown, path: string, fromLine = 1) => ({ fromLine, totalLines: 0, lines: [], path }),
};

function Harness(): React.ReactElement {
  const [kase, setCase] = React.useState<Case>(current);
  const [compose, setCompose] = React.useState<string | null>(null);
  React.useEffect(() => {
    onOpenDraft = (taskId) => setCompose(taskId);
    (window as unknown as { harnessSetCase: (c: Case) => void }).harnessSetCase = (c) => {
      current = c;
      setCompose(null);
      setCase(c);
    };
  }, []);
  if (compose) return <RequestWindow taskId={compose} />;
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
            ? 'A language this project configures no server for: the peek searches instead'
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
