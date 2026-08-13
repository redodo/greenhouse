import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TaskSuggestionCard, TaskSuggestionStrip } from './TaskSuggestion';
import type { TaskSuggestion } from './env';

function makeSuggestion(overrides: Partial<TaskSuggestion> = {}): TaskSuggestion {
  return {
    id: 's1',
    task_id: 't1',
    turn_id: 'turn1',
    comment_id: null,
    title: 'Add rate limiting',
    request_text: 'The login endpoint should be rate-limited per IP.',
    base_branch: 'main',
    created_task_id: null,
    dismissed: 0,
    created_at: 0,
    ...overrides,
  };
}

function installApi() {
  const api = {
    createTaskFromSuggestion: vi.fn().mockResolvedValue('new-task-id'),
    setTaskSuggestionDismissed: vi.fn().mockResolvedValue(undefined),
    openTaskWindow: vi.fn(),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

// jsdom lays nothing out, so a collapsed body always measures 0×0 and never
// looks clipped. Pretend the one line overflows its box, which is what makes the
// card offer its View more toggle.
function pretendClipped(scrollWidth: number, clientWidth = 100): void {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(scrollWidth);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(clientWidth);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('TaskSuggestionCard', () => {
  it('shows the title and a Create request button when not yet filed', () => {
    installApi();
    render(<TaskSuggestionCard suggestion={makeSuggestion()} />);
    expect(screen.getByText('Add rate limiting')).toBeTruthy();
    expect(screen.getByText(/rate-limited per IP/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create request' })).toBeTruthy();
  });

  it('renders the body as Markdown', () => {
    installApi();
    render(
      <TaskSuggestionCard
        suggestion={makeSuggestion({ request_text: 'Rate-limit `POST /login` **per IP**.' })}
      />,
    );
    expect(document.querySelector('.ts-body code')?.textContent).toBe('POST /login');
    expect(document.querySelector('.ts-body strong')?.textContent).toBe('per IP');
  });

  it('offers View more only when the one-line body is clipped, and expands it', async () => {
    installApi();
    pretendClipped(100);
    const { unmount } = render(<TaskSuggestionCard suggestion={makeSuggestion()} />);
    expect(screen.queryByRole('button', { name: /View more/ })).toBeNull();
    unmount();

    pretendClipped(400);
    render(<TaskSuggestionCard suggestion={makeSuggestion()} />);
    const toggle = screen.getByRole('button', { name: /View more/ });
    expect(document.querySelector('.ts-body')?.className).toContain('collapsed');
    await userEvent.click(toggle);
    expect(document.querySelector('.ts-body')?.className).not.toContain('collapsed');
    await userEvent.click(screen.getByRole('button', { name: /View less/ }));
    expect(document.querySelector('.ts-body')?.className).toContain('collapsed');
  });

  it('creates a task from the suggestion and opens it on click', async () => {
    const api = installApi();
    render(<TaskSuggestionCard suggestion={makeSuggestion()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Create request' }));
    await waitFor(() => expect(api.createTaskFromSuggestion).toHaveBeenCalledWith('s1'));
    expect(api.openTaskWindow).toHaveBeenCalledWith('new-task-id');
  });

  it('shows a link to the filed task instead of a button once created_task_id is set', () => {
    const api = installApi();
    render(<TaskSuggestionCard suggestion={makeSuggestion({ created_task_id: 'existing-id' })} />);
    expect(screen.queryByRole('button', { name: 'Create request' })).toBeNull();
    const link = screen.getByRole('button', { name: /Add rate limiting/ });
    expect(link).toBeTruthy();
    return userEvent.click(link).then(() => {
      expect(api.openTaskWindow).toHaveBeenCalledWith('existing-id');
    });
  });

  it('dismisses a suggestion, collapsing it to a one-line row', async () => {
    const api = installApi();
    render(<TaskSuggestionCard suggestion={makeSuggestion()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(api.setTaskSuggestionDismissed).toHaveBeenCalledWith('s1', true));
  });

  it('shows a dismissed suggestion as a one-line row that un-dismisses on click', async () => {
    const api = installApi();
    render(<TaskSuggestionCard suggestion={makeSuggestion({ dismissed: 1 })} />);
    expect(screen.queryByRole('button', { name: 'Create request' })).toBeNull();
    expect(screen.getByText('Dismissed follow-up')).toBeTruthy();
    const row = screen.getByRole('button', { name: /Add rate limiting/ });
    await userEvent.click(row);
    await waitFor(() => expect(api.setTaskSuggestionDismissed).toHaveBeenCalledWith('s1', false));
  });
});

describe('TaskSuggestionStrip', () => {
  it('renders nothing for an empty list', () => {
    installApi();
    const { container } = render(<TaskSuggestionStrip suggestions={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders one card per suggestion', () => {
    installApi();
    render(
      <TaskSuggestionStrip
        suggestions={[makeSuggestion({ id: 's1', title: 'One' }), makeSuggestion({ id: 's2', title: 'Two' })]}
      />,
    );
    expect(screen.getByText('One')).toBeTruthy();
    expect(screen.getByText('Two')).toBeTruthy();
  });
});
