// The renderer half of "bound the orchestrator → app event stream": the live
// activity feed used to grow in window memory for the life of a task (one item
// per tool call, forever), and the live token counters used to arrive as the
// whole task row — they now arrive as a small 'task:usage' patch, and a
// 'stream:dropped' notice means the orchestrator shed events to stay bounded, so
// the feed re-reads its authoritative source.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MAX_ACTIVITY_ITEMS, useActivity } from './ActivityPane';
import { withUsage } from './task-usage';
import type { ActivityItem, Task, TaskUsage } from './env';

type EventCb = (evt: { name: string; data: any }) => void;

// Stubs the two bits of `window.api` the feed uses, and hands back a `fire` to
// push orchestrator events at it.
function stubApi(items: ActivityItem[] = []) {
  const listeners: EventCb[] = [];
  const getActivity = vi.fn(async () => ({ items }));
  (window as any).api = {
    getActivity,
    onEvent: (cb: EventCb) => {
      listeners.push(cb);
      return () => listeners.splice(listeners.indexOf(cb), 1);
    },
  };
  return {
    getActivity,
    fire: (name: string, data: unknown) => listeners.forEach((cb) => cb({ name, data })),
  };
}

const item = (i: number): ActivityItem =>
  ({ kind: 'tool', tool: 'Bash', text: `step ${i}`, ts: i }) as ActivityItem;

// Only the count matters here, and rendering 4000 rows in jsdom does not.
function Probe({ taskId }: { taskId: string }): React.ReactElement {
  const { items } = useActivity(taskId);
  return (
    <span data-testid="count">
      {items.length}:{items[0] ? items[0].text : '-'}
    </span>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as any).api;
});

describe('activity feed memory bound', () => {
  it('keeps the newest MAX_ACTIVITY_ITEMS as live items arrive', async () => {
    const api = stubApi([item(0)]);
    render(<Probe taskId="t1" />);
    await act(async () => {});
    expect(screen.getByTestId('count').textContent).toBe('1:step 0');

    await act(async () => {
      for (let i = 1; i <= MAX_ACTIVITY_ITEMS + 500; i++) api.fire('agent:activity', { taskId: 't1', item: item(i) });
    });
    // Capped, and it's the oldest end that gave way — the tail is what the pane
    // shows and the backfill is a tail of activity.jsonl anyway.
    const [count, first] = screen.getByTestId('count').textContent!.split(':');
    expect(Number(count)).toBe(MAX_ACTIVITY_ITEMS);
    expect(first).toBe(`step ${501}`);
  });

  it('truncates an over-long backfill too', async () => {
    stubApi(Array.from({ length: MAX_ACTIVITY_ITEMS + 10 }, (_, i) => item(i)));
    render(<Probe taskId="t1" />);
    await act(async () => {});
    expect(screen.getByTestId('count').textContent).toBe(`${MAX_ACTIVITY_ITEMS}:step 10`);
  });

  it('refetches the feed when the orchestrator says it shed events', async () => {
    const api = stubApi([item(0)]);
    render(<Probe taskId="t1" />);
    await act(async () => {});
    expect(api.getActivity).toHaveBeenCalledTimes(1);

    await act(async () => api.fire('stream:dropped', { count: 12 }));
    // Re-read from activity.jsonl, which never lost a line, rather than trust
    // the feed we accumulated (it now has a hole in it).
    expect(api.getActivity).toHaveBeenCalledTimes(2);
  });

  it('ignores activity for another task', async () => {
    const api = stubApi([]);
    render(<Probe taskId="t1" />);
    await act(async () => {});
    await act(async () => api.fire('agent:activity', { taskId: 't2', item: item(9) }));
    expect(screen.getByTestId('count').textContent).toBe('0:-');
  });
});

describe('live token counters (task:usage)', () => {
  const task = {
    id: 't1',
    title: 'A request',
    request_text: '![shot](data:image/png;base64,AAAA)', // the fat field, no longer re-sent
    lifecycle: 'IN_PROGRESS',
    tokens_used: 100,
    cost_usd: 0.01,
    current_turn_tokens_used: 100,
  } as unknown as Task;
  const usage = {
    taskId: 't1',
    tokens_used: 4200,
    cost_usd: 0.42,
    current_turn_tokens_used: 4200,
  } as unknown as TaskUsage;

  it('patches the counters onto the row without dropping the rest of it', () => {
    const next = withUsage(task, usage);
    expect(next.tokens_used).toBe(4200);
    expect(next.cost_usd).toBe(0.42);
    expect(next.current_turn_tokens_used).toBe(4200);
    expect(next.request_text).toBe(task.request_text);
    expect(next.title).toBe('A request');
    expect(next.lifecycle).toBe('IN_PROGRESS');
    expect('taskId' in next).toBe(false); // the event's own key isn't a column
  });
});
