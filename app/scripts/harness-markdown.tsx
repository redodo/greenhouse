// React entry for the Markdown rendering harness (harness-markdown.html /
// screenshot-markdown.sh). Mounts the REAL Markdown component
// (src/renderer/src/markdown.tsx) against the real production stylesheet over a
// sample body that exercises every construct the renderer has been asked for in
// a bug report, plus the ones the hand-rolled parser it now delegates to marked
// never handled at all: a `---` thematic break, hard-wrapped list items with an
// inline span straddling the wrap, a nested `*em*` inside a `**bold**`, nested
// lists, task lists, backslash escapes, emphasis markers inside inline code, and
// raw HTML (which must stay inert text).
//
// No orchestrator, no task, no IPC — this text embeds nothing that has to be
// read out of a repo, so the component renders standalone.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../src/renderer/src/markdown';

// Hard-wrapped the way a committed design doc (or an agent's write-up) is:
// every `**…**` in the first list opens on one line and closes on the next.
const SOURCE = `## What the recorder costs

Lane A answers "did the line the agent wrote actually run", which nothing in
the review answers today.

---

- **"Capture all program runs" is the wrong unit.** Across 33 real task
  workspaces the agents made **2,488 Bash calls, of which 757 (30%) executed
  code** — 358 test/build invocations and 391 ad-hoc one-liners.
- **Generic across languages? The producer can't be; the artifact can** — a
  second recorder for a second language was *49 lines* of \`sys.settrace\`.
- **Capturing *every* variable in that function, not just the clicked one,
  costs 54 ms and 83 KB more — and no memory at all** (§7.1: 130 MB vs 131 MB
  peak). The number of statements executed is what sets the price.

##### Still open

- The two lanes, and what each one costs:
  - **Lane A** — line hits only, 23.8 KB gzipped for the whole suite.
  - **Lane B** — recorded values, 96 KB for _one_ call.
- [ ] pick the lane
- [x] write the format down

> A cost of \`2 ** 3\` per statement is fine; a cost of 2 \\* 8 per *program* is not.

| lane | overhead | artifact |
| :--- | -------: | :------: |
| A    |    +1.8% | LCOV     |
| B    |    +47 s | JSON     |

Measured in [\`complexity-metrics-spike.md\`](design/complexity-metrics-spike.md) §12, and
attached as [**raw**-counts.json](attachment://file/abc-123.json) — a reference's label
carries markup like any other link text.

Raw HTML in a reply is text, never markup: <script>alert(1)</script>.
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
