import { describe, expect, it } from 'vitest';
import {
  countComments,
  hasNoDiff,
  hasReviewableHead,
  shouldShowLiveActivity,
  suggestionsFor,
} from './request-derived';
import {
  makeMessage,
  makeReviewMeta,
  makeSuggestion,
  makeTask,
  makeThread,
} from './test-fixtures';

// RequestDetail's derived-state rules. Each has an edge case its comment calls
// out and nothing previously asserted: a diff that failed to compute is not an
// empty diff, the review survives the agent going back to WORKING, and the live
// activity box has to yield to a reply that already landed.

describe('hasReviewableHead', () => {
  it('shows the review for every post-submission lifecycle', () => {
    for (const lifecycle of ['AWAITING_REVIEW', 'ADOPTED', 'MERGED'])
      expect(hasReviewableHead(makeTask({ lifecycle, head_commit: null }))).toBe(true);
  });

  it('keeps it shown while the agent re-works comments', () => {
    for (const lifecycle of ['WORKING', 'REBASING'])
      expect(hasReviewableHead(makeTask({ lifecycle, head_commit: 'abc123' }))).toBe(true);
  });

  it('hides it for a task that has never produced a head', () => {
    for (const lifecycle of ['DRAFT', 'QUEUED', 'CLARIFYING', 'WORKING', 'FAILED'])
      expect(hasReviewableHead(makeTask({ lifecycle, head_commit: null }))).toBe(false);
  });
});

describe('hasNoDiff', () => {
  const reviewable = makeTask({ lifecycle: 'AWAITING_REVIEW' });

  it('has nothing to show before there is a review at all', () => {
    expect(hasNoDiff(makeTask({ lifecycle: 'QUEUED', head_commit: null }), null)).toBe(true);
  });

  it('waits for meta rather than disabling the tabs while it loads', () => {
    expect(hasNoDiff(reviewable, null)).toBe(false);
  });

  it('disables the tabs for a genuinely empty diff', () => {
    expect(hasNoDiff(reviewable, makeReviewMeta({ commits: 0, files: 0 }))).toBe(true);
  });

  it('keeps them enabled when the diff failed to compute', () => {
    // diffError also reports 0 commits / 0 files, but the reviewer needs to see
    // the banner — disabling the tab would hide it.
    expect(
      hasNoDiff(reviewable, makeReviewMeta({ commits: 0, files: 0, diffError: 'bad revision' })),
    ).toBe(false);
  });

  it('keeps them enabled mid re-work, when meta still reflects the last diff', () => {
    expect(
      hasNoDiff(makeTask({ lifecycle: 'WORKING', head_commit: 'abc123' }), makeReviewMeta()),
    ).toBe(false);
  });
});

describe('countComments', () => {
  it('stays absent while the conversation is loading', () => {
    expect(countComments([], null, true)).toBeNull();
  });

  it('skips the initial request and the lightweight timeline events', () => {
    const messages = [
      makeMessage({ id: 'm1', kind: 'request' }),
      makeMessage({ id: 'm2', kind: 'rebase' }),
      makeMessage({ id: 'm3', kind: 'integration' }),
      makeMessage({ id: 'm4', kind: 'submission' }),
      makeMessage({ id: 'm5', kind: 'answer', author: 'human' }),
    ];
    expect(countComments(messages, null, false)).toBe(2);
  });

  it('adds every comment in every review thread', () => {
    const comment = (id: string) => ({
      id,
      author: 'human' as const,
      body: 'hm',
      linked_commits: null,
      created_at: 0,
    });
    const meta = makeReviewMeta({
      threads: [
        makeThread({ id: 'th1', comments: [comment('c1'), comment('c2')] }),
        makeThread({ id: 'th2', comments: [comment('c3')] }),
      ],
    });
    expect(countComments([makeMessage({ kind: 'reply' })], meta, false)).toBe(4);
  });
});

describe('shouldShowLiveActivity', () => {
  const turn = { alreadyReplied: false, looseCount: 1, referencedCount: 1 };

  it('shows the live box while a turn is running', () => {
    expect(shouldShowLiveActivity(makeTask({ run_state: 'running' }), turn)).toBe(true);
  });

  it('yields to the reply the running turn already posted', () => {
    // run_state lags behind: the CLI process is still exiting.
    expect(
      shouldShowLiveActivity(makeTask({ run_state: 'running' }), {
        ...turn,
        alreadyReplied: true,
        looseCount: 0,
      }),
    ).toBe(false);
  });

  it('shows it for a paused, rate-limited or failed task with no turn running', () => {
    const idle = { alreadyReplied: false, looseCount: 0, referencedCount: 1 };
    expect(shouldShowLiveActivity(makeTask({ paused: 1 }), idle)).toBe(true);
    expect(shouldShowLiveActivity(makeTask({ run_state: 'blocked' }), idle)).toBe(true);
    expect(shouldShowLiveActivity(makeTask({ lifecycle: 'FAILED' }), idle)).toBe(true);
  });

  it('shows the whole feed for a legacy task with no turn-linked messages', () => {
    expect(
      shouldShowLiveActivity(makeTask(), { alreadyReplied: false, looseCount: 3, referencedCount: 0 }),
    ).toBe(true);
  });

  it('hides it for a settled task whose activity is all attached to turns', () => {
    expect(
      shouldShowLiveActivity(makeTask({ lifecycle: 'AWAITING_REVIEW' }), {
        alreadyReplied: false,
        looseCount: 0,
        referencedCount: 2,
      }),
    ).toBe(false);
  });
});

describe('suggestionsFor', () => {
  const suggestion = makeSuggestion({ turn_id: 'turn1' });
  const reply = makeMessage({ kind: 'submission', turn_id: 'turn1' });

  it('hands a turn\'s suggestion to the message that ended it', () => {
    expect(suggestionsFor(reply, [suggestion])).toEqual([suggestion]);
  });

  it('leaves another turn\'s suggestion alone', () => {
    expect(suggestionsFor(makeMessage({ turn_id: 'turn2' }), [suggestion])).toEqual([]);
  });

  it('gives a message with no turn nothing to carry', () => {
    expect(suggestionsFor(makeMessage({ turn_id: null }), [suggestion])).toEqual([]);
  });

  it('leaves comment-anchored suggestions to their review thread', () => {
    const onComment = makeSuggestion({ comment_id: 'c1', turn_id: 'turn1' });
    expect(suggestionsFor(reply, [onComment])).toEqual([]);
  });
});
