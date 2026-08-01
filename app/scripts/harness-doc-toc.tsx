// React entry for the Markdown table-of-contents harness
// (harness-doc-toc.html / screenshot-doc-toc.sh). Mounts the REAL Markdown
// component, which opens the REAL file sheet (src/renderer/src/FileSheet.tsx)
// with the REAL TOC (src/renderer/src/markdown-toc.tsx) over stubbed IPC — so
// the two layouts (docked column / header-button overlay) and the switch
// between them can be driven and captured without a live orchestrator + task.
//
// The only thing that decides which layout is showing is how wide the sheet is,
// and that is the reviewer's drag (sheets.tsx) — so the capture drags the
// sheet's own resizer rather than resizing the window.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../src/renderer/src/markdown';

const PROJECT_ID = 'greenhouse';
const COMMIT = '28862ddf19a0b1c2d3e4f5061728394a5b6c7d8';
const DOC_PATH = 'design/side-sheets.md';
const DOC_URL = `repo-file://${encodeURIComponent(PROJECT_ID)}/${encodeURIComponent(COMMIT)}/${encodeURIComponent(DOC_PATH)}`;

const DOC = `# Side sheets

Every sheet the review opens — a peek, a deep dive, a search, a whole file —
lives on **one stack**, over one scrim, with the frame and the Escape handling
shared. What a sheet can open next is a capability it receives, not something it
implements.

## The kinds

A sheet is one of four things. They differ in their body and in nothing else:
the header, the width, the fan-out and the way they leave are the stack's.

### Peek

An identifier resolved through the project's own language server, in the
project's own image. Definition, references, and the snippet around each.

### Deep dive

A chat with the agent about a selection, anchored to the lines it was made on.
It takes a real turn, and it is explicitly not work.

### Search

A plain string search over whichever tree the surface reads, opened from a
selection and then the reviewer's to edit.

### File

A whole file, read live at a revision the sheet's own picker points at. A
Markdown file renders through the app's own Markdown — which is where this
table of contents comes in.

## The trigger matrix

| Surface | peek | search | ask | file |
| --- | --- | --- | --- | --- |
| review diff | yes | yes | yes | yes |
| codebase file | yes | yes | no | yes |
| peek snippet | yes | yes | no | yes |
| file sheet | yes | yes | see below | yes |

## Why ask is withheld off the source

Only a task's own clone is a tree the agent can see. A file read at a project
revision is peekable but not askable — the agent would be answering about lines
it doesn't have.

## Width

One width, the reviewer's, dragged on the frontmost sheet's left edge and
remembered. Per-kind widths made the trail unreadable: a narrower sheet on top
of a wider one left a slab of the covered sheet showing instead of the step.
`;

(
  window as unknown as {
    api: {
      readCodebaseFile: (projectId: string, path: string, revision: string | null) => Promise<unknown>;
      listCodebaseRevisions: (projectId: string) => Promise<{ branches: string[]; currentBranch: string | null }>;
    };
  }
).api = {
  readCodebaseFile: async (_projectId, path) => {
    if (path !== DOC_PATH) throw new Error(`no such file: ${path}`);
    return { path, size: DOC.length, truncated: false, binary: false, content: DOC };
  },
  listCodebaseRevisions: async () => ({ branches: ['main'], currentBranch: 'main' }),
};

// The width is remembered in localStorage, so a previous capture's drag must not
// decide what this one opens at.
localStorage.removeItem('sheetW');

const source = `Wrote up the stack itself — see [Side sheets](${DOC_URL}) for the kinds and the trigger matrix.\n`;

function Harness(): React.ReactElement {
  return (
    <div className="harness">
      <div className="msg-card agent">
        <div className="msg-card-head">
          <span className="msg-card-who agent">Agent</span>
          <span className="msg-card-kind">submitted for review</span>
          <span className="msg-card-time">Aug 1 09:12</span>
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
