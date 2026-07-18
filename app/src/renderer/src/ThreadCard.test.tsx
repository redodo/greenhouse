import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThreadCard } from './ReviewView';
import type { Comment, Thread } from './env';

function humanComment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: 'c1',
    author: 'human',
    body: 'please rename this',
    linked_commits: null,
    created_at: 0,
    ...overrides,
  };
}

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: 'th1',
    anchor_commit: 'abc',
    anchor_file: 'src/foo.ts',
    anchor_side: 'RIGHT',
    anchor_line: 10,
    anchor_start_line: null,
    display_line: 10,
    status: 'open',
    agent_action: null,
    submitted: 0,
    comments: [humanComment()],
    ...overrides,
  };
}

function installApi() {
  const api = {
    deleteThread: vi.fn().mockResolvedValue(undefined),
    setThreadStatus: vi.fn().mockResolvedValue(undefined),
    replyToThread: vi.fn().mockResolvedValue(undefined),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

describe('ThreadCard delete', () => {
  beforeEach(() => {
    installApi();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('offers Delete on an unsent pending comment and calls the API when confirmed', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
    const onReload = vi.fn();
    render(
      <ThreadCard thread={makeThread()} taskId="t1" onReload={onReload} readOnly={false} />,
    );
    const btn = screen.getByRole('button', { name: 'Delete' });
    await userEvent.click(btn);
    const api = (window as unknown as { api: { deleteThread: ReturnType<typeof vi.fn> } }).api;
    await waitFor(() => expect(api.deleteThread).toHaveBeenCalledWith('t1', 'th1'));
    expect(onReload).toHaveBeenCalled();
  });

  it('does not delete when the confirm is dismissed', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(false));
    render(
      <ThreadCard thread={makeThread()} taskId="t1" onReload={vi.fn()} readOnly={false} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const api = (window as unknown as { api: { deleteThread: ReturnType<typeof vi.fn> } }).api;
    expect(api.deleteThread).not.toHaveBeenCalled();
  });

  it('hides Delete once the thread has been submitted to the agent', () => {
    render(
      <ThreadCard
        thread={makeThread({ submitted: 1 })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('hides Delete once the agent has participated in the thread', () => {
    render(
      <ThreadCard
        thread={makeThread({
          comments: [humanComment(), humanComment({ id: 'c2', author: 'agent', body: 'done' })],
        })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('hides Delete in read-only mode', () => {
    render(<ThreadCard thread={makeThread()} taskId="t1" onReload={vi.fn()} readOnly={true} />);
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });
});

describe('ThreadCard resolved collapse', () => {
  beforeEach(() => {
    installApi();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('collapses a resolved thread by default, hiding its reply box', () => {
    render(
      <ThreadCard
        thread={makeThread({ status: 'resolved' })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    expect(screen.getByText('Show resolved')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: /Reply…/ })).toBeNull();
  });

  it('does not collapse an open thread', () => {
    render(<ThreadCard thread={makeThread()} taskId="t1" onReload={vi.fn()} readOnly={false} />);
    expect(screen.queryByText('Show resolved')).toBeNull();
    expect(screen.getByText('please rename this')).toBeTruthy();
  });

  it('expands on click, revealing the reply box and a collapse toggle', async () => {
    render(
      <ThreadCard
        thread={makeThread({ status: 'resolved' })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    await userEvent.click(screen.getByText('Show resolved'));
    expect(screen.getByRole('textbox', { name: /Reply…/ })).toBeTruthy();
    expect(screen.getByTitle('Collapse')).toBeTruthy();
  });

  it('re-collapses when the collapse toggle is clicked', async () => {
    render(
      <ThreadCard
        thread={makeThread({ status: 'resolved' })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    await userEvent.click(screen.getByText('Show resolved'));
    await userEvent.click(screen.getByTitle('Collapse'));
    expect(screen.getByText('Show resolved')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: /Reply…/ })).toBeNull();
  });
});
