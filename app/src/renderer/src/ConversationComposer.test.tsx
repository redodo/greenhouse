// The composer's third mode: messaging an agent that is busy (QUEUED/WORKING/
// REBASING, paused or not). What's pinned down is the choice the two buttons
// offer (let the agent read it at its next tool call vs interrupt it now),
// which api call each one makes, that the interrupt option only exists while a
// turn is actually running, that a paused request says sending resumes it, and
// what the box does when the orchestrator refuses the message because the agent
// handed the request back first.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RequestDetail from './RequestDetail';
import { makeMessage, makeTask } from './test-fixtures';
import type { Task } from './env';
import { flushComposerDrafts } from './composer-draft';

function installApi(): Record<string, ReturnType<typeof vi.fn>> {
  const api: Record<string, ReturnType<typeof vi.fn>> = {
    getConversation: vi.fn().mockResolvedValue({ messages: [], widgets: [], suggestions: [] }),
    getConfig: vi.fn().mockResolvedValue({ accounts: [], settings: {} }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    sendMessage: vi.fn().mockResolvedValue(undefined),
    answerClarification: vi.fn().mockResolvedValue(undefined),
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

const box = (): HTMLElement => document.querySelector('.convo-composer .rich-input') as HTMLElement;

async function openRequest(task: Task): Promise<void> {
  render(<RequestDetail key={task.id} task={task} />);
  await screen.findByLabelText(/Message the agent/);
}

describe('messaging a busy agent from the composer', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as any).api;
    flushComposerDrafts();
    localStorage.clear();
  });

  it('offers queue and interrupt while a turn is running, and sends the right call for each', async () => {
    const api = installApi();
    await openRequest(makeTask({ id: 'u1', lifecycle: 'WORKING', run_state: 'running', head_commit: null }));

    await userEvent.type(box(), 'also rename the flag');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(api.sendMessage).toHaveBeenCalledWith('u1', 'also rename the flag', false);
    expect(screen.getByText('The agent reads this at its next tool call, without stopping.')).toBeTruthy();

    await userEvent.type(box(), 'stop, wrong file');
    await userEvent.click(screen.getByRole('button', { name: 'Interrupt & send' }));
    expect(api.sendMessage).toHaveBeenCalledWith('u1', 'stop, wrong file', true);
  });

  it('Mod+Enter takes the safe default: queue, never interrupt', async () => {
    const api = installApi();
    await openRequest(makeTask({ id: 'u2', lifecycle: 'WORKING', run_state: 'running', head_commit: null }));

    await userEvent.type(box(), 'one more thing');
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(api.sendMessage).toHaveBeenCalledWith('u2', 'one more thing', false);
  });

  it('offers only queueing when nothing is running to interrupt', async () => {
    installApi();
    await openRequest(makeTask({ id: 'u3', lifecycle: 'QUEUED', run_state: 'idle', head_commit: null }));

    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Interrupt & send' })).toBeNull();
    expect(screen.getByText('The agent reads this as soon as it is available.')).toBeTruthy();
  });

  it('says that sending to a paused request resumes it', async () => {
    installApi();
    await openRequest(makeTask({ id: 'u4', lifecycle: 'WORKING', run_state: 'running', paused: 1, head_commit: null }));

    expect(screen.getByText('The agent is paused; sending resumes it.')).toBeTruthy();
    // Both options stay on offer: resume-and-wait vs resume-and-interrupt.
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Interrupt & send' })).toBeTruthy();
  });

  it('keeps the message in the box when the agent hands the request back first', async () => {
    const api = installApi();
    api.sendMessage.mockRejectedValue(
      new Error('the agent handed the request back before this was sent (AWAITING_REVIEW)'),
    );
    await openRequest(makeTask({ id: 'u6', lifecycle: 'WORKING', run_state: 'running', head_commit: null }));

    await userEvent.type(box(), 'wait, also do Y');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(
      screen.getByText('Not sent: the agent finished and handed the request back. Your message is still here.'),
    ).toBeTruthy();
    expect(box().textContent).toContain('wait, also do Y');
  });

  it('adds a context directory from the toolbar, and nothing when the picker is cancelled', async () => {
    const api = installApi();
    api.pickDirectory = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('/srv/reference');
    api.addContextDir = vi.fn().mockResolvedValue(undefined);
    await openRequest(makeTask({ id: 'c1', lifecycle: 'WORKING', run_state: 'running', head_commit: null }));

    for (let i = 0; i < 2; i++) {
      await userEvent.click(screen.getByRole('button', { name: /Add a context directory/ }));
    }
    expect(api.pickDirectory).toHaveBeenCalledTimes(2);
    expect(api.addContextDir).toHaveBeenCalledTimes(1);
    expect(api.addContextDir).toHaveBeenCalledWith('c1', '/srv/reference');
  });

  it('leaves the clarification composer as it was', async () => {
    const api = installApi();
    render(
      <RequestDetail
        key="u5"
        task={makeTask({ id: 'u5', lifecycle: 'CLARIFYING', is_waiting_on_user: 1 })}
      />,
    );
    await screen.findByLabelText(/Answer the agent/);

    expect(screen.queryByRole('button', { name: 'Interrupt & send' })).toBeNull();
    await userEvent.type(box(), 'the second option');
    await userEvent.click(screen.getByRole('button', { name: 'Send answers' }));
    expect(api.answerClarification).toHaveBeenCalledWith('u5', 'the second option');
    expect(api.sendMessage).not.toHaveBeenCalled();
  });
});

