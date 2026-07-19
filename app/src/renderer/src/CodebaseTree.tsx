import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronIcon, CodeIcon, FileIcon, FileImageIcon, FileTextIcon, FolderIcon, FolderOpenIcon } from './icons';
import { langFor } from './highlight';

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

function TreeRow({
  node,
  depth,
  expanded,
  onToggle,
  cursor,
  onSelectFile,
}: {
  node: TreeNode;
  depth: number;
  expanded: Set<string>;
  onToggle: (path: string) => void;
  // Path of the row under the keyboard cursor (file or dir); it, not just the
  // open file, carries the .active highlight so j/k is visible on folders too.
  cursor: string | null;
  onSelectFile: (path: string) => void;
}): React.ReactElement {
  const indent = { paddingLeft: 8 + depth * 14 };
  if (node.type === 'file') {
    return (
      <div
        className={`tree-row tree-file ${cursor === node.path ? 'active' : ''}`}
        style={indent}
        title={node.path}
        onClick={() => onSelectFile(node.path)}
      >
        <span className="tree-icon">
          <FileTypeIcon path={node.path} />
        </span>
        <span className="tree-label">{node.name}</span>
      </div>
    );
  }
  const isOpen = expanded.has(node.path);
  return (
    <>
      <div
        className={`tree-row tree-dir ${cursor === node.path ? 'active' : ''}`}
        style={indent}
        title={node.path}
        onClick={() => onToggle(node.path)}
      >
        <ChevronIcon className={`tree-chevron ${isOpen ? 'open' : ''}`} />
        <span className="tree-icon">{isOpen ? <FolderOpenIcon /> : <FolderIcon />}</span>
        <span className="tree-label">{node.name}</span>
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
}: {
  projectId: string | null;
  // The tab's selected revision (null = working tree); the file list is fetched
  // for it so the tree reflects whichever revision is being browsed.
  revision: string | null;
  selectedFile: string | null;
  onSelectFile: (path: string) => void;
  expanded: Set<string>;
  onToggle: (path: string) => void;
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

  const tree = useMemo(() => buildTree(files ?? []), [files]);
  const rootRef = useRef<HTMLDivElement>(null);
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
      {tree.map((n) => (
        <TreeRow
          key={n.path}
          node={n}
          depth={0}
          expanded={expanded}
          onToggle={toggleDir}
          cursor={cursor}
          onSelectFile={selectFile}
        />
      ))}
    </div>
  );
}
