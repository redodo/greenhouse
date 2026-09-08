import { describe, expect, it } from 'vitest';
import { wordDiff, applyWordDiff, emphasize } from './word-diff';
import type { LineMarks } from './word-diff';
import type { DiffLine } from './env';

// Marks rendered back onto the text: [changed] and {wrapped}. What a test
// asserts is then the same thing a reader would see emphasised.
function render(lines: string[], marks: LineMarks[]): string[] {
  return lines.map((line, i) => {
    const events: { at: number; s: string; close: boolean }[] = [];
    for (const [a, b] of marks[i].changed) events.push({ at: a, s: '[', close: false }, { at: b, s: ']', close: true });
    for (const [a, b] of marks[i].wrapped) events.push({ at: a, s: '{', close: false }, { at: b, s: '}', close: true });
    events.sort((x, y) => x.at - y.at || Number(y.close) - Number(x.close));
    let out = '';
    let pos = 0;
    for (const e of events) {
      out += line.slice(pos, e.at) + e.s;
      pos = e.at;
    }
    return out + line.slice(pos);
  });
}

function shown(dels: string[], adds: string[]): { del: string[]; add: string[] } {
  const marks = wordDiff(dels, adds);
  return { del: render(dels, marks.del), add: render(adds, marks.add) };
}

describe('wordDiff: one line against one line', () => {
  it('marks only the changed token', () => {
    const { del, add } = shown(['const x = 1;'], ['const x = 2;']);
    expect(del).toEqual(['const x = [1];']);
    expect(add).toEqual(['const x = [2];']);
  });

  it('reports a pure insertion on the add side only, as one run', () => {
    const { del, add } = shown(['foo(a)'], ['foo(a, b)']);
    expect(del).toEqual(['foo(a)']);
    expect(add).toEqual(['foo(a[, b])']);
  });

  it('marks each changed span separately when unchanged code sits between them', () => {
    const { del, add } = shown(
      ['  constructor({ maxIterations = 8, maxBytes = 1_000_000 }) {'],
      ['  constructor({ maxIterations = 32, maxBytes = 4_000_000 }) {'],
    );
    expect(del).toEqual(['  constructor({ maxIterations = [8], maxBytes = [1_000_000] }) {']);
    expect(add).toEqual(['  constructor({ maxIterations = [32], maxBytes = [4_000_000] }) {']);
  });

  it('returns nothing for identical text', () => {
    expect(wordDiff(['same'], ['same'])).toEqual({ del: [{ changed: [], wrapped: [] }], add: [{ changed: [], wrapped: [] }] });
  });

  it('skips wholly-dissimilar lines (the row wash already conveys the change)', () => {
    const { del, add } = shown(['const alpha = 1;'], ['return beta.map(q);']);
    expect(del).toEqual(['const alpha = 1;']);
    expect(add).toEqual(['return beta.map(q);']);
  });

  it('does not count shared indentation and punctuation as similarity', () => {
    // Unrelated lines that a big rewritten block happens to pair up: all they
    // share is `  if (` / the indent and the `;`.
    expect(shown(['  if (!id) {'], ['  if (hoverFrame) return;']).add).toEqual(['  if (hoverFrame) return;']);
    expect(shown(['    return null;'], ['    hoverFrame = 0;']).add).toEqual(['    hoverFrame = 0;']);
  });

  it('still marks a real edit whose shared part is mostly punctuation-free', () => {
    const { del, add } = shown(['  if (!id) {'], ['  if (!id?.word) {']);
    expect(del).toEqual(['  if (!id) {']);
    expect(add).toEqual(['  if (!id[?.word]) {']);
  });

  it('marks a punctuation-only edit when the lines hold no code at all', () => {
    expect(shown(['}'], ['};']).add).toEqual(['}[;]']);
  });

  it('marks whitespace that changed between two unchanged tokens', () => {
    expect(shown(['foo(a,b);'], ['foo(a, b);']).add).toEqual(['foo(a,[ ]b);']);
    expect(shown(['foo(a);   '], ['foo(a);']).del).toEqual(['foo(a);[   ]']);
  });

  it('never puts a range boundary inside a surrogate pair', () => {
    // 😀 and 😁 share their high surrogate, so a character-wise common prefix
    // would end between the two halves of the middle emoji — and wrapRanges
    // would then open its <span> mid-character, splitting the pair across the
    // tag into two lone surrogates the DOM renders as U+FFFD garbage. Tokens
    // are whole code points, so the range covers the whole emoji.
    const a = 'const emoji = "😀😀😀";';
    const b = 'const emoji = "😀😁😀";';
    const marks = wordDiff([a], [b]);
    expect(marks.del[0].changed).toEqual([[17, 19]]);
    expect(marks.add[0].changed).toEqual([[17, 19]]);
    expect(a.slice(17, 19)).toBe('😀');
    expect(b.slice(17, 19)).toBe('😁');
  });
});