// The empty item that takes the pane's leftover height so the box ends up at its
// foot rather than at the end of a short conversation. The height itself is
// CSS and jsdom has no layout, so what a test can hold is the DOM shape those
// rules read: the item is inside the timeline, immediately before the box, and
// exists only when the box does.
describe('the fill item above the reply box', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as any).api;
  });

  it('sits in the timeline directly before the box', async () => {
    installApi();
    render(<RequestDetail key="f1" task={makeTask({ id: 'f1', lifecycle: 'CLARIFYING', is_waiting_on_user: 1 })} />);
    await screen.findByLabelText(/Answer the agent/);

    const fill = document.querySelector('.convo-timeline > .convo-fill');
    expect(fill).toBeTruthy();
    expect(fill!.nextElementSibling!.classList.contains('convo-composer')).toBe(true);
  });

  it('is not rendered for a request that has no box', async () => {
    const api = installApi();
    api.getConversation.mockResolvedValue({
      messages: [makeMessage({ id: 'r', author: 'human', kind: 'request', body: 'the request' })],
      widgets: [],
      suggestions: [],
    });
    // FAILED: a conversation to read, nothing to reply to, and no review.
    render(<RequestDetail key="f2" task={makeTask({ id: 'f2', lifecycle: 'FAILED', head_commit: null })} />);
    await screen.findByText('the request');

    expect(document.querySelector('.convo-composer')).toBeNull();
    expect(document.querySelector('.convo-fill')).toBeNull();
  });
});

// The bare `\` that focuses the box, so a reply can be started from the
// keyboard. It is only bound while the composer is mounted, which is only on
// the Conversation tab, and it must never eat a backslash someone is typing.
describe('the \\ focus key', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as any).api;
    flushComposerDrafts();
    localStorage.clear();
  });

  it('focuses the box from elsewhere in the page, and says so in the placeholder', async () => {
    installApi();
    await openRequest(makeTask({ id: 'k1', lifecycle: 'WORKING', run_state: 'running', head_commit: null }));

    expect(box().getAttribute('aria-label')).toContain('\\ to focus');
    expect(document.activeElement).not.toBe(box());
    await userEvent.keyboard('\\');
    expect(document.activeElement).toBe(box());
  });

  it('writes a backslash instead of re-focusing while the box is being typed in', async () => {
    installApi();
    await openRequest(makeTask({ id: 'k2', lifecycle: 'WORKING', run_state: 'running', head_commit: null }));

    await userEvent.type(box(), 'the regex \\d');
    expect(box().textContent).toContain('the regex \\d');
  });

  it('brings a box left on Preview back to Write', async () => {
    installApi();
    await openRequest(makeTask({ id: 'k3', lifecycle: 'WORKING', run_state: 'running', head_commit: null }));

    await userEvent.click(screen.getByRole('tab', { name: 'Preview' }));
    expect(screen.getByRole('tab', { name: 'Preview' }).getAttribute('aria-selected')).toBe('true');

    await userEvent.keyboard('\\');
    expect(screen.getByRole('tab', { name: 'Write' }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(box());
  });
});

