// Finishing a review (ReviewView's ReviewSubmitMenu). The note used to be a
// textarea parked in the review bar permanently; it now lives in the form the
// "Submit review" button opens. What's pinned here is the part that's easy to
// regress back into a bar-level input: no compose box (and so no attachment
// strip / "New drawing" button) exists until the human opens the form, the note
// they type in it really travels with the submit, and the form closes and
// forgets it afterwards.
//
// The form's pending count is also the way back to any one of those comments,
// so the second half pins where each kind of comment sends the review: a
// comment on a whole commit to the commit list, a comment written on one
// commit's diff to that commit, and everything else to the whole-diff view.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import { makeComment, makeFile, makeReviewOf, makeThread } from './test-fixtures';

const PENDING = makeThread({
  id: 'thPending',
  anchor_file: 'src/foo.ts',
  anchor_line: 1,
  display_line: 1,
  submitted: 0,
  comments: [makeComment({ id: 'c1', body: 'nit: name this' })],
});
// Written while reading one older commit's diff, rather than the whole diff:
// its anchor is that commit rather than the head ('deadbeef' in the fixtures),
// which is the only thing telling the two apart (Orchestrator#addComment).
const ON_COMMIT = makeThread({
  id: 'thOnCommit',
  anchor_commit: '0ddc0de5',
  anchor_file: 'src/foo.ts',
  anchor_line: 3,
  display_line: 9,
  submitted: 0,
  comments: [makeComment({ id: 'c2', body: 'this hunk is the mechanical half' })],
});
// A comment on a commit as a whole carries no file at all, and the commit list
// is the only surface that renders one.
const ON_WHOLE_COMMIT = makeThread({
  id: 'thOnWholeCommit',
  anchor_commit: '0ddc0de5',
  anchor_file: null,
  anchor_line: null,
  display_line: null,
  submitted: 0,
  comments: [makeComment({ id: 'c3', body: 'squash this into the one before it' })],
});

