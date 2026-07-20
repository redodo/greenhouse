import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { identifierAt, ensureResolvable, LspSheet, type LspTarget } from './lsp-peek';
import type { LspResult } from './env';

describe('identifierAt', () => {
  const text = '  const fooBar = makeThing(x);';
  it('extracts the identifier under a column, with its start', () => {
    // column inside "fooBar" (starts at index 8)
    expect(identifierAt(text, 10)).toEqual({ word: 'fooBar', start: 8 });
  });
  it('resolves on the trailing edge of a word', () => {
    // column just past "makeThing" lands via the char-to-the-left fallback
    const start = text.indexOf('makeThing');
    expect(identifierAt(text, start + 'makeThing'.length)).toEqual({ word: 'makeThing', start });
  });
  it('returns null off any identifier (whitespace/punctuation)', () => {
    expect(identifierAt(text, 0)).toBeNull(); // leading space
    expect(identifierAt('a + b', 2)).toBeNull(); // the '+'
  });
  it('ignores pure numbers', () => {
    expect(identifierAt('const n = 42;', 10)).toBeNull();
  });
});

function installApi(overrides: Record<string, unknown> = {}) {
  const api = {
    lspQuery: vi.fn(),
    readTaskFile: vi.fn().mockResolvedValue({ path: 'x', totalLines: 0 }),
    ...overrides,
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

const target: LspTarget = {
  file: 'src/foo.ts',
  word: 'Widget',
  line: 12,
  character: 9, // 'Widget' starts at column 9 in lineText below
  lineText: 'const w: Widget = load()',
};

// The gating decision behind the hover highlight (review asked that only
// tokens the server actually resolves get the "click me" affordance) — tested
// directly rather than by simulating mousemove + real caret/layout APIs, which
// jsdom doesn't implement.
describe('ensureResolvable', () => {
  const source = { kind: 'task' as const, taskId: 't1' };
  const empty: LspResult = { supported: true, locations: [] };

  it('resolves true when the server finds a definition or a reference', async () => {
    const api = installApi();
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> =>
      Promise.resolve(
        p.kind === 'definition'
          ? { supported: true, kind: 'definition', locations: [{ path: 'src/foo.ts', line: 3, character: 5, preview: '' }] }
          : empty,
      ),
    );
    await expect(ensureResolvable(source, 'src/a.ts', 1, 0)).resolves.toBe(true);
  });

  it('resolves false for a keyword-shaped token with no definition or references', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue(empty);
    await expect(ensureResolvable(source, 'src/b.ts', 1, 0)).resolves.toBe(false);
  });

  it('resolves false (not an error) when the language is unsupported', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue({ supported: false, reason: 'no language server for ruby' } as LspResult);
    await expect(ensureResolvable(source, 'src/c.rb', 1, 0)).resolves.toBe(false);
  });

  it('caches by (source, file, line, character): a second lookup of the same token refires nothing', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue({
      supported: true,
      kind: 'definition',
      locations: [{ path: 'src/foo.ts', line: 3, character: 5, preview: '' }],
    });
    await ensureResolvable(source, 'src/d.ts', 1, 0);
    const callsAfterFirst = api.lspQuery.mock.calls.length;
    await ensureResolvable(source, 'src/d.ts', 1, 0);
    expect(api.lspQuery.mock.calls.length).toBe(callsAfterFirst);
  });

  it('dedupes concurrent lookups of the same token into one pair of requests', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue(empty);
    const [a, b] = await Promise.all([
      ensureResolvable(source, 'src/e.ts', 1, 0),
      ensureResolvable(source, 'src/e.ts', 1, 0),
    ]);
    expect(a).toBe(false);
    expect(b).toBe(false);
    // One `definition` + one `references` request total, not two of each.
    expect(api.lspQuery.mock.calls.length).toBe(2);
  });

  it('queries a different token independently (no cross-token cache collision)', async () => {
    const api = installApi();
    api.lspQuery.mockImplementation((_t: string, p: { kind: string; character: number }): Promise<LspResult> =>
      Promise.resolve(
        p.character === 0 && p.kind === 'definition'
          ? { supported: true, kind: 'definition', locations: [{ path: 'src/foo.ts', line: 3, character: 5, preview: '' }] }
          : empty,
      ),
    );
    await expect(ensureResolvable(source, 'src/f.ts', 1, 0)).resolves.toBe(true);
    await expect(ensureResolvable(source, 'src/f.ts', 1, 4)).resolves.toBe(false);
  });
});

