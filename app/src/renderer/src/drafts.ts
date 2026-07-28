import type { Project, Task } from './env';

// What counts as a draft, and which drafts are real enough to show. Shared,
// because "a draft exists" and "a human would recognise this draft" are not the
// same question and every surface that lists drafts has to ask the second one:
// the sidebar's Draft section (App.tsx), and the picker that adds a selected
// snippet to a request (snippet-request.tsx).

// Unstarted requests being composed in place (Draft section). They never run,
// so they're kept out of the Needs-you/In-progress/Done buckets entirely.
export function isDraft(t: Task): boolean {
  return t.lifecycle === 'DRAFT';
}

export function parseContextDirs(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

// A draft counts as "touched" the same way DraftDetail's own dirty check does
// (title/request text/context dirs differing from the project's inherited
// defaults) — kept in sync with DraftDetail.tsx's `dirty`/`contextDirsChanged`,
// since by the time a field is persisted here any pasted attachments are
// already folded into request_text. Context dirs are seeded from the project's
// defaults on creation (createDraft), so an untouched draft in a project with
// default context dirs configured still has a non-empty context_dirs — compare
// against the project's current defaults rather than treating any non-empty
// list as touched.
export function isTouchedDraft(t: Task, project?: Project | null): boolean {
  const dirs = parseContextDirs(t.context_dirs);
  const defaults = parseContextDirs(project?.context_dirs ?? null);
  const contextDirsChanged = dirs.length !== defaults.length || dirs.some((d, i) => d !== defaults[i]);
  // request_text only reaches us for a DRAFT (appTaskRow), which is exactly when
  // this is asked — isEmptyDraft gates on isDraft before calling in here.
  return !!t.title.trim() || !!t.request_text?.trim() || contextDirsChanged;
}

// State [1] of the new-request state machine: a freshly-created, untouched
// draft. It's never shown in the sidebar and is silently discarded (same as
// Cancel, minus the confirmation dialog since there's nothing to lose) the
// moment the user navigates away from it.
export function isEmptyDraft(t: Task, project?: Project | null): boolean {
  return isDraft(t) && t.draft_saved !== 1 && !isTouchedDraft(t, project);
}
