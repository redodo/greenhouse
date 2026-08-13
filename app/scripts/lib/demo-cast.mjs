// Records the fixture terminal recording both cast harnesses use — the seeded
// conversation in scripts/screenshot-cast.sh and the widget in
// scripts/build-cast-widget.sh — so the two show the same session and neither
// carries a hand-written asciicast.
//
// It is a real session, recorded with the same `asciinema rec` the sandbox image
// installs for agents (mcp-contract.md §7 "Terminal recordings"): this repo's own
// git log, then the test suite for the player itself.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const REPO = path.resolve(import.meta.dirname, '..', '..', '..');
// A shell that shows what it is about to run, then runs it. `TERM=xterm-256color`
// and a pty (asciinema's own) are what make the tools print in color, which is
// half of what a replay has to get right — and the same pty is why `git` needs
// `--no-pager` here: given a terminal it pipes into `less`, which then waits for
// a keypress nobody is there to make. The `sleep`s are the session's pacing;
// asciinema records real time, so they are what there is to scrub through.
const PROMPT = '\\033[38;5;114m~/greenhouse\\033[0m $ ';
const SESSION = `
set -e
export FORCE_COLOR=1
cd ${REPO}
printf '${PROMPT}\\033[1mgit log --oneline --graph -4\\033[0m\\n'
sleep 0.5
git -c color.ui=always --no-pager log --oneline --graph -4
sleep 1.2
printf '\\n${PROMPT}\\033[1mcd app && bun run test -- CastPlayer\\033[0m\\n'
sleep 0.5
cd app && bun run test -- CastPlayer 2>&1 | tail -n 8
sleep 0.4
printf '\\n${PROMPT}'
sleep 1
`;

// `CAST_FILE=/path/to/x.cast` shoots an existing recording instead of making one,
// which is how a recording of something else (a Claude Code session, a build that
// takes minutes, anything awkward to reproduce inside a capture) gets rendered by
// the same harnesses.
export function recordDemoCast(dest, { size = '92x18' } = {}) {
  if (process.env.CAST_FILE) {
    fs.copyFileSync(process.env.CAST_FILE, dest);
    return dest;
  }
  const script = path.join(os.tmpdir(), `greenhouse-cast-session-${process.pid}.sh`);
  fs.writeFileSync(script, SESSION);
  try {
    execFileSync(
      'asciinema',
      ['rec', dest, '--overwrite', '--quiet', '--window-size', size, '-c', `bash ${script}`],
      { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, TERM: 'xterm-256color' } },
    );
  } finally {
    fs.rmSync(script, { force: true });
  }
  return dest;
}
