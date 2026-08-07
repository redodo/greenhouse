// React entry for the live-activity connector harness
// (harness-activity-connector.html / screenshot-activity-connector.sh).
//
// Default fixture: the REAL ActivityPeek from src/renderer/src/ActivityPane.tsx —
// the working row, the connector and the peek box the conversation shows mid-turn
// — four of them, each under a different turn id, so the four lines in a capture
// are four the generator really came up with and their draw-on + travelling dots
// are the production animations rather than a copy of them.
//
// `?fixture=variety` is the other half of the story a capture has to tell, which
// four cells can't: a contact sheet of many generated routes at once, for judging
// the spread and that the rules hold. Those tiles are NOT the app — they are the
// generator's output drawn against reference geometry (the dashed box is
// connector-path's own BOUNDS, the disc and the box edge are where the node and
// the peek box sit), though the stroke is the real .connector-line.
//
// Nothing happens on a timer — the capture script cues it (window.begin lands a
// turn's first steps, which is what makes the box appear and draws the line;
// window.land lands one more, which sends a dot down it), so frames can be
// anchored on the animations instead of raced against them.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ActivityPeek } from '../src/renderer/src/ActivityPane';
import {
  BOUNDS,
  NODE_CENTRE,
  PATH_END,
  TUNING,
  connectorPath,
  samplePath,
  tightestBend,
} from '../src/renderer/src/connector-path';
import type { ActivityItem } from '../src/renderer/src/env';

// The peek box renders agent prose as Markdown, which resolves request-id-shaped
// tokens through window.api; nothing else here touches it.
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

// What the box holds when it appears: the latest thought (pinned at the top by
// ElevatedThought) plus the steps that flow below it.
const SEED: ActivityItem[] = [
  act({ kind: 'text', text: 'Let me see what the connector generates for this turn.' }),
  act({ kind: 'tool', tool: 'Read', text: 'src/renderer/src/connector-path.ts' }),
  act({ kind: 'result', text: '18 unit steps, drift + wave + one curl' }),
  act({ kind: 'tool', tool: 'Edit', text: 'src/renderer/src/styles.css' }),
];

// The steps that land afterwards, one per window.land() — each one sends a dot
// down the line.
const LANDING: ActivityItem[] = [
  act({ kind: 'tool', tool: 'Bash', text: 'bun run build' }),
  act({ kind: 'tool', tool: 'Bash', text: 'bun run test' }),
  act({ kind: 'result', text: '42 passed (4 files)' }),
];

// Turn ids look like this in the orchestrator (a uuid's first 8 chars), and a
// route is a pure function of one — so these cells are reproducible. These four
// were picked out of a few thousand ids for spread rather than at random: they
// generate the longest sweep, the deepest dip, the most ripples and the calmest
// line, which is the range `?fixture=variety` shows all of.
const TURNS = ['041308f0', 'f6d5c622', '91a3b8a1', '5e05f394'];

function Cell({ turn, landed }: { turn: string; landed: number }): React.ReactElement {
  const items =
    landed > 0 ? [...SEED, ...LANDING.slice(0, landed - 1)].map((it) => ({ ...it, turn })) : [];
  return (
    <div>
      <p className="route-label">turn {turn}</p>
      <div className="detail-body">
        <div className="tl-track">
          {/* a human message above, so the rail runs down into the working node
              the way it does in a real conversation */}
          <div className="msg-card human">
            <div className="msg-card-head">
              <span className="msg-card-who human">You</span>
              <span className="msg-card-kind">requested</span>
              <span className="msg-card-time">Jul 21 09:14</span>
            </div>
            <div className="msg-card-body msg-md">Make the agent activity path more playful.</div>
          </div>
          <div className="msg-card agent live">
            {/* Remounted (not just re-rendered) when the box appears, so the peek
                starts its life already holding SEED — exactly like opening a
                request whose turn is mid-flight, which fires no dots for steps
                that were already there. Only what lands afterwards gets one. */}
            <ActivityPeek
              key={landed > 0 ? 'live' : 'empty'}
              items={items}
              status="Agent is working…"
              spin
              tokens={12300}
              cost={0.08}
              settled
              activityKey="live"
              onOpen={() => {}}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function InContext(): React.ReactElement {
  const [landed, setLanded] = useState(0);
  const w = window as unknown as { begin: () => void; land: () => void };
  w.begin = () => setLanded(1);
  w.land = () => setLanded((n) => Math.min(n + 1, LANDING.length + 1));
  return (
    <div className="harness">
      <h1>Live activity · a generated connector per turn</h1>
      <div className="routes">
        {TURNS.map((turn) => (
          <Cell key={turn} turn={turn} landed={landed} />
        ))}
      </div>
    </div>
  );
}

// One tile of the contact sheet: a generated route over the reference geometry it
// was generated against.
function Tile({ turn }: { turn: string }): React.ReactElement {
  const route = connectorPath(turn);
  const bend = tightestBend(samplePath(route.d));
  return (
    <div className="tile">
      <svg viewBox="0 0 74 66" width="148" height="132">
        <rect
          className="tile-bounds"
          x={BOUNDS.minX}
          y={BOUNDS.minY}
          width={BOUNDS.maxX - BOUNDS.minX}
          height={BOUNDS.maxY - BOUNDS.minY}
        />
        <circle className="tile-node" cx={NODE_CENTRE.x} cy={NODE_CENTRE.y} r={14} />
        <rect className="tile-box" x={PATH_END.x} y={36} width={74 - PATH_END.x} height={30} rx={8} />
        <path className="connector-line" d={route.d} />
      </svg>
      <p className="tile-label">
        {Math.round(route.length)}px · r{bend.toFixed(1)}
      </p>
    </div>
  );
}

function Variety(): React.ReactElement {
  // 30 turn ids in the orchestrator's own shape (8 hex chars).
  const turns = Array.from({ length: 30 }, (_, i) =>
    (0x10000000 + i * 0x9e3779b9).toString(16).slice(-8),
  );
  return (
    <div className="harness">
      <h1>Generated connector routes · 30 turns</h1>
      <div className="tiles">
        {turns.map((turn) => (
          <Tile key={turn} turn={turn} />
        ))}
      </div>
      {/* the numbers are read off TUNING rather than written out, so this can't
          go stale the next time the dials move */}
      <p className="harness-note">
        Each is one turn&rsquo;s line, from the real generator: leaving the node and entering the box
        within {Math.round((TUNING.tangentTol * 180) / Math.PI)}° of perpendicular, no bend tighter
        than {TUNING.minRadius}px of radius (the number beside the length), inside the dashed
        bounds, clear of the node disc and of the peek box&rsquo;s edge, {TUNING.length.min}–
        {TUNING.length.max}px long. The disc, box and dashed rect are reference geometry, not the
        app. The dials behind those numbers are TUNING in connector-path.ts —
        scripts/build-widget-connector.sh builds a slider per field of it.
      </p>
    </div>
  );
}

const variety = new URLSearchParams(location.search).get('fixture') === 'variety';
createRoot(document.getElementById('root')!).render(variety ? <Variety /> : <InContext />);