describe('wordDiff: a block reflowed over other lines', () => {
  const ONE_LINE = '      return { prs: cached.prs, limit: cached.limit, enabled: true, error: cached.error ?? null, stale: true };';
  const MANY_LINES = [
    '      return {',
    '        prs: cached.prs,',
    '        limit: cached.limit,',
    '        enabled: true,',
    '        error: cached.error ?? null,',
    '        hasMore: !!cached.hasMore,',
    '        stale: true,',
    '      };',
  ];

  it('marks the moved text as wrapped and the new property as added', () => {
    const { del, add } = shown([ONE_LINE], MANY_LINES);
    expect(del).toEqual([
      '      return { {prs: cached.prs, limit: cached.limit, enabled: true, error: cached.error ?? null, stale: true };}',
    ]);
    expect(add).toEqual([
      '      return {',
      '        {prs: cached.prs,}',
      '        {limit: cached.limit,}',
      '        {enabled: true,}',
      '        {error: cached.error ?? null,}',
      '        [hasMore: !!cached.hasMore,]',
      '        {stale: true}[,]',
      '      {};}',
    ]);
  });

  it('reads the same reflow joined back onto one line', () => {
    const { del, add } = shown(MANY_LINES, [ONE_LINE]);
    expect(del[5]).toBe('        [hasMore: !!cached.hasMore,]');
    expect(del[1]).toBe('        {prs: cached.prs,}');
    expect(del[7]).toBe('      {};}');
    expect(add).toEqual([
      '      return { {prs: cached.prs, limit: cached.limit, enabled: true, error: cached.error ?? null, stale: true };}',
    ]);
  });

  it('leaves text on a line break both sides share out of the wrapped run', () => {
    // `a` and `c` start their lines on both sides; only `b` and `d` moved.
    const { add } = shown(['a b', 'c d'], ['a', 'b', 'c', 'd']);
    expect(add).toEqual(['a', '{b}', 'c', '{d}']);
  });

  it('does not mark a reindent as wrapped: the breaks are where they were', () => {
    const { del, add } = shown(['  foo(a);', '  bar(b);'], ['    foo(a);', '    bar(b);']);
    expect(del).toEqual(['  foo(a);', '  bar(b);']);
    expect(add).toEqual(['  [  ]foo(a);', '  [  ]bar(b);']);
  });

  it('marks a whole new line among edited ones, but not a rewritten one', () => {
    const { del, add } = shown(['x = 1', 'y = 2'], ['x = 1;', 'z = 9;', 'y = 2;']);
    expect(del).toEqual(['x = 1', 'y = 2']);
    expect(add).toEqual(['x = 1[;]', '[z = 9;]', 'y = 2[;]']);
    // The counterpart of `b = 2;` shares nothing with it: a rewrite, which the
    // row wash already conveys, so neither side of that pair is marked.
    const pair = shown(['a = compute(x, y);', 'b = 2;'], ['a = compute(x, y, z);', 'c = something.totally(different, here);']);
    expect(pair.del).toEqual(['a = compute(x, y);', 'b = 2;']);
    expect(pair.add).toEqual(['a = compute(x, y[, z]);', 'c = something.totally(different, here);']);
  });

  it('gives a wholly replaced block no emphasis at all', () => {
    const dels = [
      '// Returns the identifier under the pointer (or null) so callers share one',
      '// hit-test. Highlights the token and gives the line a pointer cursor when over',
      'export function updateTokenHighlight(',
      '  span: HTMLElement,',
      '): { word: string; start: number } | null {',
      '  const col = columnAtPoint(span, x, y);',
      '  if (!id) {',
      '    return null;',
      '  }',
    ];
    const adds = [
      '// Run `read` on the next animation frame, keeping only the most recent sample.',
      '// costs a caret hit test, a forced layout flush measured at ~2.8ms over a',
      'function sampleHover(read: () => void): void {',
      '  hoverPending = read;',
      '  if (hoverFrame) return;',
      '  hoverFrame = requestAnimationFrame(() => {',
      '    hoverFrame = 0;',
      '    run?.();',
      '  });',
      '}',
    ];
    const { del, add } = shown(dels, adds);
    expect(del).toEqual(dels);
    expect(add).toEqual(adds);
  });

  it('gives up, rather than stalls, on a huge rewrite', () => {
    const dels = Array.from({ length: 400 }, (_, i) => `old${i} = value${i} + other${i} * third${i};`);
    const adds = Array.from({ length: 400 }, (_, i) => `fresh${i} = thing${i} - another${i} / fourth${i};`);
    const started = performance.now();
    const { add } = shown(dels, adds);
    expect(performance.now() - started).toBeLessThan(500);
    expect(add).toEqual(adds);
  });
});