describe('LspSheet', () => {
  it('renders hover type + definition + references from the language server', async () => {
    const api = installApi();
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> => {
      if (p.kind === 'hover') return Promise.resolve({ supported: true, kind: 'hover', hover: 'type Widget = { id: string }' });
      if (p.kind === 'definition')
        return Promise.resolve({ supported: true, kind: 'definition', locations: [{ path: 'src/foo.ts', line: 3, character: 5, preview: 'export type Widget = {' }] });
      return Promise.resolve({
        supported: true,
        kind: 'references',
        locations: [
          { path: 'src/foo.ts', line: 12, character: 6, preview: 'const w: Widget = load()' },
          { path: 'src/bar.ts', line: 40, character: 2, preview: 'function use(w: Widget) {' },
        ],
      });
    });

    render(<LspSheet source={{ kind: 'task', taskId: 't1' }} target={target} onClose={() => {}} />);

    expect(await screen.findByText('type Widget = { id: string }')).toBeTruthy();
    expect(screen.getByText('Definition')).toBeTruthy();
    // References count reflected in the section title
    expect(screen.getByText('References (2)')).toBeTruthy();
    expect(screen.getByText('src/bar.ts')).toBeTruthy();
    expect(screen.getByText(':40')).toBeTruthy();
  });

  it('parses a fenced markdown code block instead of showing raw ``` fences', async () => {
    const api = installApi();
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> => {
      if (p.kind === 'hover') {
        return Promise.resolve({
          supported: true,
          kind: 'hover',
          hover: '```typescript\nfunction needsAttention(t: Task): boolean\n```',
        });
      }
      return Promise.resolve({ supported: true, kind: p.kind as 'definition', locations: [] });
    });
    render(<LspSheet source={{ kind: 'task', taskId: 't1' }} target={target} onClose={() => {}} />);
    const code = await waitFor(() => {
      const el = document.querySelector('.lsp-hover-code');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(code.textContent).toBe('function needsAttention(t: Task): boolean');
    // The raw fence markers must not leak into the rendered text.
    expect(document.body.textContent).not.toContain('```');
  });

  it('shows the reason when no language server is configured', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue({ supported: false, reason: 'no language server for ruby' } as LspResult);
    render(<LspSheet source={{ kind: 'task', taskId: 't1' }} target={{ ...target, file: 'x.rb' }} onClose={() => {}} />);
    expect(await screen.findByText('no language server for ruby')).toBeTruthy();
  });

  it('expands a reference to peek its surrounding code from the clone', async () => {
    // Path-aware so the origin snippet's read (of target.file) doesn't collide
    // with the reference's read of src/bar.ts.
    const api = installApi({
      readTaskFile: vi.fn().mockImplementation((_t: string, path: string, from: number) =>
        path === 'src/bar.ts'
          ? Promise.resolve({ path, fromLine: 38, lines: ['a', 'b', 'function use(w: Widget) {', 'd', 'e'], totalLines: 100 })
          : Promise.resolve({ path, fromLine: from, lines: ['x1', 'x2', 'x3', 'x4', 'x5'], totalLines: 100 }),
      ),
    });
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> => {
      if (p.kind === 'references')
        return Promise.resolve({ supported: true, kind: 'references', locations: [{ path: 'src/bar.ts', line: 40, character: 2, preview: 'function use(w: Widget) {' }] });
      return Promise.resolve({ supported: true, kind: p.kind as 'hover', hover: null, locations: [] });
    });
    render(<LspSheet source={{ kind: 'task', taskId: 't1' }} target={target} onClose={() => {}} />);
    const row = await screen.findByText('src/bar.ts');
    await userEvent.click(row);
    await waitFor(() => expect(api.readTaskFile).toHaveBeenCalledWith('t1', 'src/bar.ts', 38, 5));
    // The hit line is rendered in the snippet via the shared CodeView (its code
    // cell is `.linetext`; syntax-highlighted, so text is split across hljs spans
    // — match on the container's textContent).
    await waitFor(() => {
      const hit = Array.from(document.querySelectorAll('.linetext')).find(
        (el) => el.textContent === 'function use(w: Widget) {',
      );
      expect(hit).toBeTruthy();
    });
  });

  it('expands a snippet to reveal more surrounding context', async () => {
    const api = installApi({
      readTaskFile: vi.fn().mockImplementation((_t: string, path: string, from: number, count: number) =>
        Promise.resolve({
          path,
          fromLine: from,
          lines: Array.from({ length: count }, (_v, i) => `line${from + i}`),
          totalLines: 100,
        }),
      ),
    });
    api.lspQuery.mockResolvedValue({ supported: true, kind: 'hover', hover: null, locations: [] } as LspResult);
    render(<LspSheet source={{ kind: 'task', taskId: 't1' }} target={target} onClose={() => {}} />);
    // The origin snippet reads its initial 5-line window (2 either side of line 12).
    await waitFor(() => expect(api.readTaskFile).toHaveBeenCalledWith('t1', 'src/foo.ts', 10, 5));
    const up = await waitFor(() => {
      const el = document.querySelector('.lsp-snippet-expand[title="Expand up"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    await userEvent.click(up);
    // Expanding up reveals a chunk above, clamped so it stops at line 1: the
    // window started at 10, so 9 lines (1..9) are read.
    await waitFor(() => expect(api.readTaskFile).toHaveBeenCalledWith('t1', 'src/foo.ts', 1, 9));
  });

  it('clicks an identifier inside a snippet to push a deeper peek onto the stack', async () => {
    const api = installApi();
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> =>
      Promise.resolve({ supported: true, kind: p.kind as 'hover', hover: null, locations: [] }),
    );
    // A file with no known language keeps the snippet's text nodes un-fragmented
    // (no hljs sub-spans), so the stubbed caret lands in a single predictable node.
    const t: LspTarget = { file: 'src/foo.txt', word: 'Widget', line: 12, character: 9, lineText: 'const w: Widget = load()' };
    render(<LspSheet source={{ kind: 'task', taskId: 't1' }} target={t} onClose={() => {}} />);
    const outer = await waitFor(() => {
      const el = Array.from(document.querySelectorAll('.linetext')).find(
        (e) => e.textContent === 'const w: Widget = load()',
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(document.querySelectorAll('.lsp-sheet').length).toBe(1);

    // jsdom has no caretRangeFromPoint; stub it to place the caret just before
    // 'load' (column 18). CodeView marks the token via wrapRanges, so the line's
    // `.linetext` is [text "const w: ", <mark>Widget</mark>, text " = load()"];
    // the caret lands in that trailing text node at offset 3 (after ' = ').
    const post = outer.lastChild as Text; // the " = load()" text node after the <mark>
    const range = document.createRange();
    range.setStart(post, 3);
    range.collapse(true);
    (document as unknown as { caretRangeFromPoint: () => Range }).caretRangeFromPoint = () => range;

    // fireEvent (not userEvent) so no synthetic hover fires first — the hover
    // path measures layout via Range.getBoundingClientRect, which jsdom lacks.
    fireEvent.click(outer);

    // A second sheet is pushed for the clicked identifier, and a back control
    // appears now that the stack is deeper than one.
    await waitFor(() => expect(document.querySelectorAll('.lsp-sheet').length).toBe(2));
    const syms = Array.from(document.querySelectorAll('.lsp-sheet-sym')).map((e) => e.textContent);
    expect(syms).toContain('load');
    expect(document.querySelector('.lsp-sheet-back')).toBeTruthy();
  });
});
