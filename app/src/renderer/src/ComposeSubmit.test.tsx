// Mod+Enter sends, from every compose box in the app.
//
// The chord is implemented once, in richtext.tsx's keydown handler, but it does
// nothing unless that box was handed an `onSubmit`. So "does Ctrl/⌘+Enter work
// here?" is a question about wiring, answered one call site at a time. The
// conversation composer, the box a human types in most, answered no for months.
// What's pinned here is that every box with a send button also sends on the
// chord, and sends the same thing the button would.
//
// jsdom has no editing host, so this proves the wiring rather than the
// keystroke; scripts/screenshot-mod-enter.sh is the half that needs a real
// browser.
import React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RequestDetail from './RequestDetail';
import ReviewView, { ThreadCard } from './ReviewView';
import DraftDetail from './DraftDetail';
import SheetStack from './sheet-stack';
import { renderSheetMarkdown } from './markdown';
import {
  makeComment,
  makeConfig,
  makeFile,
  makeProject,
  makeReviewOf,
  makeTask,
  makeThread,
} from './test-fixtures';

// jsdom has no layout, so nothing scrolls and a Range can't measure itself,
// and every surface below renders something that reaches for one of those.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  Range.prototype.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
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
});

// Everything the panes below reach for, answered blandly; a verb nobody stubbed
// still resolves rather than rejecting into an unhandled rejection.
function installApi(extra: Record<string, unknown> = {}): Record<string, any> {
  const api: Record<string, any> = {
    getConversation: vi.fn().mockResolvedValue({ messages: [], previews: [], widgets: [], suggestions: [] }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
    getConfig: vi.fn().mockResolvedValue(makeConfig()),
    getProject: vi.fn().mockResolvedValue(makeProject()),
    getReview: vi.fn().mockResolvedValue(makeReviewOf([makeFile()])),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    listSideQuestions: vi.fn().mockResolvedValue([]),
    // A draft pane asks for its base branches on a 200ms delay, which outlives
    // the test that mounted it: without a list here the proxy's blanket
    // `undefined` lands in the branch filter and throws into whichever file is
    // running by then, as an unhandled error attributed to the wrong test.
    listBranches: vi.fn().mockResolvedValue([]),
    onEvent: vi.fn().mockReturnValue(() => {}),
    ...extra,
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get: (target, prop: string) => (target[prop] ??= vi.fn().mockResolvedValue(undefined)),
  });
  return api;
}

const richInput = (sel: string): HTMLElement => {
  const el = document.querySelector(`${sel} .rich-input`) as HTMLElement | null;
  if (!el) throw new Error(`no compose box under ${sel}`);
  return el;
};

/**
 * Type into a box and send it the way a keyboard would, without touching the
 * button.
 *
 * Every `text` passed below is deliberately free of the bare letters the
 * surface it is typed into binds: 'h'/'l' step the request's tabs, 'd'/'f' the
 * review's layout and file rail. jsdom leaves `isContentEditable` false on a
 * contenteditable div, so those handlers fire while "typing" here in a way they
 * never do in Chromium.
 */
async function typeThenModEnter(sel: string, text: string): Promise<void> {
  const box = richInput(sel);
  await userEvent.type(box, text);
  box.focus();
  await userEvent.keyboard('{Control>}{Enter}{/Control}');
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  delete (window as any).api;
  vi.restoreAllMocks();
});

describe('the conversation composer', () => {
  it('answers the agent’s questions', async () => {
    const api = installApi();
    render(<RequestDetail task={makeTask({ id: 't1', lifecycle: 'CLARIFYING', waiting_for: 'HUMAN' })} />);
    await screen.findByLabelText(/Answer the agent/);

    await typeThenModEnter('.convo-composer', 'in the signal watcher, not its caller');
    await waitFor(() =>
      expect(api.answerClarification).toHaveBeenCalledWith('t1', 'in the signal watcher, not its caller'),
    );
  });

  it('replies to a submission, sending the pending comments with it', async () => {
    const api = installApi();
    render(<RequestDetail task={makeTask({ id: 't1', lifecycle: 'AWAITING_REVIEW', waiting_for: 'HUMAN' })} />);
    await screen.findByLabelText(/Reply to the agent/);

    await typeThenModEnter('.convo-composer', 'one more pass, so it agrees again');
    await waitFor(() =>
      expect(api.submitReview).toHaveBeenCalledWith('t1', 'one more pass, so it agrees again'),
    );
  });

  it('sends once, not once per press, while the first send is still in flight', async () => {
    let release = (): void => {};
    const api = installApi({
      answerClarification: vi.fn().mockImplementation(() => new Promise<void>((r) => (release = r))),
    });
    render(<RequestDetail task={makeTask({ id: 't1', lifecycle: 'CLARIFYING', waiting_for: 'HUMAN' })} />);
    await screen.findByLabelText(/Answer the agent/);

    await typeThenModEnter('.convo-composer', 'yes');
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(api.answerClarification).toHaveBeenCalledTimes(1);
    await act(async () => {
      release();
    });
  });
});