function installApi(threads = [PENDING]) {
  const api = {
    getReview: vi.fn().mockImplementation(async () => makeReviewOf([makeFile()], { threads })),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    setFileViewed: vi.fn(),
    submitReview: vi.fn().mockResolvedValue(undefined),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function installDomStubs() {
  Element.prototype.scrollIntoView = vi.fn();
  (globalThis as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const renderReview = (props: Partial<React.ComponentProps<typeof ReviewView>> = {}) =>
  render(
    <div className="detail">
      <ReviewView
        source={{ kind: 'task', taskId: 't1' }}
        tab="files"
        view="ALL"
        setView={() => {}}
        onOpenCommit={() => {}}
        {...props}
      />
    </div>,
  );

const bar = () => document.querySelector('.review-bar') as HTMLElement;
const openButton = () => document.querySelector('.review-submit-open') as HTMLElement;
// Open the submit form, then unfold the pending list under its count.
async function openPendingList(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(openButton());
  await user.click(document.querySelector('.rsp-pending-open') as HTMLElement);
  return document.querySelector('.rsp-list') as HTMLElement;
}

describe('finishing a review', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    localStorage.clear();
  });

  it('keeps the note out of the bar until the button opens the form', async () => {
    const user = userEvent.setup();
    installApi();
    renderReview();
    await screen.findByText('src/foo.ts');

    expect(openButton().textContent, 'the pending comment is counted').toContain('Submit review (1)');
    expect(bar().querySelector('.rich-input'), 'no compose box in the bar').toBeNull();
    expect(bar().querySelector('.cb-tool'), 'and so no format toolbar').toBeNull();

    await user.click(openButton());
    const pop = document.querySelector('.review-submit-pop') as HTMLElement;
    expect(pop).not.toBeNull();
    expect(pop.querySelector('.rich-input'), 'the note lives in the form').not.toBeNull();
    expect(pop.querySelector('.cb-tool[data-tool="drawing"]'), 'with its drawing button').not.toBeNull();
    expect(pop.textContent).toContain('1 pending comment');

    // The note box is autofocused, so the first Escape leaves the field
    // (richtext.tsx) and the second closes the form, without submitting.
    await user.keyboard('{Escape}');
    expect(document.querySelector('.review-submit-pop'), 'still open').not.toBeNull();
    await user.keyboard('{Escape}');
    expect(document.querySelector('.review-submit-pop')).toBeNull();
  });

  it('submits the note typed in the form, then closes and forgets it', async () => {
    const user = userEvent.setup();
    const api = installApi();
    renderReview();
    await screen.findByText('src/foo.ts');

    await user.click(openButton());
    const pop = () => document.querySelector('.review-submit-pop') as HTMLElement;
    // Deliberately free of 'd'/'f': jsdom leaves `isContentEditable` false on a
    // contenteditable div, so the review's bare-letter shortcuts (layout, file
    // tree) would fire while "typing" here in a way they never do in Chromium.
    await user.type(pop().querySelector('[contenteditable], textarea') as HTMLElement, 'looks great');
    await user.click(pop().querySelector('.rsp-submit') as HTMLElement);

    expect(api.submitReview).toHaveBeenCalledWith('t1', 'looks great');
    expect(document.querySelector('.review-submit-pop'), 'closes on submit').toBeNull();

    await user.click(openButton());
    expect((pop().querySelector('[contenteditable], textarea') as HTMLElement).textContent).toBe('');
  });

  it('will not submit an empty review with nothing pending', async () => {
    const user = userEvent.setup();
    const api = installApi([]);
    renderReview();
    await screen.findByText('src/foo.ts');

    expect(openButton().textContent, 'no count with nothing pending').toBe('Submit review');
    await user.click(openButton());
    const pop = document.querySelector('.review-submit-pop') as HTMLElement;
    expect(pop.textContent).toContain('No pending comments');
    const submit = pop.querySelector('.rsp-submit') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await user.click(submit);
    expect(api.submitReview).not.toHaveBeenCalled();
  });

  it('lists the pending comments under the count and jumps to the one picked', async () => {
    const user = userEvent.setup();
    installApi([PENDING]);
    renderReview();
    await screen.findByText('src/foo.ts');

    const list = await openPendingList(user);
    expect(list.textContent, 'says where the comment is').toContain('src/foo.ts');
    expect(list.textContent, 'and quotes what it says').toContain('nit: name this');

    await user.click(list.querySelector('.rsp-list-item') as HTMLElement);
    expect(document.querySelector('.review-submit-pop'), 'the form gets out of the way').toBeNull();
    // The card is already on screen (the whole-diff view renders it), so it is
    // scrolled to and marked as the one that was landed on.
    const card = document.getElementById('thread:thPending') as HTMLElement;
    await waitFor(() => expect(card.classList.contains('thread-found')).toBe(true));
    expect(Element.prototype.scrollIntoView as Mock).toHaveBeenCalled();
  });

  it('closes the list before the form, so one Escape never takes away both', async () => {
    const user = userEvent.setup();
    installApi([PENDING]);
    renderReview();
    await screen.findByText('src/foo.ts');

    await openPendingList(user);
    await user.keyboard('{Escape}');
    expect(document.querySelector('.rsp-list')).toBeNull();
    expect(document.querySelector('.review-submit-pop'), 'the form is still open').not.toBeNull();

    await user.keyboard('{Escape}');
    expect(document.querySelector('.review-submit-pop')).toBeNull();
  });

  it('narrows the diff to the commit a comment was written on', async () => {
    const user = userEvent.setup();
    const setView = vi.fn();
    installApi([ON_COMMIT]);
    renderReview({ setView });
    await screen.findByText('src/foo.ts');

    const list = await openPendingList(user);
    await user.click(list.querySelector('.rsp-list-item') as HTMLElement);
    expect(setView).toHaveBeenCalledWith('0ddc0de5');
  });

  it('sends a comment on a whole commit to the commit list', async () => {
    const user = userEvent.setup();
    const setView = vi.fn();
    const onOpenCommitList = vi.fn();
    installApi([ON_WHOLE_COMMIT]);
    renderReview({ setView, onOpenCommitList });
    await screen.findByText('src/foo.ts');

    const list = await openPendingList(user);
    expect(list.textContent, 'named by its commit, having no file').toContain('commit 0ddc0de5');

    await user.click(list.querySelector('.rsp-list-item') as HTMLElement);
    expect(onOpenCommitList).toHaveBeenCalled();
    expect(setView, 'the diff scope is left alone — the comment is not in it').not.toHaveBeenCalled();
  });
});
