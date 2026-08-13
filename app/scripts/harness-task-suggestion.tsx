// React entry for the suggested-follow-up harness
// (harness-task-suggestion.html / screenshot-task-suggestion.sh). Mounts the
// REAL TaskSuggestionStrip from src/renderer/src/TaskSuggestion.tsx against the
// real production stylesheet, so the card's one-line Markdown body and its View
// more / View less toggle can be captured without a live orchestrator, a task or
// a submitted review.
//
// Only the IPC is fixture data (the strip reaches the orchestrator on create and
// dismiss, neither of which the capture drives).
import React from 'react';
import { createRoot } from 'react-dom/client';
import { TaskSuggestionStrip } from '../src/renderer/src/TaskSuggestion';
import type { TaskSuggestion } from '../src/renderer/src/env';

(window as unknown as { api: Record<string, unknown> }).api = {
  createTaskFromSuggestion: async () => 'new-task-id',
  setTaskSuggestionDismissed: async () => {},
  openTaskWindow: () => {},
  resolveRequestRefs: async () => ({}),
};

const suggestion = (o: Partial<TaskSuggestion>): TaskSuggestion => ({
  id: 's1',
  task_id: 't1',
  turn_id: 'turn1',
  comment_id: null,
  title: '',
  request_text: '',
  base_branch: 'main',
  created_task_id: null,
  dismissed: 0,
  created_at: 0,
  ...o,
});

// Two bodies an agent really writes: prose leaning on inline code and a path,
// and one that opens with a list — the second is the case a plain-text preview
// flattened into a run-on line.
const SUGGESTIONS: TaskSuggestion[] = [
  suggestion({
    id: 's1',
    title: 'Add a jsconfig.json so importmap specifiers resolve in editors and LSP',
    request_text:
      '`app/javascript` imports through importmap-pinned specifiers, e.g. ' +
      '`app/javascript/controllers/turbo_admin/greetings_card_import/csv_validator.js`, which ' +
      'neither an editor nor `typescript-language-server` can follow: **go-to-definition lands ' +
      'nowhere** and every import is flagged as unresolved.\n\n' +
      'A `jsconfig.json` with `compilerOptions.paths` mirroring `config/importmap.rb` fixes both, ' +
      'and costs nothing at runtime.',
  }),
  suggestion({
    id: 's2',
    title: 'Preinstall the app bundle in the sandbox image',
    request_text:
      '- `.greenhouse/Containerfile` builds Ruby 3.4.10 and installs `ruby-lsp`\n' +
      '- a task container still runs `bundle install` before its first check, ~40s\n' +
      '- the lockfile is already staged into the build context\n\n' +
      'Warming the bundle at image-build time makes that install resolve from disk.',
  }),
];

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="harness-col">
    <TaskSuggestionStrip suggestions={SUGGESTIONS} />
  </div>,
);
