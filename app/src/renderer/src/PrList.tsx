import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Project, PullRequest } from './env';
import ListRow from './list-row';
import { PR_STATE_COLORS } from './lifecycle';
import { ChevronIcon, GlobeIcon, NewWindowIcon } from './icons';
import { ContextMenu, type ContextMenuItem } from './context-menu';
import { isTypingTarget } from './typing-target';
import { overlayHoldsKeyboard } from './overlay-escape';
import { useScrollShadow } from './scroll-shadow';
import { useCollapsedSections } from './collapsed-sections';

// The GitHub PRs page's sidebar list: the
// same rows the request list has — state sections, title, timestamp — over `gh pr
// list` instead of over our own tasks.
//
// Read-only throughout. In particular there is **no background polling**: a
// refresh happens when you open the page and when you ask for one, because
// read-only means there is nothing to be notified about and polling would burn
// GraphQL quota for a list nobody is looking at.

// Draft > Open > Merged > Closed, the order the human asked for. GitHub reports a
// draft as `state: OPEN, isDraft: true`, which the orchestrator already folds into
// a state of its own so the sections fall straight out of it.
const PR_GROUPS: { key: PullRequest['state']; label: string }[] = [
  { key: 'DRAFT', label: 'Draft' },
  { key: 'OPEN', label: 'Open' },
  { key: 'MERGED', label: 'Merged' },
  { key: 'CLOSED', label: 'Closed' },
];

// Gmail-inbox-style timestamp, matching the request list's `fmtWhen` — the PR row
// shows when it was *opened*, which is also what the list is sorted by (a list
// ordered by an invisible key reads as unsorted).
function fmtWhen(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  return d.toLocaleDateString([], { year: '2-digit', month: 'numeric', day: 'numeric' });
}

// Right-clicking a PR row. Read-only like the rest of this page, so where the
// request row's menu (rowMenuItems in App.tsx) offers eight actions that change
// a request, this one only offers the two ways to open the pull request
// somewhere else. Both keep the letter their counterpart uses elsewhere: 'w' is
// Open in new window in the request menu, and 'g' is the review header's "Open
// on GitHub" button (PrDetail.tsx). A PR that `gh` reported without a URL gets
// the window item alone rather than a dead one, following the rule in
// context-menu.tsx that a menu leaves out what it cannot offer.
function prMenuItems(project: Project, pr: PullRequest): ContextMenuItem[] {
  const items: ContextMenuItem[] = [
    {
      title: 'Open in new window',
      icon: <NewWindowIcon />,
      accel: 'w',
      onClick: () => window.api.openPrWindow(project.id, pr.number),
    },
  ];
  if (pr.url)
    items.push({
      title: 'Open on GitHub',
      icon: <GlobeIcon />,
      accel: 'g',
      onClick: () => window.api.openExternal(pr.url!),
    });
  return items;
}

export function prDomId(n: number): string {
  return `pr:${n}`;
}

const PAGE = 50;