describe('emphasize', () => {
  it('wraps changed and wrapped ranges in their own spans, nested around each other', () => {
    const html = emphasize('a, b', { changed: [[1, 2]], wrapped: [[0, 4]] }, 'add');
    expect(html).toBe(
      '<span class="diff-word-wrapped">a<span class="diff-word-add">,</span> b</span>',
    );
  });
});

describe('applyWordDiff', () => {
  const L = (type: DiffLine['type'], text: string): DiffLine => ({
    type,
    oldNo: type === 'add' ? null : 1,
    newNo: type === 'del' ? null : 1,
    text,
  });

  it('marks only the changed chars on paired del/add lines', () => {
    const lines = [L('context', 'a'), L('del', 'const x = 1;'), L('add', 'const x = 2;')];
    const html = lines.map((l) => l.text); // stand in for already-highlighted HTML
    const out = applyWordDiff(lines, html);
    expect(out[0]).toBe('a'); // context untouched
    expect(out[1]).toBe('const x = <span class="diff-word-del">1</span>;');
    expect(out[2]).toBe('const x = <span class="diff-word-add">2</span>;');
  });

  it('marks a line broken in two as wrapped on both sides', () => {
    const lines = [L('del', 'foo(a, b);'), L('add', 'foo(a,'), L('add', '  b);')];
    const out = applyWordDiff(lines, lines.map((l) => l.text));
    expect(out).toEqual(['foo(a, <span class="diff-word-wrapped">b);</span>', 'foo(a,', '  <span class="diff-word-wrapped">b);</span>']);
  });

  it('leaves an unmatched deletion (no following addition) untouched', () => {
    const lines = [L('del', 'gone();'), L('context', 'kept();')];
    const html = lines.map((l) => l.text);
    expect(applyWordDiff(lines, html)).toEqual(['gone();', 'kept();']);
  });

  it('handles each block of a hunk on its own', () => {
    const lines = [L('del', 'a = 1;'), L('add', 'a = 2;'), L('context', 'mid();'), L('del', 'b = 3;'), L('add', 'b = 4;')];
    const out = applyWordDiff(lines, lines.map((l) => l.text));
    expect(out[1]).toBe('a = <span class="diff-word-add">2</span>;');
    expect(out[4]).toBe('b = <span class="diff-word-add">4</span>;');
  });
});
