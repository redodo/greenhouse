// React entry for the activity-sheet morph harness
// (harness-activity-sheet.html / screenshot-activity-sheet.sh).
//
// The subject is the *transition* between the collapsed activity (the working
// row + connector + peek box mid-turn, or a finished turn's "Agent worked" row)
// and the expanded ActivitySheet — the real components from
// src/renderer/src/ActivityPane.tsx mounted in the same DOM the sheet measures
// against in the app (a .detail scroller with a .detail-sticky header and a
// .convo-timeline), so its open/close morph plays exactly as production.
//
// Nothing happens on a timer — the capture script cues it (window.begin lands
// the live turn's steps, making the peek box appear, or with `?arrive` mounts the
// whole entry with them already in it) and then opens/closes the sheet with real
// clicks, so frames can be anchored on the animations instead of raced against
// them.
//
// Rendered inside <React.StrictMode>, matching how the real app mounts
// (main.tsx) — and, as in harness-image-flip.tsx, load-bearing rather than
// decorative. StrictMode double-invokes layout effects in a dev build, and the
// open morph's FLIP measures its "Last" off the live box: a second invocation
// reading that through the first's inverted `height` measured the collapsed
// height as the expanded one, so the reveal had nothing to animate and the box
// snapped to its real height at the end. Without this wrapper the harness
// captured a clean open the app never played. Keep it.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ActivityPeek, ActivitySheet, TurnActivity, WorkedLabel } from '../src/renderer/src/ActivityPane';
import type { ActivityItem } from '../src/renderer/src/env';

// The peek box/sheet render agent prose as Markdown, which resolves
// request-id-shaped tokens through window.api; nothing else here touches it.
(window as unknown as { api: Record<string, unknown> }).api = {
  resolveRequestRefs: async () => ({}),
  openTaskWindow: () => {},
};

const act = (o: Partial<ActivityItem>): ActivityItem => ({
  kind: 'tool',
  text: '',
  ts: Date.parse('2026-07-21T09:15:04Z'),
  ...o,
});

// Turn ids in the orchestrator's own shape, so each entry's connector route is
// a real generated one (and stable across captures).
const TURN = '041308f0';
const WORKED_TURN = 'f6d5c622';

// A finished earlier turn, for the "expand a worked row" fixture.
const WORKED: ActivityItem[] = [
  act({ kind: 'text', text: 'Reading the review-view spec before touching the diff.' }),
  act({ kind: 'tool', tool: 'Read', text: 'design/review-view.md' }),
  act({ kind: 'result', text: '412 lines' }),
  act({ kind: 'tool', tool: 'Edit', text: 'app/src/renderer/src/ReviewView.tsx' }),
  act({ kind: 'tool', tool: 'Bash', text: 'bun run typecheck' }),
  act({ kind: 'result', text: 'tsc --noEmit: clean' }),
  act({ kind: 'done', text: 'Submitted for review' }),
].map((it) => ({ ...it, turn: WORKED_TURN }));

// How many read/result pairs pad the live turn's history — `?steps=N` on the
// harness URL, so a capture can ask for the feed a *long* turn hands the sheet
// (a real one runs hundreds of steps) rather than only the short one the gif
// reads best at. The morph's cost is a function of how much feed the sheet
// mounts, so this is what STEPS=<n> on scripts/screenshot-activity-sheet.sh
// drives.
const PAIRS = Number(new URLSearchParams(location.search).get('steps') || 9);

// Which way the live activity comes on screen — the question the connector's
// draw-on exists to answer (see ActivityPeek's `appearing`). Without `?arrive`
// the peek is already up showing its row alone, and window.begin() lands the
// turn's first steps: the box *appears* under the row, so the line draws itself
// on out of the node. With it, window.begin() instead mounts the whole entry with
// those steps already in it — what opening a request mid-turn does — in one of
// the two orders RequestDetail really mounts it in, since the timeline waits on
// the conversation's load while the box waits on the activity's:
//
//   arrive=tab   the feed settled long ago, so the peek paints its box and its
//                steps in one go. This is coming back to the Conversation tab,
//                and a conversation that loaded after the activity did.
//   arrive=load  the box paints before the feed settles, which is a conversation
//                that loaded first: `settled` is false for this peek's first two
//                frames, exactly as useActivity leaves it.
//
// Both are ordinary, and each hid one of the two squiggle bugs
// scripts/screenshot-connector-draw.sh captures.
const ARRIVE = new URLSearchParams(location.search).get('arrive');

// What the live turn has done so far: enough steps that the expanded feed
// genuinely scrolls (a real turn runs hundreds), with the latest thought and
// tail steps at the end — the part the peek box shows.
const LIVE: ActivityItem[] = [
  act({ kind: 'text', text: 'Mapping how the peek box, connector and sheet fit together.' }),
  ...Array.from({ length: PAIRS }, (_, i) => [
    act({ kind: 'tool', tool: 'Read', text: `src/renderer/src/fixture-${i}.tsx` }),
    act({ kind: 'result', text: `${240 + i * 31} lines` }),
  ]).flat(),
  act({ kind: 'text', text: 'The failing test pins the old copy — updating it to the new label.' }),
  act({ kind: 'tool', tool: 'Read', text: 'src/renderer/src/ActivityPane.tsx' }),
  act({ kind: 'result', text: '1098 lines' }),
  act({ kind: 'tool', tool: 'Edit', text: 'src/renderer/src/styles.css' }),
  act({ kind: 'tool', tool: 'Bash', text: 'bun run build' }),
  act({ kind: 'result', text: 'built in 1.9s' }),
  act({ kind: 'tool', tool: 'Bash', text: 'bun run test' }),
  act({ kind: 'result', text: '42 passed (4 files)' }),
];

