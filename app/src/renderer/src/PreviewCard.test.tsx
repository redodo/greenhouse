// Which conversation message a turn's live previews hang off. A demo served to
// illustrate a question was once being dropped on the floor: only a submission
// claimed its turn's previews, so ending the turn with ask_human left the human
// reading the question with no sign the demo existed.
//
// This used to also cover widgets, which no longer need it: a widget is a
// reference in a message's own body now (design/widget-attachment-spike.md), so
// it arrives with the message rather than being matched to it by turn.
import { describe, expect, it } from 'vitest';
import { carriesDemos } from './RequestDetail';
import { makeMessage } from './test-fixtures';

describe('carriesDemos (which message a turn’s demos attach to)', () => {
  it('claims them for both ways an agent ends a work turn', () => {
    expect(carriesDemos(makeMessage({ kind: 'submission', turn_id: 'tn1' }))).toBe(true);
    expect(carriesDemos(makeMessage({ kind: 'questions', turn_id: 'tn1' }))).toBe(true);
  });

  it('claims nothing for a message with no turn, or one that never ended a turn', () => {
    expect(carriesDemos(makeMessage({ kind: 'submission', turn_id: null }))).toBe(false);
    expect(carriesDemos(makeMessage({ kind: 'request', author: 'human', turn_id: null }))).toBe(false);
    expect(carriesDemos(makeMessage({ kind: 'commits', turn_id: 'tn1' }))).toBe(false);
  });
});
