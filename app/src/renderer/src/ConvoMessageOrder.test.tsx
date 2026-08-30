// Where a message sent to a busy agent (sendMessage) lands in the conversation
// timeline. The order pinned in both delivery cases is: the previous turn's
// activity, then the human's message, then what came after it. The two cases
// differ in what "previous" contains. Interrupt: the interrupted turn ends at
// the message, and the message stores that turn's id, which is what turns the
// turn's steps into a finished card above it instead of dropping them when the
// next turn starts. Queued: the previous turn keeps working after the message
// was sent, so its one card also holds the steps taken after it, and its own
// closing reply (written later) sorts below the message.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import RequestDetail from './RequestDetail';
import { makeMessage, makeTask } from './test-fixtures';
import type { ActivityItem } from './env';

function installApi(messages: ReturnType<typeof makeMessage>[], items: ActivityItem[]): void {
  const api = {
    getConversation: vi.fn().mockResolvedValue({ messages, widgets: [], suggestions: [] }),
    getConfig: vi.fn().mockResolvedValue({ accounts: [], settings: {} }),
    getActivity: vi.fn().mockResolvedValue({ items }),
    onEvent: vi.fn().mockReturnValue(() => {}),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get: (target, prop: string) =>
      (target as Record<string, unknown>)[prop] ?? vi.fn().mockResolvedValue(undefined),
  }) as unknown as typeof api;
}

function installDomStubs(): void {
  Element.prototype.scrollIntoView = vi.fn();
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  (globalThis as any).IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
}

// The timeline's cards in document order, each named by what it is.
const cardKinds = (): string[] =>
  Array.from(document.querySelectorAll('.msg-card')).map((el) => {
    if (el.classList.contains('live')) return 'live';
    if (el.classList.contains('activity')) return 'activity';
    return el.classList.contains('human') ? 'human' : 'agent';
  });

describe('where a message to a busy agent lands in the timeline', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as any).api;
    localStorage.clear();
  });

  it('interrupt: interrupted activity, then the message, then the new turn live below', async () => {
    installApi(
      [
        makeMessage({ id: 'req', author: 'human', kind: 'request', body: 'the request', created_at: 1000 }),
        // The interrupting message stores the ended turn's id (sendMessage).
        makeMessage({ id: 'msg', author: 'human', kind: 'answer', body: 'stop, do Y instead', turn_id: 'ta', created_at: 5000 }),
      ],
      [
        { kind: 'tool', tool: 'Read', text: 'podman.ts', ts: 2000, turn: 'ta' },
        { kind: 'tool', tool: 'Edit', text: 'git.ts', ts: 3000, turn: 'ta' },
        // The message turn, still running: latest turn, referenced by nothing.
        { kind: 'tool', tool: 'Read', text: 'orchestrator.ts', ts: 6000, turn: 'tb' },
      ],
    );
    render(
      <RequestDetail
        key="t1"
        task={makeTask({ id: 't1', lifecycle: 'WORKING', run_state: 'running', head_commit: null })}
      />,
    );
    await screen.findByText('stop, do Y instead');

    expect(cardKinds()).toEqual(['human', 'activity', 'human', 'live']);
    // The finished card renders collapsed; its count says both of the
    // interrupted turn's steps ended up in it.
    const [interrupted] = Array.from(document.querySelectorAll('.msg-card.activity'));
    expect(interrupted.textContent).toContain('2 steps');
    expect(document.querySelector('.msg-card.live')!.textContent).toContain('orchestrator.ts');
  });

  it('queued: the whole previous turn above the message, its reply and the next turn below', async () => {
    installApi(
      [
        makeMessage({ id: 'req', author: 'human', kind: 'request', body: 'the request', created_at: 1000 }),
        // No turn_id: the running turn was left to finish on its own.
        makeMessage({ id: 'msg', author: 'human', kind: 'answer', body: 'also rename the flag', created_at: 5000 }),
        makeMessage({ id: 'sub1', author: 'agent', kind: 'submission', body: 'submitted the first round', turn_id: 'ta', created_at: 8000 }),
      ],
      [
        { kind: 'tool', tool: 'Read', text: 'podman.ts', ts: 2000, turn: 'ta' },
        // Sent mid-turn, so the turn also worked after the message: same card.
        { kind: 'tool', tool: 'Edit', text: 'git.ts', ts: 7000, turn: 'ta' },
        // The message's own turn, running now.
        { kind: 'tool', tool: 'Edit', text: 'flags.ts', ts: 9000, turn: 'tb' },
      ],
    );
    render(
      <RequestDetail
        key="t1"
        task={makeTask({ id: 't1', lifecycle: 'WORKING', run_state: 'running', head_commit: null })}
      />,
    );
    await screen.findByText('also rename the flag');

    expect(cardKinds()).toEqual(['human', 'activity', 'human', 'agent', 'live']);
    // "2 steps": the step taken after the message was sent stayed in the
    // previous turn's one card rather than splitting around the message.
    const [previous] = Array.from(document.querySelectorAll('.msg-card.activity'));
    expect(previous.textContent).toContain('2 steps');
    expect(document.querySelector('.msg-card.live')!.textContent).toContain('flags.ts');
  });
});
