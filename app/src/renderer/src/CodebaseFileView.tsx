import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  initialScrollTop,
  targetLine,
  targetNonce,
}: {
  projectId: string | null;
  filePath: string | null;
  // Persisted scrollTop for whichever file was open at last restart — only
  // consulted the first time this (project, file) pair is shown this
  // session; scrollMemory below takes over for any file revisited afterward.
  initialScrollTop?: number | null;
  // A line to scroll to and briefly highlight, set when the file was opened
  // from a search hit. `targetNonce` bumps on every hit-open so re-clicking the
  // same line re-triggers the jump; both are null/0 for tree-opened files.
  targetLine?: number | null;
  targetNonce?: number;
}): React.ReactElement {
  const [data, setData] = useState<CodebaseFile | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollMemory = useRef<Map<string, number>>(new Map());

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

  // Restore this file's scroll offset once its content has actually
  // rendered (before that, the pane is too short for scrollTop to take), and
  // remember further scrolling per (project, file) so switching files and
  // back within the session doesn't reset to the top. Shares the `.detail`
  // scroller with TaskDetail/ReviewView — same debounce-then-persist policy.
  useEffect(() => {
    if (!projectId || !filePath || !data) return;
    const scroller = rootRef.current?.closest('.detail') as HTMLElement | null;
    if (!scroller) return;
    const key = `${projectId}:${filePath}`;
    const mem = scrollMemory.current.get(key) ?? initialScrollTop ?? 0;
    scroller.scrollTop = mem;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const onScroll = () => {
      scrollMemory.current.set(key, scroller.scrollTop);
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => window.api.saveCodebaseScroll(projectId, scroller.scrollTop), 500);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (saveTimer) clearTimeout(saveTimer);
    };
  }, [projectId, filePath, data, initialScrollTop]);

  // Jump to a search hit's line once the file has rendered. Runs after the
  // scroll-restore effect above (so it wins when a hit is being opened) and
  // re-fires on `targetNonce` so re-clicking the same hit scrolls again.
  useEffect(() => {
    if (!data || !targetLine) return;
    const row = rootRef.current?.querySelector<HTMLTableRowElement>(`tr[data-ln="${targetLine}"]`);
    row?.scrollIntoView({ block: 'center' });
  }, [data, targetLine, targetNonce]);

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
    <div className="codebase-file" ref={rootRef}>
      <div className="codebase-file-head">{filePath}</div>
      <div className="codebase-file-body">
        <table className="lines codebase-lines">
          <tbody>
            {lines.map((_, i) => (
              <tr className={`row ${targetLine === i + 1 ? 'target' : ''}`} key={i} data-ln={i + 1}>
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
