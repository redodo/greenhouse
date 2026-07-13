import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
  selectedFile,
  onSelectFile,
}: {
  node: TreeNode;
  depth: number;
  expanded: Set<string>;
  onToggle: (path: string) => void;
  selectedFile: string | null;
  onSelectFile: (path: string) => void;
}): React.ReactElement {
  const indent = { paddingLeft: 8 + depth * 14 };
  if (node.type === 'file') {
    return (
      <div
        className={`tree-row tree-file ${selectedFile === node.path ? 'active' : ''}`}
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
      <div className="tree-row tree-dir" style={indent} title={node.path} onClick={() => onToggle(node.path)}>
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
            selectedFile={selectedFile}
            onSelectFile={onSelectFile}
          />
        ))}
    </>
  );
}

// Sidebar directory tree for the Codebase tab — lists the project's host repo
// working tree (tracked + untracked-but-not-ignored files) and lets the user
// drill into a file, which CodebaseFileView then renders in the main pane.
export default function CodebaseTree({
  projectId,
  selectedFile,
  onSelectFile,
}: {
  projectId: string | null;
  selectedFile: string | null;
  onSelectFile: (path: string) => void;
}): React.ReactElement {
  const [files, setFiles] = useState<string[] | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  useEffect(() => {
    setFiles(null);
    setExpanded(new Set());
    if (!projectId) return;
    let cancelled = false;
    window.api.listCodebaseFiles(projectId).then((list) => {
      if (!cancelled) setFiles(list);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const tree = useMemo(() => buildTree(files ?? []), [files]);

  const toggle = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  if (!projectId) return <div className="project-page-placeholder">Select a project.</div>;
  if (files === null) return <div className="project-page-placeholder">Loading files…</div>;
  if (files.length === 0) return <div className="project-page-placeholder">No files found.</div>;

  return (
    <div className="tree">
      {tree.map((n) => (
        <TreeRow
          key={n.path}
          node={n}
          depth={0}
          expanded={expanded}
          onToggle={toggle}
          selectedFile={selectedFile}
          onSelectFile={onSelectFile}
        />
      ))}
    </div>
  );
}
