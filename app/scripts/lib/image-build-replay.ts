// Replaying the recorded `podman build` (harness-image-build.rec.ts) at a
// harness the way the orchestrator would have streamed it live.
//
// Shared, because two harnesses now watch the same build for different reasons:
// harness-image-build.tsx, where the box printing into the conversation is the
// subject, and harness-request-list.tsx, where the build is only the thing
// scrolling in the background while something else is being captured in front
// of it. Both want the real cadence rather than a made-up one, and neither
// should carry its own copy of the orchestrator's dials.
import { BUILD } from '../harness-image-build.rec';

// The orchestrator's own two dials for this stream (orchestrator.js:
// PROJECT_IMAGE_LOG_LINES, IMAGE_BUILD_EVENT_INTERVAL_MS).
const TAIL_LINES = 400;
const FLUSH_MS = 300;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export type ImageBuildReplay = {
  /** The tail so far, as `taskImageBuildLog` would answer it. */
  log: () => string;
  /** Play the recording at `speed`× the rate it printed (1 = real time). */
  play: (speed?: number) => Promise<void>;
};

/** `onSnapshot` gets the whole tail so far, which is the shape of the
    `task:image_build` payload (appendImageBuildLog sends a snapshot, not a
    delta), ending with the empty one that takes the box off screen. */
export function imageBuildReplay(onSnapshot: (log: string) => void): ImageBuildReplay {
  let tail: string[] = [];
  const log = (): string => tail.join('\n');
  return {
    log,
    play: async (speed = 1) => {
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
          onSnapshot(log());
        }
      }
      onSnapshot(log());
      await sleep(900 / speed);
      tail = [];
      onSnapshot(''); // the build is over: resetImageBuildLog's last word
    },
  };
}
