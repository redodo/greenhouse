// Finishing a review (ReviewView's ReviewSubmitMenu). The note used to be a
// textarea parked in the review bar permanently; it now lives in the form the
// "Submit review" button opens. What's pinned here is the part that's easy to
// regress back into a bar-level input: no compose box (and so no attachment
// strip / "New drawing" button) exists until the human opens the form, the note
// they type in it really travels with the submit, and the form closes and
// forgets it afterwards.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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

const renderReview = () =>
  render(
    <div className="detail">
      <ReviewView source={{ kind: 'task', taskId: "t1" }} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
    </div>,
  );

const bar = () => document.querySelector('.review-bar') as HTMLElement;
const openButton = () => document.querySelector('.review-submit-open') as HTMLElement;

describe('finishing a review', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as any).api;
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

    // Escape closes it again without submitting.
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
});
