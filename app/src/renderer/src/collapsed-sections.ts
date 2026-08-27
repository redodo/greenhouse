import { useCallback, useMemo, useState } from 'react';

// Which grouped sections of a sidebar list the human has folded up to just
// their header (with a count pill) — the request list's Needs you / In progress
// / Done, and the GitHub PRs list's Draft / Open / Merged / Closed.
//
// Purely a view preference, so it is stored in localStorage next to `sidebarW`
// rather than in the DB. It is stored per *scope*, where a scope names both the
// project and the page: folding Done away in one project used to fold it in
// every other project too, because a single global key held the set, and the
// two pages' section names ('done' vs 'CLOSED') never collided only by luck.
const storageKey = (scope: string) => `collapsedSections:${scope}`;

// @deprecated 2026-08-27 — the pre-per-project global key, read as the initial
// value for a scope that has none of its own so an existing install's folded
// sections stay folded on first launch after the upgrade. Safe to remove once
// every install has run a build with per-scope keys.
const LEGACY_KEY = 'collapsedSections';

function readSet(scope: string, legacy: boolean): Set<string> {
  const parse = (raw: string | null): string[] | null => {
    if (raw === null) return null;
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : [];
    } catch {
      return [];
    }
  };
  const own = parse(localStorage.getItem(storageKey(scope)));
  return new Set(own ?? (legacy ? parse(localStorage.getItem(LEGACY_KEY)) ?? [] : []));
}

/**
 * Remembers a list's collapsed sections under `scope`, which must name the
 * project and the page (`requests:<projectId>`, `prs:<projectId>`) so neither
 * carries over to the other. Answers the current set and a toggle for one
 * section key; changing `scope` reads that scope's own set.
 *
 * `legacy` opts the scope into the one-time fallback above; only the request
 * list, whose sections were the ones the old global key held, passes it.
 */
export function useCollapsedSections(
  scope: string,
  legacy = false,
): [Set<string>, (key: string) => void] {
  // Toggles made this session, per scope. Anything absent from here is read
  // back out of localStorage, which is also what makes switching projects and
  // pages cost nothing to remember.
  const [edits, setEdits] = useState<Record<string, string[]>>({});
  const collapsed = useMemo(() => {
    const edited = edits[scope];
    return edited ? new Set(edited) : readSet(scope, legacy);
  }, [edits, scope, legacy]);
  // `collapsed` rather than a `setEdits(prev => …)` updater deriving the set
  // itself: React may run an updater more than once for one update (StrictMode
  // does it on every update in development), and this one used to both read
  // localStorage — as its fallback for a scope with no edit this session — and
  // write it. The second run then read back what the first had written and
  // toggled the key straight off again, which lost the first click on any
  // section header after a launch or a project switch. Computing the next set
  // here leaves the updater pure and the write happening once.
  const toggle = useCallback(
    (key: string) => {
      const next = new Set(collapsed);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      const keys = [...next];
      try {
        // An empty set is stored as `[]` rather than by removing the key: the
        // key's absence is what selects the legacy fallback above, so removing
        // it would re-fold the sections the human just unfolded.
        localStorage.setItem(storageKey(scope), JSON.stringify(keys));
      } catch {
        /* private mode / quota — the fold state just doesn't outlive the window */
      }
      setEdits((prev) => ({ ...prev, [scope]: keys }));
    },
    [collapsed, scope],
  );
  return [collapsed, toggle];
}
