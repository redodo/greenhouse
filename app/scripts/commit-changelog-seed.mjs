// Real data for the commit-changelog harness (harness-commit-changelog.tsx),
// printed as JSON on stdout by screenshot-commit-changelog.sh.
//
// Nothing here is made up: it builds a throwaway git repo where the base branch
// advances while a task branch is being worked on, rebases the task branch onto
// the moved base (the "rebase" review action, which ends in a force-push), and
// then asks the REAL orchestrator/src/git.ts for that push's changelog — both
// the way it scoped the listing before (merge-base of the two tips → new tip,
// which is what dragged base's own commits in) and the way it scopes it now.
//
// Usage: node scripts/commit-changelog-seed.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { commitChangelog, commitList } from '../../orchestrator/src/git.ts';

const git = (dir, args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return (r.stdout || '').trim();
};

let seq = 0;
const commit = (dir, subject) => {
  fs.writeFileSync(path.join(dir, `f${seq++}.txt`), subject);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', subject]);
  return git(dir, ['rev-parse', 'HEAD']);
};

// Subjects from this repo's own history, so the capture reads like the timeline
// the human is looking at rather than "commit 1 / commit 2".
const BASE_COMMITS = [
  'app: raise the ipcRenderer listener ceiling past our own fan-in',
  'app: give the activity connector room, and its widget the dials for it',
  'orchestrator: move the turn prompts into nunjucks templates',
  'app: highlight nunjucks templates in the review',
  'app: stop colouring prose capitals in Markdown as type references',
];
const TASK_COMMITS = [
  'orchestrator: scope a push changelog to the commits above base',
  'app: say a listing never reaches below base',
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changelog-seed-'));
try {
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Jane Doe']);
  git(dir, ['config', 'user.email', 'jane@example.com']);
  commit(dir, 'app: the base tip the task branched from');

  git(dir, ['checkout', '-q', '-b', 'task/x']);
  const firstTip = commit(dir, TASK_COMMITS[0]);

  git(dir, ['checkout', '-q', 'main']);
  let newBase = null;
  for (const s of BASE_COMMITS) newBase = commit(dir, s);

  // the rebase action: the agent rebases onto the moved base and re-submits
  git(dir, ['checkout', '-q', 'task/x']);
  if (spawnSync('git', ['-C', dir, 'rebase', '-q', newBase]).status !== 0) throw new Error('rebase failed');
  const newTip = commit(dir, TASK_COMMITS[1]);

  const after = commitChangelog(dir, newBase, firstTip, newTip);
  const mergeBase = git(dir, ['merge-base', firstTip, newTip]);
  const before = {
    ...after,
    commits: commitList(dir, mergeBase, newTip).map(({ sha, shortSha, subject }) => ({ sha, shortSha, subject })),
  };
  // What the review's Commits tab holds, i.e. which of the listed shas are still
  // on the branch — the rest render struck through.
  const live = commitList(dir, newBase, newTip).map((c) => c.sha);
  process.stdout.write(JSON.stringify({ before, after, live }));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
