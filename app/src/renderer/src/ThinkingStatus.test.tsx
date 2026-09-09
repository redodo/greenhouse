import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ActivityPeek, ThinkingRow, useThinking } from './ActivityPane';
import { connectorPath } from './connector-path';
import type { ActivityItem } from './env';

// The reasoning phase under the live row: the orchestrator reports it as
// 'agent:thinking' events while the model thinks before its next step, and
// nothing persists it. The hook is what turns that stream into the one value
// the feeds read, so what matters is when it holds a value and when it lets
// go of it: an estimate sets it, the step the thought produces clears it, and
// the turn ending clears it (a process that died mid-thought reports no step).
// The row itself is the box's tail, so the box is up as soon as the model
// thinks, before any step, and the status above it says "working" throughout.

function installApi() {
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  const api = {
    onEvent: vi.fn().mockImplementation((cb: (evt: { name: string; data: any }) => void) => {
      emit = cb;
      return () => {
        emit = null;
      };
    }),
    resolveRequestRefs: vi.fn().mockResolvedValue({}),
  };
  (window as unknown as { api: typeof api }).api = api;
  return {
    emitEvent: (name: string, data: any) => act(() => emit?.({ name, data })),
    subscribed: () => emit !== null,
  };
}

// The hook on its own, rendered by a probe that prints whatever it answers.
function Probe({ taskId, running }: { taskId: string; running: boolean }): React.ReactElement {
  const thinking = useThinking(taskId, running);
  return <pre data-testid="thinking">{thinking === null ? 'none' : `${thinking.turn}:${thinking.tokens}`}</pre>;
}

const answer = (): string => screen.getByTestId('thinking').textContent ?? '';

describe('useThinking', () => {
  it('follows the running estimate', () => {
    const api = installApi();
    render(<Probe taskId="t1" running />);
    expect(answer()).toBe('none');
    api.emitEvent('agent:thinking', { taskId: 't1', turn: 'live', tokens: 50 });
    expect(answer()).toBe('live:50');
    api.emitEvent('agent:thinking', { taskId: 't1', turn: 'live', tokens: 1250 });
    expect(answer()).toBe('live:1250');
  });

  it('keeps a phase whose size the CLI does not report', () => {
    const api = installApi();
    render(<Probe taskId="t1" running />);
    api.emitEvent('agent:thinking', { taskId: 't1', turn: 'live', tokens: null });
    expect(answer()).toBe('live:null');
  });

  it("ignores another request's thoughts", () => {
    const api = installApi();
    render(<Probe taskId="t1" running />);
    api.emitEvent('agent:thinking', { taskId: 't2', turn: 'other', tokens: 900 });
    expect(answer()).toBe('none');
    api.emitEvent('agent:thinking', { taskId: 't1', turn: 'live', tokens: 50 });
    api.emitEvent('agent:activity', { taskId: 't2', item: { kind: 'tool', tool: 'Read', text: 'b.ts' } });
    expect(answer()).toBe('live:50');
  });

  it('treats the step landing as the end of the thought', () => {
    const api = installApi();
    render(<Probe taskId="t1" running />);
    api.emitEvent('agent:thinking', { taskId: 't1', turn: 'live', tokens: 700 });
    api.emitEvent('agent:activity', { taskId: 't1', item: { kind: 'tool', tool: 'Read', text: 'a.ts' } });
    expect(answer()).toBe('none');
  });

  it('forgets the thought when the turn ends, and listens to nothing while none runs', () => {
    const api = installApi();
    const { rerender } = render(<Probe taskId="t1" running />);
    api.emitEvent('agent:thinking', { taskId: 't1', turn: 'live', tokens: 700 });
    expect(answer()).toBe('live:700');
    rerender(<Probe taskId="t1" running={false} />);
    expect(answer()).toBe('none');
    expect(api.subscribed()).toBe(false);
    // The next turn starts clean: nothing from the last one shows before its
    // own first estimate.
    rerender(<Probe taskId="t1" running />);
    expect(answer()).toBe('none');
    expect(api.subscribed()).toBe(true);
  });
});

const step = (o: Partial<ActivityItem>): ActivityItem => ({ kind: 'tool', text: '', ts: 1, turn: 'live', ...o });
const thought = (tokens: number | null) => ({ turn: 'live', tokens });
const lineOf = (): string | null => document.querySelector('.connector-line')?.getAttribute('d') ?? null;

describe('the peek box while the agent thinks', () => {
  it('is up before any step, holding the pending row alone, under an unchanged status', () => {
    installApi();
    render(<ActivityPeek items={[]} status="Agent is working…" spin thinking={thought(1250)} onOpen={() => {}} />);
    expect(document.querySelector('.activity-action-label')?.textContent).toBe('Agent is working…');
    const box = document.querySelector('.activity-peek-box')!;
    expect(box).not.toBeNull();
    const rows = box.querySelectorAll('.act');
    expect(rows).toHaveLength(1);
    expect(rows[0].classList.contains('thinking')).toBe(true);
    expect(rows[0].querySelector('.act-text')?.textContent).toBe('Thinking…');
    expect(rows[0].querySelector('.act-thinking-count')?.textContent).toBe('1,250 tokens');
  });

  it('puts the pending row after the steps there are', () => {
    installApi();
    const items = [step({ tool: 'Read', text: 'a.ts' }), step({ kind: 'result', text: '12 lines' })];
    render(<ActivityPeek items={items} status="Agent is working…" spin thinking={thought(300)} onOpen={() => {}} />);
    const rows = [...document.querySelectorAll('.activity-peek-box .act')];
    expect(rows.map((r) => r.classList.contains('thinking'))).toEqual([false, false, true]);
  });

  it('shows no box and no row once the thought is over', () => {
    installApi();
    render(<ActivityPeek items={[]} status="Agent is working…" spin thinking={null} onOpen={() => {}} />);
    expect(document.querySelector('.activity-peek-box')).toBeNull();
  });

  it('draws the turn\'s own connector for the pending row, so the first step lands on it', () => {
    installApi();
    const { rerender } = render(
      <ActivityPeek items={[]} status="Agent is working…" spin thinking={thought(50)} onOpen={() => {}} />,
    );
    const line = lineOf();
    expect(line).toBe(connectorPath('live').d);
    expect(line).not.toBe(connectorPath().d);
    // The step the thought produced: same turn, so the same line, which is what
    // keeps the connector from remounting and drawing itself on again.
    rerender(
      <ActivityPeek items={[step({ tool: 'Read', text: 'a.ts' })]} status="Agent is working…" spin thinking={null} onOpen={() => {}} />,
    );
    expect(lineOf()).toBe(line);
  });

  it('omits the count for a phase without a size', () => {
    render(<ThinkingRow thinking={thought(null)} />);
    expect(document.querySelector('.act.thinking .act-text')?.textContent).toBe('Thinking…');
    expect(document.querySelector('.act-thinking-count')).toBeNull();
  });
});
