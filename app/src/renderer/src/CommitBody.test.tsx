// The Commits tab lists a commit's subject; the rest of its message is shown
// only when asked for, the way GitHub's "…" button on a commit row works. What's
// pinned here is that the button exists exactly when there is a body to open,
// that opening one row leaves the others closed, and that the body is gone from
// the DOM again when the row is closed.
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import { makeCommit, makeFile, makeReviewOf } from './test-fixtures';

const COMMITS = [
  makeCommit({
    sha: 'aaaa1111',
    shortSha: 'aaaa111',
    subject: 'orchestrator: park a submitted task idle',
    body: 'A waiting task held a concurrency slot.',
  }),
  makeCommit({ sha: 'bbbb2222', shortSha: 'bbbb222', subject: 'app: rename a request from its row' }),
  makeCommit({
    sha: 'cccc3333',
    shortSha: 'cccc333',
    subject: 'app: show a commit body in the commit list',
    body: 'Subjects only meant a commit explained itself nowhere.',
  }),
];

const entry = (subject: string) => screen.getByText(subject).closest('.commit-entry') as HTMLElement;

describe('commit message bodies in the Commits tab', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    (window as unknown as { api: unknown }).api = {
      getReview: vi.fn().mockResolvedValue(makeReviewOf([makeFile()], { commits: COMMITS })),
      getConfig: vi.fn().mockResolvedValue({ settings: {} }),
      onEvent: vi.fn().mockReturnValue(() => {}),
      setFileViewed: vi.fn(),
      getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    };
  });

  it('opens one commit’s body at a time, and offers no button where there is no body', async () => {
    const user = userEvent.setup();
    render(
      <div className="detail">
        <ReviewView
          source={{ kind: 'task', taskId: 't1' }}
          tab="commits"
          view="ALL"
          setView={() => {}}
          onOpenCommit={() => {}}
        />
      </div>,
    );
    await screen.findByText(COMMITS[0].subject);

    expect(entry(COMMITS[1].subject).querySelector('.cr-body-toggle')).toBeNull();
    expect(document.querySelectorAll('.cr-body')).toHaveLength(0);

    await user.click(entry(COMMITS[0].subject).querySelector('.cr-body-toggle') as HTMLElement);
    expect(entry(COMMITS[0].subject).querySelector('.cr-body')?.textContent).toBe(COMMITS[0].body);
    expect(entry(COMMITS[2].subject).querySelector('.cr-body')).toBeNull();

    await user.click(entry(COMMITS[2].subject).querySelector('.cr-body-toggle') as HTMLElement);
    expect(document.querySelectorAll('.cr-body')).toHaveLength(2);

    await user.click(entry(COMMITS[0].subject).querySelector('.cr-body-toggle') as HTMLElement);
    expect(entry(COMMITS[0].subject).querySelector('.cr-body')).toBeNull();
    expect(entry(COMMITS[2].subject).querySelector('.cr-body')).not.toBeNull();
  });
});