// The steps that land afterwards, one per window.land() — each sends a dot
// down the connector, in the peek box and in the open sheet alike.
const LANDING: ActivityItem[] = [
  act({ kind: 'tool', tool: 'Bash', text: 'bash scripts/screenshot.sh' }),
  act({ kind: 'result', text: 'wrote .agent/attachments/screenshot.png' }),
];

function Harness(): React.ReactElement {
  const [begun, setBegun] = useState(false);
  const [landed, setLanded] = useState(0);
  const [sheetKey, setSheetKey] = useState<string | null>(null);
  // What useActivity's `ready` does: false until the backfill has painted, two
  // frames after it lands. Only `arrive=load` starts under it — every other
  // fixture's feed is one the peek has been watching all along.
  const [settled, setSettled] = useState(ARRIVE !== 'load');
  const w = window as unknown as { begin: () => void; land: () => void };
  w.begin = () => {
    setBegun(true);
    if (!settled) requestAnimationFrame(() => requestAnimationFrame(() => setSettled(true)));
  };
  w.land = () => setLanded((n) => Math.min(n + 1, LANDING.length));

  const liveItems = begun
    ? [...LIVE, ...LANDING.slice(0, landed)].map((it) => ({ ...it, turn: TURN }))
    : [];

  const sheetItems = sheetKey === 'live' ? liveItems : sheetKey === 'worked' ? WORKED : null;
  const sheetHead =
    sheetKey === 'live'
      ? {
          label: 'Agent is working…',
          spin: true,
          tokens: 48200,
          cached: 1200000,
          input: 5300,
          output: 12800,
          cacheCreation: 30100,
          cost: 0.42,
        }
      : sheetKey === 'worked'
        ? {
            label: <WorkedLabel durationMs={5 * 60_000} />,
            spin: false,
            tokens: 231000,
            cached: 5400000,
            input: 20100,
            output: 88000,
            cacheCreation: 122900,
            cost: 1.94,
          }
        : null;

  return (
    <div className="detail">
      <div className="detail-pane">
        <div className="detail-sticky">
          <div className="detail-head">
            <div className="title-with-badge">
              <h2 className="detail-title">Polished activity popout</h2>
            </div>
            <div className="detail-subhead">
              <button className="pause-btn">⏸ Pause</button>
              <span className="badge" style={{ background: '#3fb950' }}>
                WORKING
              </span>
              <code className="id">3985c4bd</code>
              <span className="base">base: main</span>
            </div>
          </div>
          <nav className="req-tabs">
            {['Conversation', 'Commits', 'Checks', 'Files changed'].map((label, i) => (
              <button key={label} className={`req-tab ${i === 0 ? 'active' : ''}`}>
                {label}
              </button>
            ))}
          </nav>
        </div>

        {sheetItems && sheetKey && sheetHead && (
          <ActivitySheet
            items={sheetItems}
            activityKey={sheetKey}
            head={sheetHead}
            onClose={() => setSheetKey(null)}
          />
        )}

        <div className="detail-body">
          <div className="convo-timeline">
            <div className="tl-track">
              <div className="msg-card human">
                <div className="msg-card-head">
                  <span className="msg-card-who human">You</span>
                  <span className="msg-card-kind">requested</span>
                  <span className="msg-card-time">Jul 21 09:12</span>
                </div>
                <div className="msg-card-body msg-md">
                  Please take a close look at the activity popout. Its animation stems from the time
                  where activities were full width parts of the conversation.
                </div>
              </div>

              <div className="msg-card agent activity">
                <TurnActivity
                  items={WORKED}
                  durationMs={5 * 60_000}
                  tokens={231000}
                  cached={5400000}
                  input={20100}
                  output={88000}
                  cacheCreation={122900}
                  cost={1.94}
                  activityKey="worked"
                  onOpen={() => setSheetKey('worked')}
                />
              </div>

              <div className="msg-card agent">
                <div className="msg-card-head">
                  <span className="msg-card-who agent">Agent</span>
                  <span className="msg-card-kind">replied</span>
                  <span className="msg-card-time">Jul 21 09:14</span>
                </div>
                <div className="msg-card-body msg-md">
                  Done — the review view now anchors comments to the new range shape. Taking another
                  pass over the peek design next.
                </div>
              </div>

              {(begun || !ARRIVE) && (
                <div className="msg-card agent live">
                  <ActivityPeek
                    items={liveItems}
                    status="Agent is working…"
                    spin
                    tokens={48200}
                    cached={1200000}
                    input={5300}
                    output={12800}
                    cacheCreation={30100}
                    cost={0.42}
                    settled={settled}
                    activityKey="live"
                    onOpen={() => setSheetKey('live')}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Harness />
  </React.StrictMode>,
);
