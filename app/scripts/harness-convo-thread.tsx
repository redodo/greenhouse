// React entry for the conversation review-thread harness
// (harness-convo-thread.html / screenshot-convo-thread.sh). Mounts the REAL
// MessageCard from src/renderer/src/RequestDetail.tsx — the same card the
// conversation timeline renders a submitted review as, with the real production
// stylesheet — so the commented code under each thread can be captured without
// a live orchestrator, a task, or a submitted review.
//
// Two columns of the same three threads: on the left the card as it rendered
// before (no snippet resolvable — file + line header only), on the right the
// same cards with the code the comment was left on. Nothing about the component
// differs between the columns; only whether the lines could be resolved.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MessageCard } from '../src/renderer/src/RequestDetail';
import { threadCodeMap } from '../src/renderer/src/thread-code';
import type { Comment, DiffFile, Message, Thread } from '../src/renderer/src/env';
import { makeThread } from '../src/renderer/src/test-fixtures';

// The card only reaches the orchestrator on reply/resolve/delete and (for a
// range the diff doesn't carry) readSourceFile — none of which the capture drives.
(window as unknown as { api: Record<string, unknown> }).api = {
  deleteThread: async () => {},
  setThreadStatus: async () => {},
  replyToThread: async () => {},
  createTaskFromSuggestion: async () => 'new-task-id',
  setTaskSuggestionDismissed: async () => {},
  openTaskWindow: () => {},
  readSourceFile: async () => {
    throw new Error('no clone in the harness');
  },
};

const comment = (o: Partial<Comment>): Comment => ({
  id: 'c',
  author: 'human',
  body: '',
  linked_commits: null,
  created_at: 0,
  ...o,
});

// The shared fixture with this harness's anchor — one literal per thread column
// lives in test-fixtures.ts, not here (see CLAUDE.md on fixture drift).
const thread = (o: Partial<Thread>): Thread =>
  makeThread({
    id: 'th',
    anchor_commit: 'abc1234',
    anchor_file: 'orchestrator/src/proxy.js',
    anchor_line: 210,
    anchor_start_line: 207,
    display_line: 210,
    ...o,
  });

// A hunk of plausible JS the threads anchor into: two proxies templating the
// same env var name (the case the comments are about) plus a multi-line template
// literal, which is there to show the highlighting keeping its grammar state —
// the last thread's range starts *inside* that template, and is coloured as the
// string it is because the whole hunk is highlighted before the range is cut out
// of it (thread-code.tsx), not the range on its own.
const PROXY_LINES = [
  'function parseProxiesConfig(raw) {',
  '  const proxies = [];',
  '  for (const entry of raw.proxies ?? []) {',
  '    const name = entry.env || envName(entry.host);',
  '    if (proxies.some((p) => p.env === name)) {',
  '      throw new Error(`two proxies template the same env var: ${name}`);',
  '    }',
  '    proxies.push({ ...entry, env: name });',
  '  }',
  '  return proxies;',
  '}',
  '',
  'function proxyHelp(name) {',
  '  return `',
  '    Set ${name} in the environment:',
  '      export ${name}=https://proxy.internal:8443',
  '    Then re-run the task.',
  '  `;',
  '}',
];

const FILES: DiffFile[] = [
  {
    path: 'orchestrator/src/proxy.js',
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 203,
        oldCount: 17,
        newStart: 203,
        newCount: 19,
        header: 'function parseProxiesConfig(raw)',
        lines: PROXY_LINES.map((text, i) => ({
          type: i >= 4 && i <= 6 ? ('add' as const) : ('context' as const),
          oldNo: i >= 4 && i <= 6 ? null : 203 + i,
          newNo: 203 + i,
          text,
        })),
      },
    ],
  },
];

const THREADS: Thread[] = [
  thread({
    id: 'th1',
    anchor_start_line: 207,
    anchor_line: 210,
    agent_action: 'reply',
    comments: [
      comment({ id: 'a1', body: 'two proxies templating the same env var name should be an error' }),
      comment({
        id: 'a2',
        author: 'agent',
        body: 'Agreed — done. Two proxies templating the same env var name is now a `parseProxiesConfig` error.',
      }),
    ],
  }),
  thread({
    id: 'th2',
    anchor_start_line: null,
    anchor_line: 206,
    display_line: 206,
    submitted: 0,
    comments: [comment({ id: 'b1', body: 'name this `envVarFor` — it reads as a getter' })],
  }),
  thread({
    id: 'th3',
    anchor_start_line: 203,
    anchor_line: 213,
    display_line: 213,
    status: 'resolved',
    comments: [comment({ id: 'c1', body: 'the whole function could take the parsed config instead' })],
  }),
  thread({
    id: 'th4',
    anchor_start_line: 217,
    anchor_line: 219,
    display_line: 219,
    comments: [comment({ id: 'd1', body: 'mention the config file here too, not just the env var' })],
  }),
];

const MSG: Message = {
  id: 'm1',
  task_id: 'demo-task',
  author: 'human',
  kind: 'review',
  body: 'Two things on the proxy config parser.',
  payload: JSON.stringify({ threadIds: THREADS.map((t) => t.id) }),
  turn_id: null,
  created_at: Date.parse('2026-07-26T12:42:00Z'),
};

function Column({ label, code }: { label: string; code?: Record<string, never> | ReturnType<typeof threadCodeMap> }) {
  return (
    <div className="harness-col">
      <div className="harness-caption">{label}</div>
      <div className="convo-timeline">
        <div className="tl-track">
          <MessageCard
            msg={MSG}
            threads={THREADS}
            threadCode={code}
            previews={[]}
            suggestions={[]}
            taskId="demo-task"
            readOnly={false}
            onOpenFiles={() => {}}
          />
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <div className="harness">
      <Column label="Before — location only" code={{}} />
      <Column label="After — the commented code" code={threadCodeMap(FILES, THREADS)} />
    </div>
  </React.StrictMode>,
);
