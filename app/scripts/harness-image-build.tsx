// React entry for the "a request shows the container image it is waiting on"
// harness (harness-image-build.html / screenshot-image-build.sh). Mounts the
// REAL live-activity row from the conversation (ActivityPane.tsx's ActivityPeek)
// driven by the REAL hook that follows a build (useImageBuildLog), so what gets
// captured is production code with only the IPC underneath stubbed — and stubbed
// with a *recording* rather than invented text: see harness-image-build.rec.ts
// for what BUILD is and what it built.
//
// The events replay the way the orchestrator emits them (appendImageBuildLog):
// the whole tail so far, capped at the same 400 lines, coalesced to one snapshot
// per 300ms. Then the handover the build is a prelude to — the box goes with the
// build, the row says "Launching agent…", and the agent's first steps land in the
// peek box — because "the box goes away when the build does" is as much the
// behaviour as the box itself.
//
// Nothing happens on a timer: window.harnessPlay(speed) starts the replay, so a
// capture can anchor its frames on the phases instead of racing them.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ActivityPeek, useImageBuildLog } from '../src/renderer/src/ActivityPane';
import type { ActivityItem } from '../src/renderer/src/env';
import { installStubApi } from './lib/stub-api';
import { BUILD } from './harness-image-build.rec';

const TASK_ID = 'a1b2c3d4';
// The orchestrator's own two dials for this stream (orchestrator.js:
// PROJECT_IMAGE_LOG_LINES, IMAGE_BUILD_EVENT_INTERVAL_MS).
const TAIL_LINES = 400;
const FLUSH_MS = 300;

// The steps that land once the agent is finally engaged, so the capture ends on
// the box the conversation normally shows.
const act = (o: Partial<ActivityItem>): ActivityItem => ({
  kind: 'tool',
  text: '',
  turn: '7f3a91c2',
  ts: Date.parse('2026-08-14T09:15:41Z'),
  ...o,
});
const STEPS: ActivityItem[] = [
  act({ kind: 'text', text: 'Let me find where the image build is narrated to the app.' }),
  act({ kind: 'tool', tool: 'Read', text: 'orchestrator/src/orchestrator.js' }),
  act({ kind: 'tool', tool: 'Grep', text: 'building_image' }),
];

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// The renderer's event bus as the preload hands it over: the harness pushes
// `task:image_build` at whoever is listening.
const listeners = new Set<(evt: { name: string; data: unknown }) => void>();
let tail: string[] = [];

installStubApi({
  onEvent: (cb) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
  // What a window opened mid-build gets: the tail so far, in one answer.
  taskImageBuildLog: async () => ({ log: tail.join('\n') }),
  resolveRequestRefs: async () => ({}),
});

function emit(log: string): void {
  for (const cb of listeners) cb({ name: 'task:image_build', data: { taskId: TASK_ID, log } });
}

// Replay the recording at `speed`× the rate it printed (1 = real time), pushing
// snapshots on the orchestrator's own throttle.
async function play(speed: number, onDone: () => void): Promise<void> {
  let at = 0;
  let lastFlush = -Infinity;
  const now = (): number => at / speed;
  for (const [ms, line] of BUILD) {
    await sleep(Math.max(0, (ms - at) / speed));
    at = ms;
    tail.push(line);
    if (tail.length > TAIL_LINES) tail.splice(0, tail.length - TAIL_LINES);
    if (now() - lastFlush >= FLUSH_MS / speed) {
      lastFlush = now();
      emit(tail.join('\n'));
    }
  }
  emit(tail.join('\n'));
  await sleep(900 / speed);
  tail = [];
  emit(''); // the build is over — resetImageBuildLog's last word
  onDone();
}

function Harness(): React.ReactElement {
  // 'build' → 'launch' → 'work': ensureContainer's phases as the row reports
  // them (agent-status.ts's labels), driven by the replay finishing.
  const [phase, setPhase] = useState<'build' | 'launch' | 'work'>('build');
  const log = useImageBuildLog(TASK_ID, phase === 'build');
  React.useEffect(() => {
    (window as unknown as { harnessPlay: (speed?: number) => Promise<void> }).harnessPlay = (speed = 1) =>
      play(speed, () => {
        setPhase('launch');
        setTimeout(() => setPhase('work'), 1400 / speed);
      });
  }, []);
  const status =
    phase === 'build' ? 'Building podman container…' : phase === 'launch' ? 'Launching agent…' : 'Agent is working…';
  return (
    <div className="harness">
      <div className="detail-body">
        <div className="tl-track">
          {/* a human message above, so the rail runs down into the working node
              the way it does in a real conversation */}
          <div className="msg-card human">
            <div className="msg-card-head">
              <span className="msg-card-who human">You</span>
              <span className="msg-card-kind">requested</span>
              <span className="msg-card-time">Aug 14 09:15</span>
            </div>
            <div className="msg-card-body msg-md">
              Now that we show the image build logs for LSPs I&rsquo;d also like to see it for requests.
            </div>
          </div>
          <div className="msg-card agent live">
            <ActivityPeek
              items={phase === 'work' ? STEPS : []}
              status={status}
              spin
              building={phase === 'build'}
              buildLog={log}
              tokens={phase === 'work' ? 8420 : 0}
              cost={phase === 'work' ? 0.06 : 0}
              activityKey="live"
              onOpen={() => {}}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(<Harness />);