describe('the review’s boxes', () => {
  const renderReview = (): void => {
    render(
      <div className="detail">
        <ReviewView
          source={{ kind: 'task', taskId: 't1' }}
          tab="files"
          view="ALL"
          setView={() => {}}
          onOpenCommit={() => {}}
        />
      </div>,
    );
  };

  it('adds a comment from the diff', async () => {
    const api = installApi();
    renderReview();
    await screen.findByText('src/foo.ts');
    // The composer opens on the drag-select gesture (mousedown, then a mouseup
    // anywhere), which a plain click can't reproduce.
    fireEvent.mouseDown(document.querySelector('.add-comment') as HTMLElement);
    await act(async () => {
      fireEvent.mouseUp(window);
    });

    await typeThenModEnter('.composer', 'same nit as above');
    await waitFor(() => expect(api.addComment).toHaveBeenCalled());
    expect(api.addComment.mock.calls[0][0]).toMatchObject({
      taskId: 't1',
      file: 'src/foo.ts',
      body: 'same nit as above',
    });
  });

  it('replies to a thread', async () => {
    const api = installApi();
    render(
      <ThreadCard
        thread={makeThread({ comments: [makeComment({ body: 'please rename this' })] })}
        taskId="t1"
        onReload={() => {}}
        readOnly={false}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Reply…' }));

    await typeThenModEnter('.thread-reply', 'renamed it');
    await waitFor(() => expect(api.replyToThread).toHaveBeenCalledWith('t1', 'th1', 'renamed it'));
  });

  it('finishes the review from the note in the submit form', async () => {
    const api = installApi({
      getReview: vi.fn().mockResolvedValue(
        makeReviewOf([makeFile()], {
          threads: [makeThread({ submitted: 0, comments: [makeComment({ body: 'nit' })] })],
        }),
      ),
    });
    renderReview();
    await screen.findByText('src/foo.ts');
    await userEvent.click(document.querySelector('.review-submit-open') as HTMLElement);

    await typeThenModEnter('.review-submit-pop', 'great, one nit inside');
    await waitFor(() => expect(api.submitReview).toHaveBeenCalledWith('t1', 'great, one nit inside'));
  });
});

describe('the deep-dive composer', () => {
  it('asks the agent about the selected code', async () => {
    const api = installApi();
    render(
      <SheetStack
        initial={{
          kind: 'ask',
          target: { file: 'src/greet.js', startLine: 2, endLine: 2, text: 'return `hi`', ranges: [] },
          source: { kind: 'task', taskId: 't1' },
        }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />,
    );
    await screen.findByText('Agent deep dive');

    await typeThenModEnter('.dd-compose', 'why is this memoised?');
    await waitFor(() => expect(api.askSideQuestion).toHaveBeenCalled());
    expect(api.askSideQuestion.mock.calls[0][0]).toMatchObject({
      taskId: 't1',
      file: 'src/greet.js',
      body: 'why is this memoised?',
    });
  });
});

describe('the new request’s description', () => {
  it('starts the draft', async () => {
    const api = installApi();
    render(<DraftDetail task={makeTask({ id: 'd1', lifecycle: 'DRAFT', request_text: '' })} />);
    await screen.findByLabelText(/Describe the feature/);

    await typeThenModEnter('.draft-detail', 'send on Ctrl-Enter everywhere');
    await waitFor(() => expect(api.startDraft).toHaveBeenCalled());
    expect(api.startDraft.mock.calls[0][0]).toBe('d1');
    expect(api.startDraft.mock.calls[0][1].requestText).toBe('send on Ctrl-Enter everywhere');
  });
});
