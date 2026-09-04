import type { Task } from './env';

// Two questions about a request's lifecycle that more than one surface asks: the
// sidebar buckets rows by them (App.tsx's GROUPS), and the title bar's search
// box filters on them as `is:done` and `is:abandoned` (request-query.ts). One
// definition each, so a request counted as finished in one place is counted as
// finished in the other.

// Integrated: the work reached the human's repository, as a new branch (Adopt)
// or on the base branch itself (Merge to base).
export function isResolved(t: Task): boolean {
  return t.lifecycle === 'ADOPTED' || t.lifecycle === 'MERGED';
}

// Shelved rather than finished, and reversible (Unabandon in the request
// header puts it back).
export function isAbandoned(t: Task): boolean {
  return t.lifecycle === 'ABANDONED';
}

// The lifecycle dot's colour per state, as a reference to the CSS token that
// holds the actual value (styles.css `:root` for dark, `[data-mode='light']`
// for light). Every call site drops these straight into a CSS property, so a
// `var()` sits exactly where a hex used to.
//
// They are tokens rather than literals because they have to flip with the mode:
// inside one section the dot is the only thing separating two states ("In
// progress" holds QUEUED, WORKING, REBASING and AWAITING_REVIEW at once), so
// WCAG SC 1.4.11 asks 3:1 of it, and the panels it lands on run from #000 on
// charcoal dark to #fff on high-contrast light. No single set of nine hexes
// clears 3:1 against both ends; a dark-mode set and a light-mode set do.
// scripts/check-contrast.sh is what measures that.
export const LIFECYCLE_COLORS: Record<string, string> = {
  DRAFT: 'var(--dot-draft)',
  QUEUED: 'var(--dot-queued)',
  CLARIFYING: 'var(--dot-clarifying)',
  WORKING: 'var(--dot-working)',
  REBASING: 'var(--dot-working)',
  AWAITING_REVIEW: 'var(--dot-review)',
  ADOPTED: 'var(--dot-merged)',
  MERGED: 'var(--dot-merged)',
  ABANDONED: 'var(--dot-abandoned)',
  FAILED: 'var(--dot-failed)',
  BLOCKED: 'var(--dot-blocked)',
};

// A GitHub pull request's state. GitHub's
// own semantics: grey draft, green open, purple merged, red closed. Note the dot
// isn't carrying the meaning on its own — every row sits under a state section
// header that names it — so this is the second channel, not the only one.
export const PR_STATE_COLORS: Record<string, string> = {
  DRAFT: 'var(--dot-draft)',
  OPEN: 'var(--dot-review)',
  MERGED: 'var(--dot-merged)',
  CLOSED: 'var(--dot-failed)',
};