export default function PrList({
  project,
  selected,
  onSelect,
}: {
  project: Project;
  selected: number | null;
  onSelect: (n: number | null) => void;
}): React.ReactElement {
  const [prs, setPrs] = useState<PullRequest[] | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  // Folded-away sections, remembered per project and separately from the
  // request list's own (collapsed-sections.ts).
  const [collapsed, toggleCollapsed] = useCollapsedSections(`prs:${project.id}`);
  const [menu, setMenu] = useState<{ number: number; x: number; y: number } | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  useScrollShadow(listRef);
  const restored = useRef<string | null>(null);

  const load = useCallback(
    async (opts: { limit?: number; refresh?: boolean } = {}) => {
      setLoading(true);
      try {
        const r = await window.api.listProjectPrs(project.id, opts);
        setPrs(r.prs);
        setLimit(r.limit);
        setError(r.error ?? null);
        setHasMore(!!r.hasMore);
        // A cached answer means a refresh is worth doing behind it — the page
        // paints from what we have and catches up.
        if (r.stale) {
          const live = await window.api.listProjectPrs(project.id, { ...opts, refresh: true });
          setPrs(live.prs);
          setLimit(live.limit);
          setError(live.error ?? null);
          setHasMore(!!live.hasMore);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [project.id],
  );

  useEffect(() => {
    setPrs(null);
    setError(null);
    void load();
  }, [load]);

  // A background refresh elsewhere (another window's list) repaints this one.
  useEffect(
    () =>
      window.api.onEvent(({ name, data }) => {
        if (name === 'github:pr_list_updated' && data?.projectId === project.id) {
          window.api
            .listProjectPrs(project.id, { limit })
            .then((r) => {
              setPrs(r.prs);
              setError(r.error ?? null);
              setHasMore(!!r.hasMore);
            })
            .catch(() => {});
        }
      }),
    [project.id, limit],
  );

  // Restore this project's list scroll once its rows exist, then track it — same
  // per-project persistence the request list has (the list fully unmounts when
  // another page is active, so without this every return lands at the top).
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || prs == null) return;
    if (restored.current !== project.id) {
      restored.current = project.id;
      el.scrollTop = project.pr_list_scroll ?? 0;
    }
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const onScroll = (): void => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => window.api.savePrListScroll(project.id, el.scrollTop), 500);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (saveTimer) clearTimeout(saveTimer);
    };
  }, [project.id, project.pr_list_scroll, prs == null]);

  const grouped = PR_GROUPS.map((g) => ({ ...g, items: (prs ?? []).filter((p) => p.state === g.key) })).filter(
    (g) => g.items.length,
  );
  const visible = grouped.flatMap((g) => (collapsed.has(g.key) ? [] : g.items));

  // j/k steps the selection through what's visible, matching the request list.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== 'j' && e.key !== 'k') return;
      // A typing target or an overlay owns the press: switching the PR would
      // swap out the review pane behind an open sheet or lightbox.
      if (isTypingTarget(e) || overlayHoldsKeyboard()) return;
      if (!visible.length) return;
      e.preventDefault();
      const i = selected == null ? -1 : visible.findIndex((p) => p.number === selected);
      const next = e.key === 'j' ? Math.min(visible.length - 1, i + 1) : i <= 0 ? 0 : i - 1;
      onSelect(visible[next].number);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, selected, onSelect]);

  useEffect(() => {
    if (selected == null) return;
    document.getElementById(prDomId(selected))?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  return (
    <>
      <div className="pr-list-head">
        <span className="pr-list-repo" title={project.github?.slug ?? ''}>
          {project.github ? `${project.github.owner}/${project.github.repo}` : 'no GitHub remote'}
        </span>
        <button className="pr-refresh" onClick={() => load({ limit, refresh: true })} disabled={loading}>
          {loading ? <span className="spinner" /> : 'Refresh'}
        </button>
      </div>

      {/* `gh`'s own words, not a paraphrase — it's a good error reporter and the
          actionable half is usually the exact command to run. Shown above whatever
          was cached rather than instead of it. */}
      {error && <div className="pr-list-error">{error}</div>}

      <ul className="task-list" ref={listRef}>
        {prs == null && <li className="empty">Loading pull requests…</li>}
        {prs != null && prs.length === 0 && !error && <li className="empty">No pull requests.</li>}
        {grouped.map((g) => (
          <React.Fragment key={g.key}>
            <li
              className={`task-group-header ${collapsed.has(g.key) ? 'collapsed' : ''}`}
              title={collapsed.has(g.key) ? 'Click to expand' : 'Click to collapse'}
              onClick={() => toggleCollapsed(g.key)}
            >
              <span className="tgh-inner">
                <ChevronIcon className={`tgh-chevron ${collapsed.has(g.key) ? '' : 'open'}`} />
                {g.label}
                {collapsed.has(g.key) && <span className="tgh-count">{g.items.length}</span>}
              </span>
            </li>
            {!collapsed.has(g.key) &&
              g.items.map((pr) => (
                <ListRow
                  key={pr.number}
                  id={prDomId(pr.number)}
                  flipKey={`pr:${pr.number}`}
                  title={pr.title}
                  when={fmtWhen(pr.createdAt)}
                  dotColor={PR_STATE_COLORS[pr.state]}
                  muted={pr.state === 'MERGED' || pr.state === 'CLOSED'}
                  selected={selected === pr.number}
                  exiting={false}
                  noAnim={false}
                  title2={`#${pr.number}${pr.author ? ` by ${pr.author}` : ''}`}
                  onSelect={() => onSelect(pr.number)}
                  onOpenWindow={() => window.api.openPrWindow(project.id, pr.number)}
                  onContextMenu={(e) => {
                    e.preventDefault(); // and so the main process's native menu stays away
                    setMenu({ number: pr.number, x: e.clientX, y: e.clientY });
                  }}
                  menuOpen={menu?.number === pr.number}
                />
              ))}
          </React.Fragment>
        ))}
        {/* A page, not an archive: `gh pr list` has no cursor, only a limit, so
            asking for more re-runs with a bigger one. Offered whenever the
            newest-first page came back full, since that's the only signal there
            may be more — the open and draft sections are complete already. */}
        {prs != null && hasMore && (
          <li className="pr-load-more">
            <button onClick={() => load({ limit: limit + PAGE, refresh: true })} disabled={loading}>
              {loading ? 'Loading…' : `Load more (${limit} shown)`}
            </button>
          </li>
        )}
      </ul>

      {menu && prs?.some((p) => p.number === menu.number) && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={prMenuItems(project, prs.find((p) => p.number === menu.number)!)}
        />
      )}
    </>
  );
}
