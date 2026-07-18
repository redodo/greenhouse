import { describe, expect, it } from 'vitest';
import { wrapRanges, highlightFencedCode, parseMarkdownSegments } from './highlight';

describe('wrapRanges', () => {
  it('wraps a plaintext char range across hljs token spans', () => {
    const out = wrapRanges('<span class="hljs-keyword">const</span> x', [[0, 5]]);
    expect(out).toContain('<mark>');
    expect(out).toContain('</mark>');
  });

  it('counts an HTML entity as a single plaintext char', () => {
    // 'a<b' rendered is 'a&lt;b'; range [1,2] must wrap just the '<'
    expect(wrapRanges('a&lt;b', [[1, 2]])).toBe('a<mark>&lt;</mark>b');
  });

  it('supports a classed element tag (word-diff)', () => {
    expect(wrapRanges('abc', [[0, 1]], { tag: 'span', className: 'diff-word-add' })).toBe(
      '<span class="diff-word-add">a</span>bc',
    );
  });
});

describe('highlightFencedCode', () => {
  it('emits hljs token spans for a known language', () => {
    expect(highlightFencedCode('const x = 1;', 'typescript')).toContain('hljs-keyword');
  });

  it('escapes and stays safe when the language is unknown', () => {
    const out = highlightFencedCode('<script>alert(1)</script>', 'not-a-lang');
    expect(out).toContain('&lt;script&gt;');
    expect(out).not.toContain('<script>');
  });
});

describe('parseMarkdownSegments', () => {
  it('splits fenced code from surrounding prose in order', () => {
    const segs = parseMarkdownSegments('doc\n```ts\nconst x = 1\n```\nmore');
    expect(segs.map((s) => s.kind)).toEqual(['text', 'code', 'text']);
    expect(segs[1]).toMatchObject({ kind: 'code', text: 'const x = 1' });
  });

  it('returns a single text segment when there is no fence', () => {
    const segs = parseMarkdownSegments('just prose');
    expect(segs).toEqual([{ kind: 'text', text: 'just prose' }]);
  });
});
