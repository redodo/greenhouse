import React, { useEffect, useMemo, useState } from 'react';
import type { CodebaseFile } from './env';
import { highlightAllLines, langFor } from './highlight';

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// Main-content pane for the Codebase tab: fetches one file's raw content and
// renders it as a line-numbered, syntax-highlighted table — same `.lines`
// styling as ReviewView's diff table, minus the diff/comment machinery.
// Unlike the diff view (which highlights per-line), this has the whole file
// up front, so it highlights the full content in one pass via
// `highlightAllLines` — preserving cross-line grammar state such as
// multi-line comments/strings and JS embedded in <script> tags.
export default function CodebaseFileView({
  projectId,
  filePath,
}: {
  projectId: string | null;
  filePath: string | null;
}): React.ReactElement {
  const [data, setData] = useState<CodebaseFile | null>(null);

  useEffect(() => {
    setData(null);
    if (!projectId || !filePath) return;
    let cancelled = false;
    window.api.readCodebaseFile(projectId, filePath).then((d) => {
      if (!cancelled) setData(d);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, filePath]);

  const lang = filePath ? langFor(filePath) : null;
  const lines = useMemo(() => {
    if (!data || data.binary || data.truncated) return [];
    const content = data.content.endsWith('\n') ? data.content.slice(0, -1) : data.content;
    return content.length ? content.split('\n') : [];
  }, [data]);
  const html = useMemo(
    () => (lines.length ? highlightAllLines(lines.join('\n'), lang) : []),
    [lines, lang],
  );

  if (!filePath) return <div className="placeholder">Select a file to view its contents.</div>;
  if (!data) return <div className="placeholder">Loading…</div>;
  if (data.binary) return <div className="placeholder">Binary file — not shown.</div>;
  if (data.truncated) {
    return <div className="placeholder">File too large to display ({fmtBytes(data.size)}).</div>;
  }

  return (
    <div className="codebase-file">
      <div className="codebase-file-head">{filePath}</div>
      <div className="codebase-file-body">
        <table className="lines codebase-lines">
          <tbody>
            {lines.map((_, i) => (
              <tr className="row" key={i}>
                <td className="ln">{i + 1}</td>
                <td className="code">
                  <span dangerouslySetInnerHTML={{ __html: html[i] }} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
