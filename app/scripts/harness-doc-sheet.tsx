// React entry for the doc-reference side-sheet harness
// (harness-doc-sheet.html / screenshot-doc-sheet.sh). Mounts the REAL Markdown
// component (src/renderer/src/markdown.tsx), which renders the doc reference and
// mounts the REAL DocSheet (src/renderer/src/DocSheet.tsx) — not a
// reimplementation — inside a sample agent .msg-card, so the
// click-link → sheet-opens interaction can be driven and captured without a
// live orchestrator + task.
//
// The only stub is `window.api.readAttachmentText`, which in the app is an IPC
// read of the snapshotted `.md` file out of ~/.greenhouse/attachments; here it
// returns the sample doc below. Everything downstream of it (the link markup,
// sheet, Markdown rendering of the doc) is production code.
//
// Rendered inside <React.StrictMode>, matching how the real app mounts
// (main.tsx) — see harness-image-flip.tsx for why that's load-bearing for
// animation capture.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../src/renderer/src/markdown';

const DOC_URL = 'attachment://doc/8f1c2d34-0000-4000-8000-abcdef123456.md';
// The repo-relative path of the doc the agent committed, as the orchestrator
// writes it into the rewritten link's Markdown title — the sheet's header.
const DOC_PATH = 'design/line-migration.md';

// What the orchestrator stored after copying the agent's `.md` file out of its
// container — i.e. what the sheet reads back and renders.
const DOC = `# Line-migration rewrite

Anchors stay immutable at \`(commit, file, side, line)\`; only the *display*
position is recomputed, so a bad migration can never lose a comment.

## Cases handled

| Change on the anchored line | Migrated to | Fallback |
| --- | --- | --- |
| context (unchanged) | same content, new number | — |
| line deleted | nearest surviving hunk edge | thread marked stale |
| file renamed | followed via \`--find-renames\` | anchor kept, shown detached |

## Walking one hunk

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

(window as unknown as { api: { readAttachmentText: (u: string) => Promise<string> } }).api = {
  readAttachmentText: async () => DOC,
};

const source =
  `Rewrote the line migration so an anchor survives a rebase — the write-up is in ` +
  `[Line-migration rewrite](${DOC_URL} "${DOC_PATH}"), and the review-view doc is updated ` +
  `to match.\n`;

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
