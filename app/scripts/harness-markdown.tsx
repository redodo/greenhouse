// React entry for the Markdown block-rendering harness
// (harness-markdown.html / screenshot-markdown.sh). Mounts the REAL Markdown
// component (src/renderer/src/markdown.tsx) against the real production
// stylesheet over a sample doc body that exercises the two blocks that used to
// render wrong: a `---` thematic break, and list items (and a paragraph) the
// source hard-wraps across lines with an inline span straddling the wrap.
//
// No orchestrator, no task, no IPC — this text embeds nothing that has to be
// read out of a repo, so the component renders standalone.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../src/renderer/src/markdown';

// Hard-wrapped the way a committed design doc (or an agent's write-up) is:
// every `**…**` below opens on one line and closes on the next.
const SOURCE = `## What the recorder costs

Lane A answers "did the line the agent wrote actually run", which nothing in
the review answers today.

---

- **"Capture all program runs" is the wrong unit.** Across 33 real task
  workspaces the agents made **2,488 Bash calls, of which 757 (30%) executed
  code** — 358 test/build invocations and 391 ad-hoc one-liners.
- **Storage is a non-problem for the cheap tier and a budget question for the
  expensive one.** The whole orchestrator suite distills to 23.8 KB gzipped of
  per-line hit counts; one value-recording of a single real call is 96 KB.
- **Generic across languages? The producer can't be; the artifact can** — a
  second recorder for a second language was *49 lines* of \`sys.settrace\`.

***

1. Pick the lane, then the format — the portable one already exists and is
   **LCOV**.
2. Ship recorders for the runtimes we see, with the format written down so a
   project can bring its own later.
`;

function Harness(): React.ReactElement {
  return (
    <div className="harness">
      <Markdown source={SOURCE} />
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
