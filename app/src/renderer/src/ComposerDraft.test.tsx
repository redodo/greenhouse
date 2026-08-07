// The conversation composer's unsent text. It used to be plain component state,
// so every unmount (selecting another request, closing the popout, quitting)
// silently threw away whatever hadn't been sent yet. What's pinned here is that
// the text comes back on remount, that it comes back for the *right* request,
// and that sending (or deleting the request) doesn't leave it behind to
// reappear under an empty box.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RequestDetail from './RequestDetail';
import { makeTask } from './test-fixtures';
import { loadComposerDraft, saveComposerDraft } from './composer-draft';

function installApi(): Record<string, ReturnType<typeof vi.fn>> {
  const api: Record<string, ReturnType<typeof vi.fn>> = {
    getConversation: vi.fn().mockResolvedValue({
      messages: [],
      previews: [],
      widgets: [],
      suggestions: [],
    }),
    getConfig: vi.fn().mockResolvedValue({ accounts: [], settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    answerClarification: vi.fn().mockResolvedValue(undefined),
    deleteTask: vi.fn().mockResolvedValue(undefined),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get: (target, prop: string) => target[prop] ?? vi.fn().mockResolvedValue(undefined),
  });
  return api;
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

const CLARIFYING = { lifecycle: 'CLARIFYING' as const, waiting_for: 'HUMAN' as const };

const box = (): HTMLElement => document.querySelector('.convo-composer .rich-input') as HTMLElement;

// The composer only exists once the conversation has loaded.
async function openRequest(id: string): Promise<void> {
  render(<RequestDetail key={id} task={makeTask({ id, ...CLARIFYING })} />);
  await screen.findByLabelText(/Answer the agent/);
}

describe('the conversation composer remembers what was typed', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as any).api;
    localStorage.clear();
  });

  it('brings the text back after the pane is unmounted and reopened', async () => {
    installApi();
    await openRequest('t1');

    await userEvent.type(box(), 'two paragraphs of hard-won context');
    expect(loadComposerDraft('t1')).toBe('two paragraphs of hard-won context');

    // Selecting another request tears this pane down (App keys it by id).
    cleanup();
    await openRequest('t1');
    expect(box().textContent).toBe('two paragraphs of hard-won context');
  });

  it("keeps each request's draft to itself", async () => {
    installApi();
    saveComposerDraft('t1', 'meant for t1');
    await openRequest('t2');

    expect(box().textContent).toBe('');
    expect(loadComposerDraft('t1'), 'the other draft is untouched').toBe('meant for t1');
  });

  it('forgets it once the reply is actually sent', async () => {
    const api = installApi();
    await openRequest('t1');

    await userEvent.type(box(), 'sent!');
    await userEvent.click(screen.getByRole('button', { name: 'Send answers' }));

    expect(api.answerClarification).toHaveBeenCalledWith('t1', 'sent!');
    expect(loadComposerDraft('t1')).toBe('');
    expect(localStorage.getItem('composerDraft:t1'), 'and leaves no empty key behind').toBeNull();
  });
});