// Sending empties the box, so it stops holding the keyboard: the page's
// bare-letter shortcuts work again straight after a reply, and `\` is how the
// caret comes back. A refused send is the other half — the words are still in
// the box, so the caret stays in them.
describe('leaving the box after a send', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as any).api;
    flushComposerDrafts();
    localStorage.clear();
  });

  it('steps out of the field once the message has gone, and `\\` steps back in', async () => {
    installApi();
    await openRequest(makeTask({ id: 'b1', lifecycle: 'WORKING', run_state: 'running', head_commit: null }));

    await userEvent.type(box(), 'also rename the flag');
    expect(document.activeElement).toBe(box());
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(document.activeElement).not.toBe(box());

    await userEvent.keyboard('\\');
    expect(document.activeElement).toBe(box());
  });

  it('keeps the caret in the box when the send was refused', async () => {
    const api = installApi();
    api.sendMessage.mockRejectedValue(
      new Error('the agent handed the request back before this was sent (AWAITING_REVIEW)'),
    );
    await openRequest(makeTask({ id: 'b2', lifecycle: 'WORKING', run_state: 'running', head_commit: null }));

    await userEvent.type(box(), 'wait, also do Y');
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(document.activeElement).toBe(box());
  });
});

// The two footnotes under the box (when the message reaches the agent, and the
// session's context size) share one row, which is the gap the composer keeps
// between the box and the foot of the pane. jsdom has no layout, so what a test
// can hold is that both notes are in that row and that the row is there even
// when neither note is.
describe('the footnote row under the reply box', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as any).api;
  });

  it('holds both notes side by side', async () => {
    installApi();
    await openRequest(
      makeTask({
        id: 'n1',
        lifecycle: 'WORKING',
        run_state: 'running',
        context_tokens: 74_318,
        head_commit: null,
      }),
    );

    const notes = document.querySelector('.convo-composer .composer-notes')!;
    expect(notes.querySelector('.composer-hint')?.textContent).toBe(
      'The agent reads this at its next tool call, without stopping.',
    );
    expect(notes.querySelector('.composer-context')?.textContent).toBe(
      'Current agent context size: 74k tokens',
    );
  });

  it('is rendered even with no note to put in it', async () => {
    installApi();
    render(
      <RequestDetail
        key="n2"
        task={makeTask({ id: 'n2', lifecycle: 'CLARIFYING', is_waiting_on_user: 1, context_tokens: 0 })}
      />,
    );
    await screen.findByLabelText(/Answer the agent/);

    const notes = document.querySelector('.convo-composer .composer-notes')!;
    expect(notes).toBeTruthy();
    expect(notes.children.length).toBe(0);
  });
});

// The shadow the box casts up over the conversation. jsdom paints nothing, so
// what a test can hold is the number CSS scales that shadow by: --fade-bottom on
// the section, which is how much of the .detail scroller is still hidden under
// the box, clamped to the 16px ramp and normalised to 0..1.
describe('the reply box scroll shadow', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as any).api;
  });

  // jsdom lays nothing out, so the scroll geometry is stubbed. The scroller is
  // the conversation tab's own box (.tab-body, tab-body.tsx), which is what the
  // composer walks up to and measures its shadow against, not the .detail pane.
  async function openInPane(content: number, size = 400): Promise<HTMLElement> {
    installApi();
    render(
      <div className="detail">
        <RequestDetail key="s1" task={makeTask({ id: 's1', lifecycle: 'CLARIFYING', is_waiting_on_user: 1 })} />
      </div>,
    );
    await screen.findByLabelText(/Answer the agent/);
    const box = document.querySelector('.tab-body') as HTMLElement;
    Object.defineProperty(box, 'clientHeight', { value: size, configurable: true });
    Object.defineProperty(box, 'scrollHeight', { value: content, configurable: true });
    return box;
  }

  const scrollTo = async (pane: HTMLElement, top: number): Promise<void> => {
    pane.scrollTop = top;
    await act(async () => {
      pane.dispatchEvent(new Event('scroll'));
      await new Promise((r) => requestAnimationFrame(r));
    });
  };

  const fade = (): string =>
    (document.querySelector('.convo-composer') as HTMLElement).style.getPropertyValue('--fade-bottom');

  it('is at full strength while the conversation runs on, and gone at the foot of it', async () => {
    const pane = await openInPane(1200);

    await scrollTo(pane, 0);
    expect(fade()).toBe('1.000');

    // The last of the scroll: the box is displaced above its place in flow by
    // exactly what is left, so half the ramp hidden is half a shadow.
    await scrollTo(pane, 800 - 10);
    expect(fade()).toBe('0.500');

    await scrollTo(pane, 800);
    expect(fade()).toBe('0.000');
  });

  it('casts nothing at all when the conversation fits the pane', async () => {
    const pane = await openInPane(400);
    await scrollTo(pane, 0);
    expect(fade()).toBe('0.000');
  });
});
