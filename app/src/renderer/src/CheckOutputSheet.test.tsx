import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import CheckOutputSheet from './CheckOutputSheet';
import type { CheckRun } from './env';

function check(overrides: Partial<CheckRun> = {}): CheckRun {
  return {
    id: 'ck1',
    name: 'test',
    command: 'bun run test',
    status: 'running',
    exitCode: null,
    output: null,
    headCommit: 'abc123',
    startedAt: 1000,
    finishedAt: null,
    ...overrides,
  };
}

// Stubs window.api.onEvent so a test can push events the same way the
// orchestrator broadcasts `checks:output` (see orchestrator.js's
// runTaskChecks). Mirrors the installApi helper in SidebarAnimations.test.tsx.
function installApi() {
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  const api: Record<string, (...a: any[]) => any> = {
    onEvent: vi.fn().mockImplementation((cb: (evt: { name: string; data: any }) => void) => {
      emit = cb;
      return () => {
        emit = null;
      };
    }),
  };
  (window as unknown as { api: typeof api }).api = api;
  return {
    emitEvent: (name: string, data: any) => {
      act(() => emit?.({ name, data }));
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as any).api;
});

describe('CheckOutputSheet', () => {
  it('seeds from the check.output prop before any live event arrives', () => {
    installApi();
    render(<CheckOutputSheet taskId="t1" check={check({ status: 'failed', output: 'boom' })} onClose={() => {}} />);
    expect(screen.getByText('boom')).toBeTruthy();
  });

  it('shows a waiting placeholder for a running check with no output yet', () => {
    installApi();
    render(<CheckOutputSheet taskId="t1" check={check({ status: 'running', output: null })} onClose={() => {}} />);
    expect(screen.getByText('Waiting for output…')).toBeTruthy();
  });

  it('replaces the displayed output wholesale on a matching checks:output snapshot', () => {
    const { emitEvent } = installApi();
    render(<CheckOutputSheet taskId="t1" check={check({ id: 'ck1', status: 'running' })} onClose={() => {}} />);
    emitEvent('checks:output', { taskId: 't1', checkId: 'ck1', output: 'line1\nline2' });
    // Portaled onto document.body (createPortal), not the render container.
    expect(document.querySelector('.check-out-body')?.textContent).toBe('line1\nline2');
  });

  it('ignores checks:output events for a different task or check', () => {
    const { emitEvent } = installApi();
    render(<CheckOutputSheet taskId="t1" check={check({ id: 'ck1', status: 'running' })} onClose={() => {}} />);
    emitEvent('checks:output', { taskId: 't1', checkId: 'other', output: 'nope' });
    emitEvent('checks:output', { taskId: 'other-task', checkId: 'ck1', output: 'nope-either' });
    expect(screen.queryByText('nope')).toBeNull();
    expect(screen.queryByText('nope-either')).toBeNull();
    expect(screen.getByText('Waiting for output…')).toBeTruthy();
  });

  it('calls onClose (after its closing animation) when the close button is clicked', () => {
    installApi();
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(<CheckOutputSheet taskId="t1" check={check()} onClose={onClose} />);
    fireEvent.click(screen.getByTitle('Close (Esc)'));
    act(() => vi.advanceTimersByTime(200));
    expect(onClose).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});
