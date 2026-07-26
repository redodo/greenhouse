// React entry for the Codebase-tree LOC harness (harness-codebase-loc.html /
// screenshot-codebase-loc.sh). Mounts the REAL CodebaseTree (CodebaseTree.tsx)
// inside the real .sidebar chrome the Codebase tab puts it in, so the row layout,
// the right-aligned counts and the hover breakdown are all production code.
//
// The data is real too: screenshot-codebase-loc.sh runs the orchestrator's own
// counter (orchestrator/src/cloc.js) over THIS repo and writes the file list +
// counts into harness-codebase-loc.data.js as `window.__CODEBASE_LOC__`, which
// the stubs below serve as the two IPC calls the tree makes. Nothing in the
// numbers is hand-written.
import React from 'react';
import { createRoot } from 'react-dom/client';
import CodebaseTree from '../src/renderer/src/CodebaseTree';

type Data = { files: string[]; loc: Record<string, { language: string; code: number; comment: number; blank: number }> };
const DATA: Data = (window as unknown as { __CODEBASE_LOC__: Data }).__CODEBASE_LOC__;

(window as unknown as { api: Record<string, unknown> }).api = {
  listCodebaseFiles: async () => DATA.files,
  codebaseLoc: async () => ({ files: DATA.loc }),
};

function Harness(): React.ReactElement {
  const [expanded, setExpanded] = React.useState<Set<string>>(
    new Set(['app', 'app/src', 'app/src/renderer', 'app/src/renderer/src', 'orchestrator', 'orchestrator/src']),
  );
  const [file, setFile] = React.useState<string | null>('app/src/renderer/src/CodebaseTree.tsx');
  return (
    <aside className="sidebar" style={{ width: 320, flexBasis: 320, height: '100vh' }}>
      <CodebaseTree
        projectId="p1"
        revision={null}
        selectedFile={file}
        onSelectFile={setFile}
        expanded={expanded}
        onToggle={(p) =>
          setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(p)) next.delete(p);
            else next.add(p);
            return next;
          })
        }
      />
    </aside>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
