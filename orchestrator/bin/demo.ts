#!/usr/bin/env node
// Drives one task through the orchestrator end-to-end against the REAL image:
//   create task -> WORKING (container turn) -> agent commits + submit_for_review
//   -> AWAITING_REVIEW. Prints every state transition, then shows the branch
//   diff read from the HOST bind mount and the persisted signal audit.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/index.ts';
import type { SignalRow } from '../src/rows.ts';
import type { ClarifyQuestion } from '../src/signals.ts';
import type { CommitSummary } from '../src/git.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-demo-'));
const hostRepo = path.join(root, 'hostrepo');
const git = (args: string) => execSync(`git ${args}`, { cwd: hostRepo, stdio: 'pipe' }).toString();

function makeHostRepo() {
  fs.mkdirSync(hostRepo, { recursive: true });
  execSync('git init -q -b main', { cwd: hostRepo });
  execSync('git config user.email jane@acme.localhost && git config user.name Jane', { cwd: hostRepo });
  fs.writeFileSync(path.join(hostRepo, 'README.md'), '# demo project\n');
  execSync('git add -A && git commit -q -m "initial"', { cwd: hostRepo });
}

async function main() {
  makeHostRepo();
  console.log(`host repo: ${hostRepo} @ ${git('rev-parse --short HEAD').trim()}`);

  const orch = new Orchestrator({
    dbPath: path.join(root, 'orchestrator.db'),
    tasksRoot: path.join(root, 'tasks'),
    maxConcurrent: 2,
  });
  orch.start();

  orch.on('task:updated', (t) => {
    const bits = [t.lifecycle, `run=${t.run_state}`];
    if (t.waiting_for) bits.push(`waiting=${t.waiting_for}`);
    if (t.progress) bits.push(`progress="${t.progress}"`);
    if (t.mergeability !== 'UNKNOWN') bits.push(`merge=${t.mergeability}`);
    if (t.error) bits.push(`error="${t.error}"`);
    console.log(`  [${t.id}] ${bits.join('  ')}`);
  });
  orch.on('task:needs_clarification', ({ taskId, questions }) =>
    console.log(`  [${taskId}] ASK_HUMAN: ${questions.map((q: ClarifyQuestion) => q.text).join(' | ')}`),
  );
  orch.on('task:ready_for_review', ({ taskId, commits }: { taskId: string; commits: CommitSummary[] }) =>
    console.log(`  [${taskId}] READY_FOR_REVIEW: ${commits.map((c) => c.subject).join(', ')}`),
  );

  const done = new Promise<any>((resolve, reject) => {
    orch.on('task:ready_for_review', ({ taskId }: { taskId: string }) => resolve(taskId));
    orch.on('task:updated', (t) => {
      if (t.lifecycle === 'FAILED') reject(new Error(`task ${t.id} FAILED: ${t.error}`));
    });
  });
  const timeout = new Promise<any>((_, rej) =>
    setTimeout(() => rej(new Error('timed out after 240s')), 240_000),
  );

  console.log('\n== create project ==');
  const project = orch.createProject({ name: 'demo', hostGitDir: path.join(hostRepo, '.git') });
  console.log(`created project ${project.id} (${project.name})`);

  console.log('\n== create task ==');
  const taskId = orch.createTask({
    title: 'Add a greeting file',
    requestText:
      'Add a new file GREETING.txt at the repo root containing exactly the line: ' +
      'hello from the greenhouse agent',
    baseBranch: 'main',
    projectId: project.id,
  });
  console.log(`created task ${taskId}\n== transitions ==`);

  try {
    await Promise.race([done, timeout]);

    const task = orch.requireTask(taskId);
    console.log('\n== result (read from host bind mount) ==');
    const repo = path.join(task.workspace_dir, 'repo');
    const g = (a: string) => execSync(`git ${a}`, { cwd: repo, stdio: 'pipe' }).toString().trim();
    console.log('branch     :', g('symbolic-ref --short HEAD'));
    console.log('commits    :', g('log --oneline main..HEAD') || '(none)');
    console.log('GREETING   :', fs.existsSync(path.join(repo, 'GREETING.txt'))
      ? JSON.stringify(fs.readFileSync(path.join(repo, 'GREETING.txt'), 'utf8'))
      : '(missing)');
    // commits-as-user (github-integration-spike.md §1): the agent should author
    // AND commit under the host repo's own git user (set to ada@example.com in
    // makeHostRepo), not the bot identity — so nothing needs re-authoring on the
    // way back into the host repo.
    const authorEmail = g("log -1 --format=%ae");
    const committerEmail = g("log -1 --format=%ce");
    console.log('author     :', authorEmail, '/ committer:', committerEmail);
    if (authorEmail !== 'ada@example.com' || committerEmail !== 'ada@example.com') {
      throw new Error(
        `expected the agent to commit as the host user (ada@example.com), got ` +
        `author=${authorEmail} committer=${committerEmail}`,
      );
    }

    const sigs = orch.db
      .prepare<Pick<SignalRow, 'type'>>(`SELECT type FROM signal WHERE task_id=? ORDER BY id`)
      .all(taskId)
      .map((r) => r.type);
    console.log('signals    :', sigs.join(' -> '));

    console.log('\nOK: task reached AWAITING_REVIEW.');
  } finally {
    await orch.destroyTask(taskId).catch(() => {}); // always reap the container
    await orch.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch(async (e) => {
  console.error('\nDEMO FAILED:', e.message);
  process.exitCode = 1;
});
