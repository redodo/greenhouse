import React, { useState } from 'react';
import type { TaskSuggestion } from './env';
import { summarize } from './textPreview';

// A follow-up request the agent proposed (suggest_task, mcp-contract.md
// §4.3b) but did NOT create — filing it is always the human's call. Shows a
// button that pre-fills the New request compose form; once created, the same
// card becomes a link to it instead. created_task_id is set server-side and
// echoed back over task_suggestion:updated/thread:updated, so every open view
// of this suggestion flips to the link at once, not just the one that clicked.
export function TaskSuggestionCard({ suggestion }: { suggestion: TaskSuggestion }): React.ReactElement {
  const [creating, setCreating] = useState(false);

  const create = async (): Promise<void> => {
    if (creating) return;
    setCreating(true);
    try {
      const id = await window.api.createTaskFromSuggestion(suggestion.id);
      window.api.openTaskWindow(id);
    } finally {
      setCreating(false);
    }
  };

  if (suggestion.created_task_id) {
    const createdId = suggestion.created_task_id;
    return (
      <div className="task-suggestion linked">
        <span className="ts-label">Suggested follow-up</span>
        <button className="ts-link" onClick={() => window.api.openTaskWindow(createdId)}>
          → {suggestion.title}
        </button>
      </div>
    );
  }

  return (
    <div className="task-suggestion">
      <span className="ts-label">Suggested follow-up</span>
      <div className="ts-title">{suggestion.title}</div>
      {suggestion.request_text.trim() && <p className="ts-body">{summarize(suggestion.request_text, 140)}</p>}
      <button className="ts-create" onClick={create} disabled={creating}>
        {creating ? 'Creating…' : 'Create request'}
      </button>
    </div>
  );
}

// The strip of suggestions shown under an agent's message — mirrors
// PreviewStrip. Only the turn's *general* suggestions belong here; a
// comment-anchored one renders inline in its thread via ThreadCard instead.
export function TaskSuggestionStrip({
  suggestions,
}: {
  suggestions: TaskSuggestion[];
}): React.ReactElement | null {
  if (!suggestions.length) return null;
  return (
    <div className="task-suggestion-strip">
      {suggestions.map((s) => (
        <TaskSuggestionCard key={s.id} suggestion={s} />
      ))}
    </div>
  );
}
