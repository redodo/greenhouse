import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronIcon, CodeIcon, FileIcon, FileImageIcon, FileTextIcon, FolderIcon, FolderOpenIcon } from './icons';
import { langFor } from './highlight';
import { useScrollShadow } from './scroll-shadow';
import type { FileStats } from './env';
import {
  addSums,
  emptySums,
  formatMetric,
  heatFor,
  metricById,
  percentileLabel,
  sumsForFile,
  type MetricId,
  type StatSums,
} from './codebase-metrics';

type TreeFile = { type: 'file'; name: string; path: string };
type TreeDir = { type: 'dir'; name: string; path: string; children: TreeNode[] };
type TreeNode = TreeFile | TreeDir;

// Turns the flat path list `listCodebaseFiles` returns into a nested tree —
// directories are implicit (derived from '/'-split prefixes), same as
// GitHub's own file-tree rendering; there's no separate "directory" entry
// from the backend to keep the IPC surface a plain string array.
function buildTree(paths: string[]): TreeNode[] {
  const root: TreeDir = { type: 'dir', name: '', path: '', children: [] };
  const dirs = new Map<string, TreeDir>([['', root]]);
  for (const p of paths) {
    const parts = p.split('/');
    let parentPath = '';
    for (let i = 0; i < parts.length - 1; i++) {
      const dirPath = parentPath ? `${parentPath}/${parts[i]}` : parts[i];
      let dir = dirs.get(dirPath);
      if (!dir) {
        dir = { type: 'dir', name: parts[i], path: dirPath, children: [] };
        dirs.set(dirPath, dir);
        dirs.get(parentPath)!.children.push(dir);
      }
      parentPath = dirPath;
    }
    dirs.get(parentPath)!.children.push({ type: 'file', name: parts[parts.length - 1], path: p });
  }
  const sortRec = (node: TreeDir) => {
    node.children.sort((a, b) =>
      a.type !== b.type ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name),
    );
    node.children.forEach((c) => c.type === 'dir' && sortRec(c));
  };
  sortRec(root);
  return root.children;
}

