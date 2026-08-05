export const LIFECYCLE_COLORS: Record<string, string> = {
  DRAFT: '#9aa0a6',
  QUEUED: '#8a8a8a',
  CLARIFYING: '#d19a2f',
  WORKING: '#2f7fd1',
  REBASING: '#2f7fd1',
  AWAITING_REVIEW: '#38a169',
  ADOPTED: '#6b46c1',
  MERGED: '#6b46c1',
  ABANDONED: '#8a8a8a',
  FAILED: '#d13a3a',
  BLOCKED: '#c05621',
};

// A GitHub pull request's state. GitHub's
// own semantics: grey draft, green open, purple merged, red closed. Note the dot
// isn't carrying the meaning on its own — every row sits under a state section
// header that names it — so this is the second channel, not the only one.
export const PR_STATE_COLORS: Record<string, string> = {
  DRAFT: '#9aa0a6',
  OPEN: '#38a169',
  MERGED: '#6b46c1',
  CLOSED: '#d13a3a',
};
