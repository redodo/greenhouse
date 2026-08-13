import React, { useEffect, useRef, useState } from 'react';
import type { TaskSuggestion } from './env';
import { ChevronIcon } from './icons';
import { Markdown } from './markdown';

// Whether the collapsed one-line body is actually cut off, which is what decides
// whether the View more toggle is offered at all. Measured on the rendered
// element (a Markdown body's width is only known once it's laid out) and
// re-measured while the card can resize, since the card narrows with the window.
function useClipped(ref: React.RefObject<HTMLElement | null>, active: boolean): boolean {
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || !active) return;
    const measure = (): void => setClipped(el.scrollWidth > el.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, active]);
  return clipped;
}

// A follow-up request the agent proposed (suggest_task, mcp-contract.md
// §4.3b) but did NOT create — filing it is always the human's call. Shows a
// button that pre-fills the New request compose form; once created, the same
// card becomes a link to it instead. Alternatively the human can Dismiss it,
// collapsing it to a one-line "Dismissed follow-up → title" row (same layout/
// arrow as the filed-link row, just its own label); clicking that row
// un-dismisses back to the original card (dismissing never files anything, so
// there's nothing to undo but the flag). Both created_task_id and dismissed
// are set server-side and echoed back over task_suggestion:updated/
// thread:updated, so every open view of this suggestion flips at once, not
// just the one that clicked.
export function TaskSuggestionCard({ suggestion }: { suggestion: TaskSuggestion }): React.ReactElement {
  const [creating, setCreating] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const body = suggestion.request_text.trim();
  const clipped = useClipped(bodyRef, !expanded);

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

  const setDismissed = async (dismissed: boolean): Promise<void> => {
    if (toggling) return;
    setToggling(true);
    try {
      await window.api.setTaskSuggestionDismissed(suggestion.id, dismissed);
    } finally {
      setToggling(false);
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

  if (suggestion.dismissed) {
    return (
      <div className="task-suggestion linked dismissed">
        <span className="ts-label">Dismissed follow-up</span>
        <button className="ts-link ts-dismissed-link" onClick={() => setDismissed(false)} disabled={toggling}>
          → {suggestion.title}
        </button>
      </div>
    );
  }

  return (
    <div className="task-suggestion">
      <span className="ts-label">Suggested follow-up</span>
      <div className="ts-title">{suggestion.title}</div>
      {/* The proposed request's own body, rendered as the Markdown it is. It
          reads as one line until the human asks for the rest: collapsed, the
          rendered blocks are laid inline and clipped with an ellipsis (see
          `.ts-body.collapsed` in styles.css), so what shows is the real
          formatted text rather than a stripped-down preview of it. */}
      {body && (
        <div className="ts-body-row">
          <div ref={bodyRef} className={`ts-body${expanded ? '' : ' collapsed'}`}>
            <Markdown source={body} />
          </div>
          {clipped && (
            <button className="ts-more" onClick={() => setExpanded(!expanded)}>
              <ChevronIcon className={`ts-more-caret${expanded ? ' open' : ''}`} />
              {expanded ? 'View less' : 'View more'}
            </button>
          )}
        </div>
      )}
      <div className="ts-actions">
        <button className="ts-create" onClick={create} disabled={creating}>
          {creating ? 'Creating…' : 'Create request'}
        </button>
        <button className="ts-dismiss" onClick={() => setDismissed(true)} disabled={toggling}>
          Dismiss
        </button>
      </div>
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
