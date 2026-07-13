import fs from 'node:fs';

// Tails each task's signals.jsonl on the host bind mount. Maintains a byte
// offset per file so only newly-appended lines are processed (the MCP server
// appends across turns). Host-stamps each signal's ts, then hands the parsed
// object to onSignal(taskId, signal).
export class SignalWatcher {
  constructor({ pollMs, onSignal }) {
    this.pollMs = pollMs;
    this.onSignal = onSignal;
    this.files = new Map(); // taskId -> { path, offset }
    this.timer = null;
  }

  // Registering a task's file starts the tail at its CURRENT size, not byte 0:
  // this.files only lives in memory, so an orchestrator restart wipes it, and
  // the file itself (a task's signals.jsonl, appended across turns) survives
  // the restart. Starting at 0 on re-registration would replay every signal
  // from earlier turns that a previous process instance already applied
  // (e.g. re-inserting the same submission message when a later turn — like
  // a review batch — re-triggers ensureContainer/watch on this task).
  watch(taskId, filePath) {
    if (this.files.has(taskId)) return;
    let offset = 0;
    try {
      offset = fs.statSync(filePath).size;
    } catch {
      /* file doesn't exist yet — nothing written, start at 0 */
    }
    this.files.set(taskId, { path: filePath, offset });
  }

  unwatch(taskId) {
    this.files.delete(taskId);
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.pollMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  tick() {
    for (const [taskId, st] of this.files) {
      let size;
      try {
        size = fs.statSync(st.path).size;
      } catch {
        continue; // file not created yet
      }
      if (size <= st.offset) continue;
      const fd = fs.openSync(st.path, 'r');
      try {
        const buf = Buffer.alloc(size - st.offset);
        fs.readSync(fd, buf, 0, buf.length, st.offset);
        st.offset = size;
        for (const line of buf.toString('utf8').split('\n')) {
          const s = line.trim();
          if (!s) continue;
          let sig;
          try {
            sig = JSON.parse(s);
          } catch {
            continue;
          }
          sig.ts = Date.now(); // host stamps time
          this.onSignal(taskId, sig);
        }
      } finally {
        fs.closeSync(fd);
      }
    }
  }
}
