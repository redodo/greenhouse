import { describe, expect, it } from 'vitest';
import { changedRanges, applyWordDiff } from './word-diff';
import type { DiffLine } from './env';

describe('changedRanges (intra-line word diff)', () => {
  it('trims the common prefix and suffix down to the changed span', () => {
    const { del, add } = changedRanges('const x = 1;', 'const x = 2;');
    expect(del).toEqual([[10, 11]]); // the "1"
    expect(add).toEqual([[10, 11]]); // the "2"
  });

  it('reports a pure insertion as an add range with no del range', () => {
    const { del, add } = changedRanges('foo(a)', 'foo(a, b)');
    expect(del).toEqual([]);
    expect(add).toEqual([[5, 8]]); // ", b"
  });

  it('returns nothing for identical text', () => {
    expect(changedRanges('same', 'same')).toEqual({ del: [], add: [] });
  });

  it('skips wholly-dissimilar lines (the row wash already conveys the change)', () => {
    expect(changedRanges('const alpha = 1;', 'return beta.map(q);')).toEqual({ del: [], add: [] });
  });

  it('does not count shared indentation and punctuation as similarity', () => {
    // Unrelated lines that a big rewritten block happens to pair up: all they
    // share is `  if (` / the indent and the `;`.
    expect(changedRanges('  if (!id) {', '  if (hoverFrame) return;')).toEqual({ del: [], add: [] });
    expect(changedRanges('    return null;', '    hoverFrame = 0;')).toEqual({ del: [], add: [] });
  });

  it('still marks a real edit whose shared part is mostly punctuation-free', () => {
    const { del, add } = changedRanges('  if (!id) {', '  if (!id?.word) {');
    expect(del).toEqual([]);
    expect(add).toEqual([[9, 15]]); // "?.word"
  });

  it('never puts a range boundary inside a surrogate pair', () => {
    // 😀 and 😁 share their high surrogate, so the naive common prefix ends
    // between the two halves of the middle emoji — and wrapRanges would then
    // open its <span> mid-character, splitting the pair across the tag into
    // two lone surrogates the DOM renders as U+FFFD garbage. The range must
    // cover the whole code point instead.
    const a = 'const emoji = "😀😀😀";';
    const b = 'const emoji = "😀😁😀";';
    const { del, add } = changedRanges(a, b);
    expect(del).toEqual([[17, 19]]);
    expect(add).toEqual([[17, 19]]);
    expect(a.slice(17, 19)).toBe('😀');
    expect(b.slice(17, 19)).toBe('😁');
  });
});

describe('applyWordDiff', () => {
  const L = (type: DiffLine['type'], text: string): DiffLine => ({
    type,
    oldNo: type === 'add' ? null : 1,
    newNo: type === 'del' ? null : 1,
    text,
  });

  it('marks only the changed chars on positionally-paired del/add lines', () => {
    const lines = [L('context', 'a'), L('del', 'const x = 1;'), L('add', 'const x = 2;')];
    const html = lines.map((l) => l.text); // stand in for already-highlighted HTML
    const out = applyWordDiff(lines, html);
    expect(out[0]).toBe('a'); // context untouched
    expect(out[1]).toBe('const x = <span class="diff-word-del">1</span>;');
    expect(out[2]).toBe('const x = <span class="diff-word-add">2</span>;');
  });

  it('leaves an unmatched deletion (no following addition) untouched', () => {
    const lines = [L('del', 'gone();'), L('context', 'kept();')];
    const html = lines.map((l) => l.text);
    expect(applyWordDiff(lines, html)).toEqual(['gone();', 'kept();']);
  });
});
