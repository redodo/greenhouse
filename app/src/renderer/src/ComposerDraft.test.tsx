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
import { flushComposerDrafts, loadComposerDraft, saveComposerDraft } from './composer-draft';

function installApi(): Record<string, ReturnType<typeof vi.fn>> {
  const api: Record<string, ReturnType<typeof vi.fn>> = {
    getConversation: vi.fn().mockResolvedValue({
      messages: [],
      previews: [],
      widgets: [],
      suggestions: [],
    }),
    getConfig: vi.fn().mockResolvedValue({ accounts: [], settings: {} }),
    // The activity pane backfills alongside the conversation; the catch-all
    // below answers `undefined`, which it then reads `.items` off — an
    // unhandled rejection that failed the whole run without failing a test.
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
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
    flushComposerDrafts(); // drop the debounce's in-memory half with the store
    localStorage.clear();
  });

  // The point of the debounce: a keystroke costs a Map.set, never a store
  // write, so the draft can't be what makes typing slower. Counted here rather
  // than asserted as zero, because zero is a claim about the *machine*: that
  // it got all 31 keystrokes in inside composer-draft.ts's FLUSH_MS, which a
  // busy one doesn't. What the composer owes us is that the writes stay far
  // below the keystrokes; the case below pins the exact count synchronously.
  it('keeps the storage write off the keystroke', async () => {
    installApi();
    await openRequest('t1');

    const typed = 'a hundred keystrokes of context';
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    await userEvent.type(box(), typed);
    expect(setItem.mock.calls.length, 'coalesced, not a write per keystroke').toBeLessThan(3);
    expect(loadComposerDraft('t1'), 'yet the draft reads back at once').toBe(typed);

    flushComposerDrafts();
    expect(localStorage.getItem('composerDraft:t1')).toBe(typed);
  });

  // The same coalescing with the component (and so the clock) out of the way:
  // nothing can fire between synchronous statements, so the counts are exact
  // however loaded the machine is.
  it('coalesces a burst of edits into one store write', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const typed = 'a hundred keystrokes of context';
    for (let i = 1; i <= typed.length; i++) saveComposerDraft('t1', typed.slice(0, i));

    expect(setItem, 'nothing written while typing').not.toHaveBeenCalled();
    expect(loadComposerDraft('t1'), 'yet the draft reads back at once').toBe(typed);

    flushComposerDrafts();
    expect(localStorage.getItem('composerDraft:t1')).toBe(typed);
    expect(setItem, 'one write for the burst').toHaveBeenCalledTimes(1);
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
