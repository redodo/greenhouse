// The tail of a `podman build` somebody in the app is waiting on, kept per key
// and pushed out as a whole box rather than line by line.
//
// Three features wait on a build in front of a human — a task's container image
// (Orchestrator#appendImageBuildLog → `task:image_build`), a review peek's project
// image (lsp.ts's `_imageLog` → the `image` phase's `log`) and a Live Revision's
// own image (live-revision.ts → `live_revision:status`) — and all three want the
// same three properties, which is why they share this instead of a third copy
// (design/live-revision-spike.md §5.2):
//
//   - **Keyed**, so several builds can narrate at once without interleaving.
//   - **Bounded**, to the tail: the interesting part of a build log is its end,
//     and what shows it is a scrollback box rather than an archive.
//   - **Throttled**, because a build prints far more lines than anyone can read
//     (an `npm install` alone is thousands). The first line goes out at once so
//     the box appears as soon as the build has anything to say; the flood after
//     it is coalesced into one snapshot per `intervalMs`.
//
// What a snapshot *is* stays with the caller: `emit(key, text)` receives the whole
// current tail, and each feature wraps it in its own event.
const DEFAULT_MAX_LINES = 400;
const DEFAULT_INTERVAL_MS = 300;

// One build's tail: the lines kept, how many have arrived, how many the last
// snapshot carried, and the throttle waiting to send the next one.
type Buffer = { lines: string[]; count: number; sent: number; timer: NodeJS.Timeout | null };

export type BuildLogOptions = {
  emit: (key: string, text: string) => void;
  maxLines?: number;
  intervalMs?: number;
};

export class BuildLogFeed {
  declare emit: (key: string, text: string) => void;
  declare maxLines: number;
  declare intervalMs: number;
  declare buffers: Map<string, Buffer>;

  constructor({ emit, maxLines = DEFAULT_MAX_LINES, intervalMs = DEFAULT_INTERVAL_MS }: BuildLogOptions) {
    this.emit = emit;
    this.maxLines = maxLines;
    this.intervalMs = intervalMs;
    // key -> {lines, count, sent, timer}: the tail, how many lines have arrived,
    // how many the last snapshot carried, and the throttle in between. An entry
    // exists only while a build is running (see reset).
    this.buffers = new Map();
  }

  append(key: string, line: unknown) {
    const text = String(line).replace(/\s+$/, '');
    if (!text) return;
    let buf = this.buffers.get(key);
    if (!buf) {
      buf = { lines: [], count: 0, sent: -1, timer: null };
      this.buffers.set(key, buf);
    }
    buf.lines.push(text);
    buf.count++;
    if (buf.lines.length > this.maxLines) buf.lines.splice(0, buf.lines.length - this.maxLines);
    if (buf.timer) return; // the pending flush carries this line
    this._flush(key);
    buf.timer = setTimeout(() => {
      buf.timer = null;
      if (buf.count !== buf.sent) this._flush(key);
    }, this.intervalMs);
    buf.timer.unref?.(); // narrating a build is never a reason to hold the process open
  }

  // The tail of the build under `key` right now, or '' when nothing is building.
  // Read by a caller that has to seed a window opened mid-build, which has missed
  // every snapshot so far.
  text(key: string): string {
    return this.buffers.get(key)?.lines.join('\n') || '';
  }

  // Drop a build's tail once it's over (either way), so the next build starts on
  // an empty box. Saying so — emitting the now-empty tail — is the caller's call:
  // a box that belongs to the build goes away with it, and one that belongs to a
  // phase goes away with the phase.
  reset(key: string) {
    const buf = this.buffers.get(key);
    if (!buf) return;
    if (buf.timer) clearTimeout(buf.timer);
    this.buffers.delete(key);
  }

  _flush(key: string) {
    const buf = this.buffers.get(key);
    if (!buf) return;
    buf.sent = buf.count;
    try {
      this.emit(key, buf.lines.join('\n'));
    } catch { /* narrating a build never breaks it */ }
  }
}
