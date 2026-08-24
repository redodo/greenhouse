// React entry for the Codebase-statistics harness (harness-codebase-stats.html /
// screenshot-codebase-stats.sh). Mounts the REAL sidebar pair — CodebaseSearch
// (which owns the statistic picker) wrapping CodebaseTree — inside the real
// .sidebar chrome the Codebase tab puts them in, so the picker, the row layout,
// the right-aligned numbers and the hover breakdown are all production code.
//
// The data is real too: screenshot-codebase-stats.sh runs the orchestrator's own
// scc wrapper (orchestrator/src/scc.ts) over THIS repo and writes the file list +
// per-file statistics into harness-codebase-stats.data.js as
// `window.__CODEBASE_STATS__`, which the stubs below serve as the IPC calls the
// two components make. Nothing in the numbers is hand-written.
import React from 'react';
import { createRoot } from 'react-dom/client';
import CodebaseTree from '../src/renderer/src/CodebaseTree';
import CodebaseSearch from '../src/renderer/src/CodebaseSearch';
import { DEFAULT_METRIC, type MetricId } from '../src/renderer/src/codebase-metrics';
import type { FileStats } from '../src/renderer/src/env';

type Data = { files: string[]; stats: Record<string, FileStats> };
const DATA: Data = (window as unknown as { __CODEBASE_STATS__: Data }).__CODEBASE_STATS__;

// `?stats-error=1` captures the other state of the same sidebar: the count failed,
// so no numbers at all and the tree's one explanatory line instead.
const STATS_ERROR = new URLSearchParams(location.search).get('stats-error');

(window as unknown as { api: Record<string, unknown> }).api = {
  listCodebaseFiles: async () => DATA.files,
  codebaseLoc: async () =>
    STATS_ERROR
      ? { files: {}, error: 'this image has no scc — rebuild the sandbox image' }
      : { files: DATA.stats },
  // The revision picker and the search box are part of the real header being
  // captured, so they get the stubs they need to render quietly.
  listCodebaseRevisions: async () => [],
  searchCodebase: async () => ({ results: [], fileMatches: [] }),
};

function Harness(): React.ReactElement {
  const [expanded, setExpanded] = React.useState<Set<string>>(
    new Set(['app', 'app/src', 'app/src/renderer', 'app/src/renderer/src', 'orchestrator', 'orchestrator/src']),
  );
  const [file, setFile] = React.useState<string | null>('app/src/renderer/src/CodebaseTree.tsx');
  const [metric, setMetric] = React.useState<MetricId>(DEFAULT_METRIC);
  const [shading, setShading] = React.useState(true);
  return (
    <aside className="sidebar" style={{ width: 320, flexBasis: 320, height: '100vh' }}>
      <CodebaseSearch
        projectId="p1"
        revision={null}
        onRevisionChange={() => {}}
        metric={metric}
        onMetricChange={setMetric}
        shading={shading}
        onShadingChange={setShading}
        onOpen={(p) => setFile(p)}
      >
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
          metric={metric}
          shading={shading}
        />
      </CodebaseSearch>
    </aside>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
