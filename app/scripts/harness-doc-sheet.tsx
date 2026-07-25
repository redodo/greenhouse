// React entry for the doc-reference side-sheet harness
// (harness-doc-sheet.html / screenshot-doc-sheet.sh). Mounts the REAL Markdown
// component (src/renderer/src/markdown.tsx), which renders the doc reference and
// mounts the REAL DocSheet (src/renderer/src/DocSheet.tsx) — not a
// reimplementation — inside a sample agent .msg-card, so the
// click-link → sheet-opens interaction can be driven and captured without a
// live orchestrator + task.
//
// The doc is referenced the current (revision-aware) way — a `repo-file://`
// link read live via `readCodebaseFile`/`listCodebaseRevisions` (the doc-sheet
// popout no longer copies a static snapshot out at signal time), which is what
// lets the sheet show a revision selector. Its own body links a sibling doc —
// a plain relative link, exactly as it'd read straight out of the committed
// file — so clicking it pushes a second sheet onto the same stack, at the
// same revision (see markdown.tsx's fileContext/onOpenDoc, DocSheet.tsx's
// stack). Everything downstream of the two stubbed IPCs (the link markup,
// sheet stack, revision picker, Markdown rendering) is production code.
//
// Rendered inside <React.StrictMode>, matching how the real app mounts
// (main.tsx) — see harness-image-flip.tsx for why that's load-bearing for
// animation capture.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../src/renderer/src/markdown';

const PROJECT_ID = 'greenhouse';
const COMMIT = '8f1c2d34e9a0b1c2d3e4f5061728394a5b6c7d8';
const DOC_PATH = 'design/line-migration.md';
const DOC_URL = `repo-file://${encodeURIComponent(PROJECT_ID)}/${encodeURIComponent(COMMIT)}/${encodeURIComponent(DOC_PATH)}`;

// What the doc's own commit holds at `design/line-migration.md` — read live
// via readCodebaseFile below, exactly as the real sheet does.
const DOC = `# Line-migration rewrite

Anchors stay immutable at \`(commit, file, side, line)\`; only the *display*
position is recomputed, so a bad migration can never lose a comment. See
[the walking algorithm](./line-migration-walk.md) for how a single hunk is
matched.

## Cases handled

| Change on the anchored line | Migrated to | Fallback |
| --- | --- | --- |
| context (unchanged) | same content, new number | — |
| line deleted | nearest surviving hunk edge | thread marked stale |
| file renamed | followed via \`--find-renames\` | anchor kept, shown detached |
`;

// The sibling doc `design/line-migration.md`'s own relative link resolves to —
// opened as a second, deeper sheet in the same stack, at the same commit.
const NESTED_DOC = `# Walking one hunk

\`\`\`js
for (const h of hunks) {
  if (line < h.oldStart) break;
  if (line < h.oldStart + h.oldLines) return migrateInside(h, line);
  delta += h.newLines - h.oldLines;
}
return line + delta;
\`\`\`

- Two-pass: hunks first, then a content check inside the matched hunk.
- Rebase and plain commits go through the same path — no special-casing.
- Measured on the 1.4k-line diff fixture: **0.6 ms** for 240 threads.
`;

const FILES: Record<string, string> = {
  [DOC_PATH]: DOC,
  'design/line-migration-walk.md': NESTED_DOC,
};

(
  window as unknown as {
    api: {
      readAttachmentText: (u: string) => Promise<string>;
      readCodebaseFile: (projectId: string, path: string, revision: string | null) => Promise<unknown>;
      listCodebaseRevisions: (projectId: string) => Promise<{ branches: string[]; currentBranch: string | null }>;
    };
  }
).api = {
  readAttachmentText: async () => DOC,
  readCodebaseFile: async (_projectId, path) => {
    const content = FILES[path];
    if (content == null) throw new Error(`no such file: ${path}`);
    return { path, size: content.length, truncated: false, binary: false, content };
  },
  listCodebaseRevisions: async () => ({ branches: ['main'], currentBranch: 'main' }),
};

const source =
  `Rewrote the line migration so an anchor survives a rebase — the write-up is in ` +
  `[Line-migration rewrite](${DOC_URL}), and the review-view doc is updated to match.\n`;

function Harness(): React.ReactElement {
  return (
    <div className="harness">
      <div className="msg-card agent">
        <div className="msg-card-head">
          <span className="msg-card-who agent">Agent</span>
          <span className="msg-card-kind">submitted for review</span>
          <span className="msg-card-time">Jul 25 14:31</span>
        </div>
        <div className="msg-card-body msg-md">
          <Markdown source={source} />
        </div>
      </div>
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <React.StrictMode>
    <Harness />
  </React.StrictMode>,
);
