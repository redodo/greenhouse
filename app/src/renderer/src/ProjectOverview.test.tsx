// The project overview: the detail pane with no request selected, one card per
// running request. Pinned down here: a card's peek box shows only the running
// turn's steps (not the finished turn before it), its reply box messages that
// request's agent, its header's actions reach the right request, and an
// overview with nothing running says so.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ProjectOverview from './ProjectOverview';
import { makeMessage, makeTask } from './test-fixtures';
import type { ActivityItem, Message } from './env';
import { flushComposerDrafts, saveComposerDraft } from './composer-draft';

function installApi(
  activity: Record<string, ActivityItem[]>,
  messages: Record<string, Message[]>,
): Record<string, ReturnType<typeof vi.fn>> {
  const api: Record<string, ReturnType<typeof vi.fn>> = {
    getConversation: vi.fn((id: string) => Promise.resolve({ messages: messages[id] ?? [], suggestions: [] })),
    getActivity: vi.fn((id: string) => Promise.resolve({ items: activity[id] ?? [] })),
    onEvent: vi.fn().mockReturnValue(() => {}),
    sendMessage: vi.fn().mockResolvedValue(undefined),
    pauseTask: vi.fn().mockResolvedValue(undefined),
    openTaskWindow: vi.fn(),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get: (target, prop: string) => target[prop] ?? vi.fn().mockResolvedValue(undefined),
  });
  return api;
}

const card = (title: string): HTMLElement =>
  screen.getByRole('button', { name: title }).closest('.overview-card') as HTMLElement;

describe('project overview', () => {
  beforeEach(() => {
    (globalThis as any).ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as any).api;
    flushComposerDrafts();
    localStorage.clear();
  });

  it('says so when no agent is running', () => {
    installApi({}, {});
    render(<ProjectOverview tasks={[]} onOpen={() => {}} />);
    expect(screen.getByText(/No agent is running/)).toBeTruthy();
  });

  it("shows each running request's current turn, not the turn it already finished", async () => {
    installApi(
      {
        a: [
          { kind: 'tool', tool: 'Bash', text: 'old finished step', turn: 'a1' },
          { kind: 'tool', tool: 'Bash', text: 'current step', turn: 'a2' },
        ],
        b: [{ kind: 'tool', tool: 'Bash', text: 'step of b', turn: 'b1' }],
      },
      { a: [makeMessage({ id: 'ma', task_id: 'a', kind: 'submission', turn_id: 'a1' })] },
    );
    render(
      <ProjectOverview
        tasks={[
          makeTask({ id: 'a', title: 'Request A', lifecycle: 'WORKING', run_state: 'running' }),
          makeTask({ id: 'b', title: 'Request B', lifecycle: 'WORKING', run_state: 'running' }),
        ]}
        onOpen={() => {}}
      />,
    );
    expect(screen.getByText('2 running requests')).toBeTruthy();
    await within(card('Request A')).findByText('current step');
    expect(within(card('Request A')).queryByText('old finished step')).toBeNull();
    await within(card('Request B')).findByText('step of b');
  });

  it("sends a card's reply to that card's request and wires its header actions", async () => {
    const api = installApi({}, {});
    const onOpen = vi.fn();
    render(
      <ProjectOverview
        tasks={[
          makeTask({ id: 'a', title: 'Request A', lifecycle: 'WORKING', run_state: 'running' }),
          makeTask({ id: 'b', title: 'Request B', lifecycle: 'WORKING', run_state: 'running' }),
        ]}
        onOpen={onOpen}
      />,
    );
    const b = card('Request B');
    // The reply box is a placeholder until clicked; the click opens the full
    // box with the caret in it, and sending folds it back.
    expect(within(b).queryByRole('button', { name: 'Send' })).toBeNull();
    await userEvent.click(within(b).getByRole('button', { name: 'Message the agent…' }));
    const input = within(b).getByLabelText(/Message the agent/) as HTMLElement;
    expect(document.activeElement).toBe(input);
    await userEvent.type(input, 'use the other flag');
    await userEvent.click(within(b).getByRole('button', { name: 'Send' }));
    expect(api.sendMessage).toHaveBeenCalledWith('b', 'use the other flag', false);
    await within(b).findByRole('button', { name: 'Message the agent…' });

    await userEvent.click(within(b).getByRole('button', { name: /Pause/ }));
    expect(api.pauseTask).toHaveBeenCalledWith('b');
    await userEvent.click(within(b).getByRole('button', { name: 'Open in new window' }));
    expect(api.openTaskWindow).toHaveBeenCalledWith('b');
    await userEvent.click(screen.getByRole('button', { name: 'Request A' }));
    expect(onOpen).toHaveBeenCalledWith('a');
  });

  it('opens the full reply box at once for a saved draft, without focusing it', async () => {
    installApi({}, {});
    saveComposerDraft('a', 'half-written');
    flushComposerDrafts();
    render(
      <ProjectOverview
        tasks={[makeTask({ id: 'a', title: 'Request A', lifecycle: 'WORKING', run_state: 'running' })]}
        onOpen={() => {}}
      />,
    );
    const input = within(card('Request A')).getByLabelText(/Message the agent/) as HTMLElement;
    expect(input.textContent).toBe('half-written');
    expect(document.activeElement).not.toBe(input);
  });
});