// The visible rows in top-to-bottom display order — every file and directory
// whose ancestors are all expanded — for j/k keyboard navigation. Directories
// are included (j/k lands on them too); space toggles the one under the cursor.
function flattenVisibleRows(nodes: TreeNode[], expanded: Set<string>, out: TreeNode[] = []): TreeNode[] {
  for (const n of nodes) {
    out.push(n);
    if (n.type === 'dir' && expanded.has(n.path)) flattenVisibleRows(n.children, expanded, out);
  }
  return out;
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp']);
const TEXT_EXTS = new Set(['md', 'mdx', 'txt', 'rst', 'adoc']);

function FileTypeIcon({ path }: { path: string }): React.ReactElement {
  const ext = path.includes('.') ? path.split('.').pop()!.toLowerCase() : '';
  if (IMAGE_EXTS.has(ext)) return <FileImageIcon />;
  if (TEXT_EXTS.has(ext)) return <FileTextIcon />;
  if (langFor(path)) return <CodeIcon />;
  return <FileIcon />;
}

// A row's statistics: one file's, or a directory's summed over every file
// beneath it (`files` = how many of those actually had numbers, so the hover
// card can say what the sum is over — files scc doesn't count carry none).
type RowStats = StatSums & { language?: string; dir: boolean };

// Sum each directory's descendants once, bottom-up, into a path→sums map the
// rows then read by path — rather than having every directory row walk its own
// subtree on each render (quadratic on a deep tree, and re-run on every expand).
// Summing the raw fields rather than the displayed metric is what lets the
// dropdown switch statistic without re-walking the tree.
function sumStats(nodes: TreeNode[], stats: Record<string, FileStats>, out: Map<string, RowStats>): StatSums {
  const total = emptySums();
  for (const n of nodes) {
    let own: RowStats | null = null;
    if (n.type === 'dir') {
      const sum = sumStats(n.children, stats, out);
      // A directory with nothing counted under it (only images, say, or the
      // numbers haven't arrived) gets no badge rather than a bare "0".
      own = sum.files ? { ...sum, dir: true } : null;
    } else {
      const c = stats[n.path];
      if (c) own = { ...sumsForFile(c), language: c.language, dir: false };
    }
    if (!own) continue;
    out.set(n.path, own);
    addSums(total, own);
  }
  return total;
}

// The right-aligned number on a row — the selected statistic — with *every*
// statistic on hover, so switching the dropdown changes what you scan by
// without changing what you can find out about a row.
// Portaled to <body> like ActivityPane's token tooltip — the tree scrolls and
// clips, so an in-flow tooltip would be cut off at the sidebar's edge — and
// pointer-events:none so it never steals the row's own hover/click.
function StatBadge({
  stats,
  isDir,
  metric,
  rank,
}: {
  stats: RowStats;
  isDir: boolean;
  metric: MetricId;
  // Where this row sits in its own population (files against files, directories
  // against directories) for the selected statistic — the shading's input, and
  // spelled out in words on the card so colour never carries it alone.
  rank: string;
}): React.ReactElement {
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const active = metricById(metric);
  const repeated = Math.max(0, stats.code - stats.uloc);
  const commentShare = stats.code + stats.comment ? (100 * stats.comment) / (stats.code + stats.comment) : 0;
  return (
    <span
      className="tree-loc"
      ref={ref}
      onMouseEnter={() => {
        const r = ref.current?.getBoundingClientRect();
        if (!r) return;
        // Below the number, or above it for the last rows on screen — the card is
        // ~200px tall (8 rows) and the tree runs to the bottom of the window.
        const below = r.bottom + 6;
        setPos({ top: below + 200 > window.innerHeight ? r.top - 206 : below, left: r.left });
      }}
      onMouseLeave={() => setPos(null)}
    >
      {formatMetric(active.value(stats), active.format)}
      {pos &&
        createPortal(
          <div className="loc-tooltip" style={{ top: pos.top, left: pos.left }} role="tooltip">
            <dl>
              {isDir ? (
                <>
                  <dt>Files</dt>
                  <dd>{stats.files.toLocaleString()}</dd>
                </>
              ) : (
                <>
                  <dt>Language</dt>
                  <dd>{stats.language}</dd>
                </>
              )}
              <dt>Code</dt>
              <dd>{stats.code.toLocaleString()}</dd>
              <dt>Comment</dt>
              <dd>{stats.comment.toLocaleString()}</dd>
              <dt>Blank</dt>
              <dd>{stats.blank.toLocaleString()}</dd>
              <dt>Total lines</dt>
              <dd>{stats.lines.toLocaleString()}</dd>
              <dt>Comment share</dt>
              <dd>{formatMetric(commentShare, 'percent')}</dd>
              <dt>Complexity</dt>
              <dd>{stats.complexity.toLocaleString()}</dd>
              <dt>Repeated</dt>
              <dd>{repeated.toLocaleString()}</dd>
              <dt>{active.label}</dt>
              <dd>{rank}</dd>
            </dl>
          </div>,
          document.body,
        )}
    </span>
  );
}

function TreeRow({
  node,
  depth,
  expanded,
  onToggle,
  cursor,
  onSelectFile,
  statsByPath,
  metric,
  heatByPath,
  shading,
}: {
  node: TreeNode;
  depth: number;
  expanded: Set<string>;
  onToggle: (path: string) => void;
  // Path of the row under the keyboard cursor (file or dir); it, not just the
  // open file, carries the .active highlight so j/k is visible on folders too.
  cursor: string | null;
  onSelectFile: (path: string) => void;
  // path → summed statistics (files and directories alike); a path is missing
  // while the numbers are still loading, or when nothing under it was counted.
  statsByPath: Map<string, RowStats>;
  metric: MetricId;
  // path → how hot this row is (0 = plain) and how to say why, for the selected
  // statistic. Computed once per (tree, statistic) by the component below.
  heatByPath: Map<string, { heat: number; rank: string }>;
  shading: boolean;
}): React.ReactElement {
  const indent = { paddingLeft: 8 + depth * 14 };
  const stats = statsByPath.get(node.path);
  const hot = heatByPath.get(node.path);
  // A CSS variable rather than a colour: styles.css owns the ramp, so it stays
  // themeable and light-mode-correct without the component knowing any palette.
  // With shading off the variable is simply absent and the ramp falls back to 0.
  const rowStyle = shading && hot?.heat ? { ...indent, ['--stat-heat' as string]: String(hot.heat) } : indent;
  if (node.type === 'file') {
    return (
      <div
        className={`tree-row tree-file ${cursor === node.path ? 'active' : ''}`}
        style={rowStyle}
        onClick={() => onSelectFile(node.path)}
      >
        <span className="tree-icon">
          <FileTypeIcon path={node.path} />
        </span>
        <span className="tree-label">{node.name}</span>
        {stats && <StatBadge stats={stats} isDir={false} metric={metric} rank={hot?.rank ?? '—'} />}
      </div>
    );
  }
  const isOpen = expanded.has(node.path);
  return (
    <>
      <div
        className={`tree-row tree-dir ${cursor === node.path ? 'active' : ''}`}
        style={rowStyle}
        onClick={() => onToggle(node.path)}
      >
        <ChevronIcon className={`tree-chevron ${isOpen ? 'open' : ''}`} />
        <span className="tree-icon">{isOpen ? <FolderOpenIcon /> : <FolderIcon />}</span>
        <span className="tree-label">{node.name}</span>
        {stats && <StatBadge stats={stats} isDir metric={metric} rank={hot?.rank ?? '—'} />}
      </div>
      {isOpen &&
        node.children.map((c) => (
          <TreeRow
            key={c.path}
            node={c}
            depth={depth + 1}
            expanded={expanded}
            onToggle={onToggle}
            cursor={cursor}
            onSelectFile={onSelectFile}
            statsByPath={statsByPath}
            metric={metric}
            heatByPath={heatByPath}
            shading={shading}
          />
        ))}
    </>
  );
}

// Sidebar directory tree for the Codebase tab — lists the project's host repo
// working tree (tracked + untracked-but-not-ignored files) and lets the user
// drill into a file, which CodebaseFileView then renders in the main pane.
// `expanded`/`onToggle` are lifted to the caller (App.tsx) rather than owned
// locally, so which directories are open can be restored across restarts —
// same project.codebase_* row-column persistence as the active file/scroll.
export default function CodebaseTree({
  projectId,
  revision,
  selectedFile,
  onSelectFile,
  expanded,
  onToggle,
  metric,
  shading,
}: {
  projectId: string | null;
  // The tab's selected revision (null = working tree); the file list is fetched
  // for it so the tree reflects whichever revision is being browsed.
  revision: string | null;
  selectedFile: string | null;
  onSelectFile: (path: string) => void;
  expanded: Set<string>;
  onToggle: (path: string) => void;
  // Which statistic the rows show, picked in the sidebar's dropdown. Only the
  // *display* depends on it — the raw sums behind it are metric-agnostic, so
  // switching costs a re-render, not a re-fetch.
  metric: MetricId;
  // Whether to tint the rows at the far end of that statistic. Off still ranks
  // every row (the hover card keeps naming the percentile) — it just stops
  // painting, so the tree reads as a plain file list again.
  shading: boolean;
}): React.ReactElement {
  const [files, setFiles] = useState<string[] | null>(null);

  useEffect(() => {
    setFiles(null);
    if (!projectId) return;
    let cancelled = false;
    window.api.listCodebaseFiles(projectId, revision).then((list) => {
      if (!cancelled) setFiles(list);
    }).catch(() => {
      if (!cancelled) setFiles([]);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, revision]);

  // Statistics arrive in a second, independent request: one `scc` run over the
  // tree, so the tree paints from the (cheap) file list first and the numbers
  // appear when they land instead of holding the whole sidebar behind them.
  // `statsError` is worth naming — the count runs `scc` in a container, so it can
  // fail on the image or on podman — because otherwise every row is silently
  // numberless with no way to tell why.
  const [stats, setStats] = useState<Record<string, FileStats>>({});
  const [statsError, setStatsError] = useState<string | null>(null);
  useEffect(() => {
    setStats({});
    setStatsError(null);
    if (!projectId) return;
    let cancelled = false;
    window.api.codebaseLoc(projectId, revision).then((res) => {
      if (cancelled) return;
      setStats(res?.files ?? {});
      setStatsError(res?.error ?? null);
    }).catch((err) => {
      if (!cancelled) setStatsError(String(err?.message || err));
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, revision]);

  const tree = useMemo(() => buildTree(files ?? []), [files]);
  const statsByPath = useMemo(() => {
    const out = new Map<string, RowStats>();
    sumStats(tree, stats, out);
    return out;
  }, [tree, stats]);

  // Shading, recomputed only when the tree or the selected statistic changes.
  // Files are ranked against files and directories against directories: a
  // directory's sum is always near the top of a mixed ranking, which would leave
  // every folder hot and say nothing. Expanded/collapsed state deliberately
  // doesn't enter into it — a row's colour shouldn't change because a sibling
  // folder was opened.
  const heatByPath = useMemo(() => {
    const m = metricById(metric);
    const fileValues: number[] = [];
    const dirValues: number[] = [];
    for (const s of statsByPath.values()) (s.dir ? dirValues : fileValues).push(m.value(s));
    fileValues.sort((a, b) => a - b);
    dirValues.sort((a, b) => a - b);
    const out = new Map<string, { heat: number; rank: string }>();
    for (const [path, s] of statsByPath) {
      const scale = s.dir ? dirValues : fileValues;
      const v = m.value(s);
      out.set(path, { heat: heatFor(scale, v, m.direction), rank: percentileLabel(scale, v) });
    }
    return out;
  }, [statsByPath, metric]);
  const rootRef = useRef<HTMLDivElement>(null);
  useScrollShadow(rootRef, files);
  // Row (file or dir) under the keyboard cursor. Distinct from the open file
  // (`selectedFile`) because the cursor can sit on a folder; it follows the
  // open file whenever that changes (click, search-hit) so entering the tree
  // starts on the current file.
  const [cursor, setCursor] = useState<string | null>(selectedFile);
  useEffect(() => {
    if (selectedFile) setCursor(selectedFile);
  }, [selectedFile]);

  // j/k move the cursor up/down through every visible row — files and folders
  // alike; landing on a file opens it (like the request list's j/k). Space
  // toggles the folder under the cursor open/closed. Ignored while a field is
  // focused (so typing in the search box is unaffected). Only mounted when
  // search is inactive — CodebaseSearch swaps this tree for its results list
  // otherwise, which owns j/k there.
  const visibleRows = useMemo(() => flattenVisibleRows(tree, expanded), [tree, expanded]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const isNav = !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'j' || e.key === 'k');
      const isToggle = e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey;
      if (!isNav && !isToggle) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (!visibleRows.length) return;
      if (isToggle) {
        const row = visibleRows.find((n) => n.path === cursor);
        if (row?.type !== 'dir') return;
        e.preventDefault();
        onToggle(row.path);
        return;
      }
      e.preventDefault();
      const i = cursor ? visibleRows.findIndex((n) => n.path === cursor) : -1;
      const next =
        e.key === 'j'
          ? visibleRows[Math.min(visibleRows.length - 1, i + 1)]
          : visibleRows[i <= 0 ? 0 : i - 1];
      if (!next || next.path === cursor) return;
      setCursor(next.path);
      if (next.type === 'file') onSelectFile(next.path);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visibleRows, cursor, onSelectFile, onToggle]);

  // Keep the cursor row visible when j/k walks it off-screen (no-op when it's
  // already in view). Instant jump, like the request list's.
  useEffect(() => {
    if (!cursor) return;
    rootRef.current?.querySelector('.tree-row.active')?.scrollIntoView({ block: 'nearest' });
  }, [cursor, expanded]);

  if (!projectId) return <div className="project-page-placeholder">Select a project.</div>;
  if (files === null) return <div className="project-page-placeholder">Loading files…</div>;
  if (files.length === 0) return <div className="project-page-placeholder">No files found.</div>;

  // Clicking a row moves the cursor to it as well, so keyboard nav resumes from
  // wherever the mouse last acted.
  const selectFile = (path: string) => {
    setCursor(path);
    onSelectFile(path);
  };
  const toggleDir = (path: string) => {
    setCursor(path);
    onToggle(path);
  };

  return (
    <div className="tree" ref={rootRef}>
      {/* Named, not swallowed: when the count fails there are no numbers at all,
          and the reason is the only thing that makes it actionable — the same
          courtesy the review's peek pays when a project has no language server
          configured. Whatever went wrong is the orchestrator's sentence
          (Orchestrator#codebaseLoc); it counts with `scc` inside the project's
          container image, so a failure is about that image or podman, never a
          missing host install. */}
      {statsError && (
        <div className="tree-stats-error" role="status">
          No statistics: {statsError}.
        </div>
      )}
      {tree.map((n) => (
        <TreeRow
          key={n.path}
          node={n}
          depth={0}
          expanded={expanded}
          onToggle={toggleDir}
          cursor={cursor}
          onSelectFile={selectFile}
          statsByPath={statsByPath}
          metric={metric}
          heatByPath={heatByPath}
          shading={shading}
        />
      ))}
    </div>
  );
}
