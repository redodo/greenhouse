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

  // Registering a task's file resumes the tail right AFTER the signals already
  // applied — not at byte 0, and not at EOF. this.files only lives in memory,
  // so an orchestrator restart wipes it while the file itself (a task's
  // signals.jsonl, appended across turns) survives. Starting at 0 would replay
  // every already-applied signal (e.g. re-inserting a submission message when a
  // later turn re-triggers ensureContainer/watch); but starting at EOF — what
  // this used to do — silently *drops* any signal a prior process appended but
  // hadn't ingested yet when it went down. That loses terminal signals: an
  // agent that called submit_for_review just as the orchestrator was killed/
  // restarted has its work stranded, the turn is misclassified "no terminal
  // signal", and the task dies in FAILED holding a real, reviewable commit.
  // `applied` (the count of this task's signals already persisted to the DB —
  // one row per line, in append order) tells us exactly how many leading lines
  // to skip, so we replay nothing yet still pick up the un-ingested tail.
  watch(taskId, filePath, applied = 0) {
    if (this.files.has(taskId)) return;
    let offset = 0;
    try {
      if (applied > 0) {
        // Skip exactly `applied` newline-terminated lines, then start there.
        const buf = fs.readFileSync(filePath);
        let seen = 0;
        let i = 0;
        for (; i < buf.length && seen < applied; i++) {
          if (buf[i] === 0x0a) seen++;
        }
        offset = i; // byte just past the applied-th '\n' (EOF if fewer exist)
      }
    } catch {
      /* file doesn't exist yet — nothing written, start at 0 */
      offset = 0;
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
