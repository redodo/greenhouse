import { describe, expect, it } from 'vitest';
import { agentStatus } from './agent-status';
import { makeTask } from './test-fixtures';

// The activity box's title. It's a pure function of the row, so the interesting
// part is the *precedence*: several of these fields are true at once on a real
// task (a paused task is still WORKING; one waiting for your answer is still
// WORKING; a resubmitted one waits on you while AWAITING_REVIEW), and only the
// order decides which one the human is told about.

describe('agentStatus', () => {
  it('lets an explicit pause outrank a run_state left at running', () => {
    expect(agentStatus(makeTask({ paused: 1, run_state: 'running', lifecycle: 'WORKING' }))).toEqual(
      { label: 'Agent is paused', spin: false },
    );
  });

  it('lets a live turn outrank the lifecycle it is running under', () => {
    expect(agentStatus(makeTask({ run_state: 'running', lifecycle: 'AWAITING_REVIEW' }))).toEqual({
      label: 'Agent is working…',
      spin: true,
    });
  });

  it('narrates the pre-agent phases of a running turn', () => {
    expect(agentStatus(makeTask({ run_state: 'running', phase: 'building_image' })).label).toBe(
      'Building podman container…',
    );
    expect(agentStatus(makeTask({ run_state: 'running', phase: 'launching' })).label).toBe(
      'Launching agent…',
    );
    // phase=null (or anything unrecognised) means the agent itself is engaged
    expect(agentStatus(makeTask({ run_state: 'running', phase: null })).label).toBe(
      'Agent is working…',
    );
  });

  it('spins only while a turn is actually running', () => {
    expect(agentStatus(makeTask({ run_state: 'running' })).spin).toBe(true);
    for (const task of [
      makeTask({ paused: 1 }),
      makeTask({ run_state: 'blocked' }),
      makeTask({ is_waiting_on_user: 1 }),
      makeTask({ lifecycle: 'AWAITING_REVIEW' }),
    ])
      expect(agentStatus(task).spin).toBe(false);
  });

  it('lets being rate-limited outrank the lifecycle', () => {
    expect(agentStatus(makeTask({ run_state: 'blocked', lifecycle: 'WORKING' }))).toEqual({
      label: 'Rate-limited — waiting',
      spin: false,
    });
  });

  it('lets waiting on you outrank AWAITING_REVIEW', () => {
    expect(
      agentStatus(makeTask({ is_waiting_on_user: 1, lifecycle: 'AWAITING_REVIEW' })).label,
    ).toBe('Waiting for your answer');
  });

  it('names the resting lifecycles', () => {
    const label = (lifecycle: string): string =>
      agentStatus(makeTask({ lifecycle, is_waiting_on_user: 0 })).label;
    expect(label('AWAITING_REVIEW')).toBe('Awaiting review');
    expect(label('ADOPTED')).toBe('Adopted');
    expect(label('MERGED')).toBe('Merged');
    expect(label('FAILED')).toBe('Failed');
  });

  it('falls back to Idle for a lifecycle with nothing of its own to say', () => {
    for (const lifecycle of ['DRAFT', 'QUEUED', 'CLARIFYING', 'WORKING', 'REBASING', 'ABANDONED'])
      expect(agentStatus(makeTask({ lifecycle })).label).toBe('Idle');
  });
});
