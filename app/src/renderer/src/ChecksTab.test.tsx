import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ChecksTab from './ChecksTab';
import type { CheckRun, Review } from './env';

function makeReview(overrides: Partial<Review> = {}): Review {
  return {
    task: { lifecycle: 'AWAITING_REVIEW', run_state: 'idle', paused: 0 },
    diff: { files: [] },
    diffError: null,
    threads: [],
    commits: [],
    mergeability: 'CLEAN',
    headCommit: 'abc123',
    adopted: false,
    adoptedBranch: null,
    viewedFiles: {},
    checks: [],
    checksConfigured: false,
    baseRemote: null,
    ...overrides,
  } as unknown as Review;
}

function check(overrides: Partial<CheckRun> = {}): CheckRun {
  return {
    id: 'ck1',
    name: 'build',
    command: 'bun run build',
    status: 'passed',
    exitCode: 0,
    output: null,
    headCommit: 'abc123',
    startedAt: 1000,
    finishedAt: 4200,
    ...overrides,
  };
}

const noop = () => {};

afterEach(() => vi.restoreAllMocks());

describe('ChecksTab CI checks', () => {
  it('always shows the built-in Mergeability + Agent checks', () => {
    render(
      <ChecksTab
        review={makeReview()}
        base="main"
        working={false}
        readOnly={false}
        busy=""
        onRefresh={noop}
        onRebase={noop}
        onRunChecks={noop}
        onGenerateChecks={noop}
        onOpenCheck={noop}
      />,
    );
    expect(screen.getByText('Mergeability')).toBeTruthy();
    expect(screen.getByText('Agent')).toBeTruthy();
    expect(screen.getByText('merges cleanly into main')).toBeTruthy();
  });

  it('drops the fetch from the Refresh tooltip when the base is a local branch', () => {
    render(
      <ChecksTab
        review={makeReview({ baseRemote: null })}
        base="main"
        working={false}
        readOnly={false}
        busy=""
        onRefresh={noop}
        onRebase={noop}
        onRunChecks={noop}
        onGenerateChecks={noop}
        onOpenCheck={noop}
      />,
    );
    expect(screen.getByRole('button', { name: 'Refresh' }).title).toBe('recheck against main');
  });

  it('names the base branch’s own remote when it has one', () => {
    render(
      <ChecksTab
        review={makeReview({ baseRemote: 'upstream' })}
        base="upstream/main"
        working={false}
        readOnly={false}
        busy=""
        onRefresh={noop}
        onRebase={noop}
        onRunChecks={noop}
        onGenerateChecks={noop}
        onOpenCheck={noop}
      />,
    );
    expect(screen.getByRole('button', { name: 'Refresh' }).title).toBe(
      'git fetch upstream + recheck against upstream/main',
    );
  });

  it('prompts to add a manifest when no checks are configured', () => {
    render(
      <ChecksTab
        review={makeReview({ checksConfigured: false })}
        base="main"
        working={false}
        readOnly={false}
        busy=""
        onRefresh={noop}
        onRebase={noop}
        onRunChecks={noop}
        onGenerateChecks={noop}
        onOpenCheck={noop}
      />,
    );
    expect(screen.getByText('No checks configured')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /run checks/i })).toBeNull();
  });

  it('offers to generate checks from cloudbuild.yaml when none are configured', async () => {
    const onGenerateChecks = vi.fn();
    render(
      <ChecksTab
        review={makeReview({ checksConfigured: false })}
        base="main"
        working={false}
        readOnly={false}
        busy=""
        onRefresh={noop}
        onRebase={noop}
        onRunChecks={noop}
        onGenerateChecks={onGenerateChecks}
        onOpenCheck={noop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /generate from cloudbuild\.yaml/i }));
    expect(onGenerateChecks).toHaveBeenCalledOnce();
  });

  it('hides the generate button on an adopted (read-only) review', () => {
    render(
      <ChecksTab
        review={makeReview({ checksConfigured: false, adopted: true })}
        base="main"
        working={false}
        readOnly={true}
        busy=""
        onRefresh={noop}
        onRebase={noop}
        onRunChecks={noop}
        onGenerateChecks={noop}
        onOpenCheck={noop}
      />,
    );
    expect(screen.queryByRole('button', { name: /generate from cloudbuild/i })).toBeNull();
  });

  it('renders each check with status + a duration, and opens its output sheet on click', async () => {
    const onOpenCheck = vi.fn();
    const buildCheck = check({ id: 'a', name: 'build', status: 'passed', startedAt: 1000, finishedAt: 4200 });
    const testCheck = check({
      id: 'b',
      name: 'test',
      command: 'bun run test',
      status: 'failed',
      exitCode: 1,
      output: '2 tests failed',
      startedAt: 1000,
      finishedAt: 2500,
    });
    render(
      <ChecksTab
        review={makeReview({ checksConfigured: true, checks: [buildCheck, testCheck] })}
        base="main"
        working={false}
        readOnly={false}
        busy=""
        onRefresh={noop}
        onRebase={noop}
        onRunChecks={noop}
        onGenerateChecks={noop}
        onOpenCheck={onOpenCheck}
      />,
    );
    expect(screen.getByText('build')).toBeTruthy();
    expect(screen.getByText('test')).toBeTruthy();
    expect(screen.getByText('passed · 3.2s')).toBeTruthy();
    expect(screen.getByText('failed · exit 1 · 1.5s')).toBeTruthy();
    // clicking a check row opens its live-output side sheet
    await userEvent.click(screen.getByText('test'));
    expect(onOpenCheck).toHaveBeenCalledWith(testCheck);
  });

  it('offers Re-run and calls onRunChecks', async () => {
    const onRunChecks = vi.fn();
    render(
      <ChecksTab
        review={makeReview({ checksConfigured: true, checks: [check()] })}
        base="main"
        working={false}
        readOnly={false}
        busy=""
        onRefresh={noop}
        onRebase={noop}
        onRunChecks={onRunChecks}
        onGenerateChecks={noop}
        onOpenCheck={noop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Re-run' }));
    expect(onRunChecks).toHaveBeenCalledOnce();
  });

  it('disables the run button while a check is running', () => {
    render(
      <ChecksTab
        review={makeReview({ checksConfigured: true, checks: [check({ status: 'running' })] })}
        base="main"
        working={false}
        readOnly={false}
        busy=""
        onRefresh={noop}
        onRebase={noop}
        onRunChecks={noop}
        onGenerateChecks={noop}
        onOpenCheck={noop}
      />,
    );
    const btn = screen.getByRole('button', { name: 'Running…' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });
});
