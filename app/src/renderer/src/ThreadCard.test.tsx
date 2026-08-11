import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThreadCard } from './ReviewView';
import type { Comment, Thread } from './env';
import { makeThread as threadFixture } from './test-fixtures';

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

// The shared fixture plus this suite's own starting point: a pending thread
// (never sent to the agent) that already carries the human's comment. Built on
// makeThread rather than a second literal so a new thread column fails in
// test-fixtures.ts once instead of drifting across suites.
function makeThread(overrides: Partial<Thread> = {}): Thread {
  return threadFixture({
    anchor_commit: 'abc',
    anchor_line: 10,
    display_line: 10,
    submitted: 0,
    comments: [humanComment()],
    ...overrides,
  });
}

function installApi() {
  const api = {
    deleteThread: vi.fn().mockResolvedValue(undefined),
    setThreadStatus: vi.fn().mockResolvedValue(undefined),
    replyToThread: vi.fn().mockResolvedValue(undefined),
    createTaskFromSuggestion: vi.fn().mockResolvedValue('new-task-id'),
    setTaskSuggestionDismissed: vi.fn().mockResolvedValue(undefined),
    openTaskWindow: vi.fn(),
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
    const onReload = vi.fn();
    render(
      <ThreadCard thread={makeThread()} taskId="t1" onReload={onReload} readOnly={false} />,
    );
    const btn = screen.getByRole('button', { name: 'Delete' });
    await userEvent.click(btn);
    const api = (window as unknown as { api: { deleteThread: ReturnType<typeof vi.fn> } }).api;
    // The Delete button only asks; the dialog's own button is what deletes.
    expect(api.deleteThread).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Delete comment' }));
    await waitFor(() => expect(api.deleteThread).toHaveBeenCalledWith('t1', 'th1'));
    expect(onReload).toHaveBeenCalled();
  });

  // The confirmation is the app's own dialog, not `window.confirm`: a native
  // modal is one of the documented ways this window's fields stop taking
  // characters (app/README.md, "When typing stops working"), and this one is
  // asked in the middle of writing review comments.
  it('asks in the app, never through a native modal', async () => {
    const nativeConfirm = vi.fn().mockReturnValue(true);
    vi.stubGlobal('confirm', nativeConfirm);
    const { container } = render(
      <ThreadCard thread={makeThread()} taskId="t1" onReload={vi.fn()} readOnly={false} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(nativeConfirm).not.toHaveBeenCalled();
    expect(container.ownerDocument.querySelector('.confirm-backdrop')).toBeTruthy();
  });

  it('does not delete when the confirm is dismissed', async () => {
    render(
      <ThreadCard thread={makeThread()} taskId="t1" onReload={vi.fn()} readOnly={false} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const api = (window as unknown as { api: { deleteThread: ReturnType<typeof vi.fn> } }).api;
    expect(api.deleteThread).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Delete comment' })).toBeNull();
  });

  it('closes on Escape, leaving the comment alone', async () => {
    render(
      <ThreadCard thread={makeThread()} taskId="t1" onReload={vi.fn()} readOnly={false} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await userEvent.keyboard('{Escape}');
    const api = (window as unknown as { api: { deleteThread: ReturnType<typeof vi.fn> } }).api;
    expect(api.deleteThread).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Delete comment' })).toBeNull();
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
    expect(screen.queryByRole('button', { name: 'Reply…' })).toBeNull();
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
    expect(screen.getByRole('button', { name: 'Reply…' })).toBeTruthy();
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
    expect(screen.queryByRole('button', { name: 'Reply…' })).toBeNull();
  });
});

describe('ThreadCard reply skeleton', () => {
  beforeEach(() => {
    installApi();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows only the folded reply field, not the editor, until it is clicked', async () => {
    render(<ThreadCard thread={makeThread()} taskId="t1" onReload={vi.fn()} readOnly={false} />);
    expect(screen.getByRole('button', { name: 'Reply…' })).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Preview' })).toBeNull();
    // The thread's own actions stay reachable while it's folded.
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Reply…' }));
    expect(screen.getByRole('textbox', { name: /Reply…/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Preview' })).toBeTruthy();
  });

  it('throws the draft away on Cancel, folding back to an empty field', async () => {
    render(<ThreadCard thread={makeThread()} taskId="t1" onReload={vi.fn()} readOnly={false} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reply…' }));
    await userEvent.click(screen.getByRole('textbox', { name: /Reply…/ }));
    await userEvent.keyboard('half a thought');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText('half a thought')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Reply…' }));
    expect(screen.getByRole('textbox', { name: /Reply…/ }).textContent).toBe('');
  });

  it('folds back after a reply is sent', async () => {
    const api = installApi();
    render(<ThreadCard thread={makeThread()} taskId="t1" onReload={vi.fn()} readOnly={false} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reply…' }));
    await userEvent.click(screen.getByRole('textbox', { name: /Reply…/ }));
    await userEvent.keyboard('done, thanks');
    await userEvent.click(screen.getByRole('button', { name: 'Reply' }));

    await waitFor(() => expect(api.replyToThread).toHaveBeenCalledWith('t1', 'th1', 'done, thanks'));
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(screen.getByRole('button', { name: 'Reply…' })).toBeTruthy();
  });
});

describe('ThreadCard status tag', () => {
  beforeEach(() => {
    installApi();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('names no status on an open thread — the Resolve button is the status', () => {
    const { container } = render(
      <ThreadCard thread={makeThread({ submitted: 1 })} taskId="t1" onReload={vi.fn()} readOnly={false} />,
    );
    expect(container.querySelector('.tag')).toBeNull();
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeTruthy();
  });

  it('names no status on an expanded resolved thread either', async () => {
    const { container } = render(
      <ThreadCard
        thread={makeThread({ submitted: 1, status: 'resolved' })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    await userEvent.click(screen.getByText('Show resolved'));
    expect(container.querySelector('.tag')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeTruthy();
  });

  it('keeps the outdated tag — no button says that one', () => {
    render(
      <ThreadCard
        thread={makeThread({ submitted: 1, status: 'outdated' })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    expect(screen.getByText('outdated')).toBeTruthy();
  });

  it('keeps the tags that are not the status', () => {
    render(
      <ThreadCard
        thread={makeThread({ anchor_start_line: 8, agent_action: 'dispute' })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    expect(screen.getByText('lines 8–10')).toBeTruthy();
    expect(screen.getByText('pending')).toBeTruthy();
    expect(screen.getByText('agent: dispute')).toBeTruthy();
  });
});

function makeSuggestion(overrides: Partial<import('./env').TaskSuggestion> = {}): import('./env').TaskSuggestion {
  return {
    id: 's1',
    task_id: 't1',
    turn_id: 'turn1',
    comment_id: 'th1',
    title: 'Split this into its own request',
    request_text: 'This is too big to fold in here.',
    base_branch: 'main',
    created_task_id: null,
    dismissed: 0,
    created_at: 0,
    ...overrides,
  };
}

describe('ThreadCard suggested follow-up', () => {
  beforeEach(() => {
    installApi();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders nothing extra when the thread has no suggestion', () => {
    render(<ThreadCard thread={makeThread()} taskId="t1" onReload={vi.fn()} readOnly={false} />);
    expect(screen.queryByText('Suggested follow-up')).toBeNull();
  });

  it('shows a Create request button for an unfiled suggestion', () => {
    render(
      <ThreadCard
        thread={makeThread({ agent_action: 'dispute', suggestions: [makeSuggestion()] })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    expect(screen.getByText('Split this into its own request')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create request' })).toBeTruthy();
  });

  it('shows a link instead once the suggestion has a created_task_id', () => {
    render(
      <ThreadCard
        thread={makeThread({
          agent_action: 'dispute',
          suggestions: [makeSuggestion({ created_task_id: 'filed-id' })],
        })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Create request' })).toBeNull();
    expect(screen.getByRole('button', { name: /Split this into its own request/ })).toBeTruthy();
  });

  it('shows every suggestion anchored to the thread, not just the first', () => {
    render(
      <ThreadCard
        thread={makeThread({
          agent_action: 'dispute',
          suggestions: [
            makeSuggestion({ id: 's1', title: 'First suggested follow-up' }),
            makeSuggestion({ id: 's2', title: 'Second suggested follow-up' }),
          ],
        })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    expect(screen.getByText('First suggested follow-up')).toBeTruthy();
    expect(screen.getByText('Second suggested follow-up')).toBeTruthy();
  });

  it('keeps a suggestion visible when the thread is resolved and collapsed', () => {
    render(
      <ThreadCard
        thread={makeThread({
          status: 'resolved',
          agent_action: 'dispute',
          suggestions: [makeSuggestion()],
        })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    expect(screen.getByText('Show resolved')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create request' })).toBeTruthy();
  });

  it('disables Delete on an unsent thread once a suggestion is attached', () => {
    render(
      <ThreadCard
        thread={makeThread({ suggestions: [makeSuggestion()] })}
        taskId="t1"
        onReload={vi.fn()}
        readOnly={false}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });
});
