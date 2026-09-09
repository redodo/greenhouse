import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  codeGestures,
  identifierAt,
  identifierStarts,
  ensureResolvable,
  hideTokenHighlight,
  noteTreeHead,
  warmResolvable,
  HOVER_RESOLVE_DEBOUNCE_MS,
  type LspTarget,
} from './lsp-peek';
import SheetStack from './sheet-stack';
import { renderSheetMarkdown } from './markdown';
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
  it('keeps the hyphen a boundary in JS/TS, where it is an operator', () => {
    expect(identifierAt('const d = a-b;', 11)).toEqual({ word: 'a', start: 10 });
    expect(identifierAt('const d = a-b;', 12)).toEqual({ word: 'b', start: 12 });
  });

  // A CSS name is one hyphenated word, so the scan must swallow the hyphen —
  // and a custom property its leading `--` — or the highlight covers half the
  // token and the sheet titles half the symbol.
  describe('in a CSS-ish file', () => {
    const css = 'app/src/renderer/src/styles.css';
    it('spans a hyphenated name from anywhere inside it', () => {
      const rule = '.rail-avatar {';
      expect(identifierAt(rule, 3, css)).toEqual({ word: 'rail-avatar', start: 1 });
      expect(identifierAt(rule, 8, css)).toEqual({ word: 'rail-avatar', start: 1 });
      expect(identifierAt(rule, 12, css)).toEqual({ word: 'rail-avatar', start: 1 });
    });
    it('includes a custom property’s leading --', () => {
      const decl = '  color: var(--text);';
      expect(identifierAt(decl, 15, css)).toEqual({ word: '--text', start: 13 });
      expect(identifierAt(decl, 13, css)).toEqual({ word: '--text', start: 13 });
      expect(identifierAt('  --text-dim: #888;', 4, css)).toEqual({ word: '--text-dim', start: 2 });
    });
    it('still ignores numbers, minus signs and negative lengths', () => {
      expect(identifierAt('  width: calc(100% - 1px);', 19, css)).toBeNull(); // the ' - '
      expect(identifierAt('  z-index: -1;', 12, css)).toBeNull(); // '-1'
      expect(identifierAt('  z-index: -1;', 4, css)).toEqual({ word: 'z-index', start: 2 });
    });
    it('applies to scss and less too', () => {
      expect(identifierAt('.rail-avatar {', 8, 'a/b.scss')).toEqual({ word: 'rail-avatar', start: 1 });
      expect(identifierAt('.rail-avatar {', 8, 'a/b.less')).toEqual({ word: 'rail-avatar', start: 1 });
    });
  });

  // Markup spells names the same way — custom elements, hyphenated attributes,
  // SVG's presentation attributes.
  describe('in a markup file', () => {
    it('spans a custom element and a hyphenated attribute in html/vue', () => {
      const tag = '<my-element data-task-id="7">';
      expect(identifierAt(tag, 4, 'src/index.html')).toEqual({ word: 'my-element', start: 1 });
      expect(identifierAt(tag, 17, 'src/App.vue')).toEqual({ word: 'data-task-id', start: 12 });
    });
    it('spans an svg presentation attribute', () => {
      const el = '<path stroke-width="1.5" />';
      expect(identifierAt(el, 9, 'design/flow.svg')).toEqual({ word: 'stroke-width', start: 6 });
      // …and .svg now resolves to a language at all, which is what turns the
      // hyphen-aware class on for it (see langFor).
      expect(identifierAt(el, 9, 'design/flow.unknownext')).toEqual({ word: 'stroke', start: 6 });
    });
  });
});

// Generic in `overrides` so a test that stubs an extra api method (getTask,
// createDraft, …) gets it back typed rather than having to cast at the use
// site.
function installApi<T extends Record<string, unknown>>(overrides: T = {} as T) {
  const api = {
    lspQuery: vi.fn(),
    readSourceFile: vi.fn().mockResolvedValue({ path: 'x', totalLines: 0 }),
    searchSource: vi.fn().mockResolvedValue({ results: [], fileMatches: [], truncated: false }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    ...overrides,
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

const target: LspTarget = {
  file: 'src/foo.ts',
  word: 'Widget',
  line: 12,
  character: 9, // 'Widget' starts at column 9 of that line
};

// The gating decision behind the hover highlight (review asked that only
// tokens the server actually resolves get the "click me" affordance) — tested
// directly rather than by simulating mousemove + real caret/layout APIs, which
// jsdom doesn't implement.
describe('ensureResolvable', () => {
  const source = { kind: 'task' as const, taskId: 't1' };
  const empty: LspResult = { status: 'ok', kind: 'definition', locations: [] };

  it('resolves true when the server finds a definition or a reference', async () => {
    const api = installApi();
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> =>
      Promise.resolve(
        p.kind === 'definition'
          ? { status: 'ok', kind: 'definition', locations: [{ path: 'src/foo.ts', line: 3, character: 5, preview: '' }] }
          : empty,
      ),
    );
    await expect(ensureResolvable(source, 'src/a.ts', 1, 0)).resolves.toBe(true);
  });

  it('resolves true when the definition is only explained, not located', async () => {
    // "the server can't resolve this import" is worth opening the peek for —
    // withholding the affordance would read as "unknown identifier".
    const api = installApi();
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> =>
      Promise.resolve(
        p.kind === 'definition'
          ? { status: 'ok', kind: 'definition', locations: [], note: "The language server can't resolve this import: Cannot find module 'react'." }
          : empty,
      ),
    );
    await expect(ensureResolvable(source, 'src/dep.ts', 1, 0)).resolves.toBe(true);
  });

  it('resolves false for a keyword-shaped token with no definition or references', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue(empty);
    await expect(ensureResolvable(source, 'src/b.ts', 1, 0)).resolves.toBe(false);
  });

  it('resolves false (not an error) when the language is unsupported', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue({ status: 'no-server', ext: '.rb' } as LspResult);
    await expect(ensureResolvable(source, 'src/c.rb', 1, 0)).resolves.toBe(false);
  });

  it('caches by (source, file, line, character): a second lookup of the same token refires nothing', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue({
      status: 'ok',
      kind: 'definition',
      locations: [{ path: 'src/foo.ts', line: 3, character: 5, preview: '' }],
    } as LspResult);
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

  // `no-server` is decided from the extension alone, before anything launches
  // (orchestrator/src/lsp.ts `query`), so it is the one answer that generalises
  // from one position to every position in every file of that type. Asking per
  // position instead is what made a Markdown diff cost 3000 round trips it could
  // never learn anything from. See design/review-pointer-perf.md.
  // The no-server memo is keyed by (tree, extension) and, like resolvableCache
  // beside it, lives for the session, so each of these takes its own taskId
  // rather than depending on running before the others.
  it('asks once per extension for a language with no server, not once per position', async () => {
    const api = installApi();
    const src = { kind: 'task' as const, taskId: 'no-server-1' };
    api.lspQuery.mockResolvedValue({ status: 'no-server', ext: '.md' } as LspResult);
    await expect(ensureResolvable(src, 'docs/a.md', 1, 0)).resolves.toBe(false);
    const afterFirst = api.lspQuery.mock.calls.length;
    expect(afterFirst).toBe(2); // one definition + one references
    // A different position, a different line, and a different .md file entirely.
    await expect(ensureResolvable(src, 'docs/a.md', 1, 7)).resolves.toBe(false);
    await expect(ensureResolvable(src, 'docs/a.md', 40, 2)).resolves.toBe(false);
    await expect(ensureResolvable(src, 'design/b.md', 3, 0)).resolves.toBe(false);
    expect(api.lspQuery.mock.calls.length).toBe(afterFirst);
  });

  it('keeps a served extension unaffected by another one having no server', async () => {
    const api = installApi();
    const src = { kind: 'task' as const, taskId: 'no-server-2' };
    api.lspQuery.mockImplementation((_t: string, p: { kind: string; file: string }): Promise<LspResult> =>
      Promise.resolve(
        p.file.endsWith('.md')
          ? ({ status: 'no-server', ext: '.md' } as LspResult)
          : ({
              status: 'ok',
              kind: p.kind,
              locations: [{ path: 'src/foo.ts', line: 3, character: 5, preview: '' }],
            } as LspResult),
      ),
    );
    await expect(ensureResolvable(src, 'docs/c.md', 1, 0)).resolves.toBe(false);
    await expect(ensureResolvable(src, 'src/served.ts', 1, 0)).resolves.toBe(true);
  });

  it('warms nothing for a file whose type already answered no-server', async () => {
    const api = installApi();
    const src = { kind: 'task' as const, taskId: 'no-server-3' };
    api.lspQuery.mockResolvedValue({ status: 'no-server', ext: '.md' } as LspResult);
    await ensureResolvable(src, 'docs/seed.md', 1, 0);
    const afterSeed = api.lspQuery.mock.calls.length;
    const cancel = warmResolvable(src, 'docs/other.md', [
      { line: 1, text: 'a paragraph of prose with several identifier shaped words' },
      { line: 2, text: 'and another one just like it right here' },
    ]);
    await new Promise((r) => setTimeout(r, 20));
    expect(api.lspQuery.mock.calls.length).toBe(afterSeed);
    cancel();
  });

  it('queries a different token independently (no cross-token cache collision)', async () => {
    const api = installApi();
    api.lspQuery.mockImplementation((_t: string, p: { kind: string; character: number }): Promise<LspResult> =>
      Promise.resolve(
        p.character === 0 && p.kind === 'definition'
          ? { status: 'ok', kind: 'definition', locations: [{ path: 'src/foo.ts', line: 3, character: 5, preview: '' }] }
          : empty,
      ),
    );
    await expect(ensureResolvable(source, 'src/f.ts', 1, 0)).resolves.toBe(true);
    await expect(ensureResolvable(source, 'src/f.ts', 1, 4)).resolves.toBe(false);
  });

  it('does not cache a failed lookup as "not resolvable"; the next hover asks again', async () => {
    // An `error` is a lookup that failed (a dying server, a container start
    // that timed out), not a verdict on the token. Caching it as false withheld
    // the hover affordance from every token the failed launch was asked about,
    // for the rest of the session, even after the server recovered.
    const api = installApi();
    const src = { kind: 'task' as const, taskId: 'transient-1' };
    api.lspQuery.mockResolvedValue({ status: 'error', reason: 'language server exited (code 137)' } as LspResult);
    await expect(ensureResolvable(src, 'src/t.ts', 1, 0)).resolves.toBe(false);
    const afterFailure = api.lspQuery.mock.calls.length;
    // The server is back. The same token must be asked about again, and resolve.
    api.lspQuery.mockResolvedValue({
      status: 'ok',
      kind: 'definition',
      locations: [{ path: 'src/foo.ts', line: 3, character: 5, preview: '' }],
    } as LspResult);
    await expect(ensureResolvable(src, 'src/t.ts', 1, 0)).resolves.toBe(true);
    expect(api.lspQuery.mock.calls.length).toBe(afterFailure + 2);
    // …and the recovered verdict IS cached, as usual.
    await ensureResolvable(src, 'src/t.ts', 1, 0);
    expect(api.lspQuery.mock.calls.length).toBe(afterFailure + 2);
  });

  it('a moved head invalidates the tree’s cached verdicts; a mere reopen keeps them', async () => {
    // A task's tree key is `task:<id>` however far its head advances, but every
    // cached verdict names a (line, character) in the tree it was asked about.
    // ReviewView reports each load's head via noteTreeHead: same head → cache
    // kept (closing and reopening the review stays instant), new head → the
    // tree's verdicts are invalidated and re-asked against the new checkout.
    const api = installApi();
    const src = { kind: 'task' as const, taskId: 'head-1' };
    api.lspQuery.mockResolvedValue({
      status: 'ok',
      kind: 'definition',
      locations: [{ path: 'src/foo.ts', line: 3, character: 5, preview: '' }],
    } as LspResult);
    noteTreeHead('task:head-1', 'aaa111');
    await expect(ensureResolvable(src, 'src/h.ts', 1, 0)).resolves.toBe(true);
    const afterFirst = api.lspQuery.mock.calls.length;
    noteTreeHead('task:head-1', 'aaa111'); // the review was closed and reopened
    await ensureResolvable(src, 'src/h.ts', 1, 0);
    expect(api.lspQuery.mock.calls.length).toBe(afterFirst);
    noteTreeHead('task:head-1', 'bbb222'); // the agent landed more commits
    await ensureResolvable(src, 'src/h.ts', 1, 0);
    expect(api.lspQuery.mock.calls.length).toBe(afterFirst + 2);
  });
});

describe('identifierStarts', () => {
  it('returns the start column of each identifier, skipping punctuation and pure numbers', () => {
    expect(identifierStarts('const fooBar = makeThing(x);')).toEqual([0, 6, 15, 25]);
    expect(identifierStarts('  a = 42 + b0')).toEqual([2, 11]); // '42' is a pure number, skipped
    expect(identifierStarts('   ')).toEqual([]);
  });
  it('warms one position per hyphenated name in a CSS file, not one per part', () => {
    const line = '  border: 1px solid var(--rail-line);';
    expect(identifierStarts(line, 'src/styles.css')).toEqual([
      line.indexOf('border'),
      line.indexOf('1px'),
      line.indexOf('solid'),
      line.indexOf('var'),
      line.indexOf('--rail-line'),
    ]);
    // Same line read as JS: the hyphens split the custom property up.
    expect(identifierStarts(line, 'src/a.ts')).toEqual([
      line.indexOf('border'),
      line.indexOf('1px'),
      line.indexOf('solid'),
      line.indexOf('var'),
      line.indexOf('rail'),
      line.indexOf('line'),
    ]);
  });
});

// The prefetch the review asked for: check every token when the file/diff loads
// so the highlight is ready by hover time rather than gated behind the debounce
// + round trip. Verified at the resolvable-cache layer (where the latency
// lives), not via real mousemove/caret APIs jsdom lacks.
describe('warmResolvable', () => {
  const empty: LspResult = { status: 'ok', kind: 'definition', locations: [] };

  it('prefetches every identifier so a later hover fires no new queries', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue(empty);
    const src = { kind: 'task' as const, taskId: 'warm-t' };
    // 'const'(0) 'foo'(6) 'bar'(12) → 3 positions × (definition + references) = 6 queries.
    const cancel = warmResolvable(src, 'src/warm-a.ts', [{ line: 5, text: 'const foo = bar;' }]);
    await waitFor(() => expect(api.lspQuery).toHaveBeenCalledTimes(6));
    const afterWarm = api.lspQuery.mock.calls.length;
    // Hovering (== ensureResolvable) any warmed token now resolves from cache.
    await expect(ensureResolvable(src, 'src/warm-a.ts', 5, 6)).resolves.toBe(false);
    expect(api.lspQuery.mock.calls.length).toBe(afterWarm);
    cancel();
  });

  it('caps a single call and skips positions already cached', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue(empty);
    const src = { kind: 'task' as const, taskId: 'warm-c' };
    // Pre-cache one position via a normal lookup; warming must not re-fetch it.
    await ensureResolvable(src, 'src/warm-b.ts', 1, 0); // 'a' at col 0
    const afterSeed = api.lspQuery.mock.calls.length;
    const cancel = warmResolvable(src, 'src/warm-b.ts', [{ line: 1, text: 'a = b' }]);
    // Only 'b' (col 4) is new → one more position, two more queries.
    await waitFor(() => expect(api.lspQuery).toHaveBeenCalledTimes(afterSeed + 2));
    cancel();
  });

  it('warmed tokens resolve instantly — measured cold-hover vs warm-hover latency', async () => {
    const api = installApi();
    const RTT = 30; // simulated server round-trip (real LSP RTT is unknowable headless)
    api.lspQuery.mockImplementation((): Promise<LspResult> => new Promise((r) => setTimeout(() => r(empty), RTT)));
    const src = { kind: 'task' as const, taskId: 'warm-m' };
    const file = 'src/warm-m.ts';

    // Cold: a never-seen token pays the definition+references round trip (fired
    // in parallel, ~one RTT), and in the hover path the debounce sits in front.
    const t0 = performance.now();
    await ensureResolvable(src, file, 1, 0);
    const coldLookupMs = performance.now() - t0;
    const coldHoverMs = HOVER_RESOLVE_DEBOUNCE_MS + coldLookupMs;

    // Warm a different line up front, then measure a hover on one of its tokens.
    const cancel = warmResolvable(src, file, [{ line: 2, text: 'const foo = bar;' }]);
    await waitFor(() => expect(api.lspQuery).toHaveBeenCalledTimes(2 + 6)); // 2 cold + 6 warm
    const callsBefore = api.lspQuery.mock.calls.length;
    const t1 = performance.now();
    await ensureResolvable(src, file, 2, 6); // 'foo', already warmed
    const warmHoverMs = performance.now() - t1;

    // eslint-disable-next-line no-console
    console.log(
      `[lsp-prefetch] cold first-hover ≈ ${coldHoverMs.toFixed(1)}ms ` +
        `(debounce ${HOVER_RESOLVE_DEBOUNCE_MS} + lookup ${coldLookupMs.toFixed(1)}) → ` +
        `warm hover ${warmHoverMs.toFixed(2)}ms, ${api.lspQuery.mock.calls.length - callsBefore} extra queries`,
    );

    expect(api.lspQuery.mock.calls.length).toBe(callsBefore); // no new round trip on a warmed hover
    expect(warmHoverMs).toBeLessThan(coldLookupMs); // instant vs a full round trip
    cancel();
  });
});

describe('peek sheet', () => {
  it('renders definition and references, filtering the definition out of the references', async () => {
    const api = installApi();
    // `includeDeclaration` means the server returns the declaration in BOTH
    // lists; the sheet must show it once, under Definition.
    const def = { path: 'src/foo.ts', line: 3, character: 5, preview: 'export type Widget = {' };
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> =>
      Promise.resolve(
        p.kind === 'definition'
          ? { status: 'ok', kind: 'definition', locations: [def] }
          : {
              status: 'ok',
              kind: 'references',
              locations: [
                def,
                { path: 'src/foo.ts', line: 12, character: 9, preview: 'const w: Widget = load()' },
                { path: 'src/bar.ts', line: 40, character: 2, preview: 'function use(w: Widget) {' },
              ],
            },
      ),
    );

    render(<SheetStack
        initial={{ kind: 'peek', target: target, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);

    expect(await screen.findByText('Definition')).toBeTruthy();
    // 3 references came back, one of them the declaration → 2 shown.
    expect(screen.getByText('References (2)')).toBeTruthy();
    expect(screen.getByText('src/bar.ts')).toBeTruthy();
    expect(screen.getByText(':40')).toBeTruthy();
    // The clicked position (src/foo.ts:12) is marked, and only it.
    const current = document.querySelectorAll('.lsp-loc.current');
    expect(current.length).toBe(1);
    expect(current[0].textContent).toContain(':12');
    expect(current[0].textContent).toContain('clicked');
    // No type/hover block, and no separate "where you clicked" snippet above it.
    expect(api.lspQuery.mock.calls.every((c) => c[1].kind !== 'hover')).toBe(true);
    expect(document.querySelector('.lsp-hover')).toBeNull();
    expect(document.querySelector('.lsp-origin')).toBeNull();
    // …the clicked spot is instead named in the header.
    expect(document.querySelector('.sheet-loc')?.textContent).toBe('src/foo.ts:12');
  });

  it('marks the clicked row in the definition list when the click was on the declaration itself', async () => {
    const api = installApi();
    const def = { path: 'src/foo.ts', line: 12, character: 9, preview: 'export type Widget = {' };
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> =>
      Promise.resolve({ status: 'ok', kind: p.kind as 'definition', locations: [def] }),
    );
    render(<SheetStack
        initial={{ kind: 'peek', target: target, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);
    // The definition is the clicked line, so it's marked there and the
    // references section is left with nothing to repeat.
    await waitFor(() => expect(document.querySelectorAll('.lsp-loc.current').length).toBe(1));
    expect(document.querySelector('.lsp-loc.current')?.textContent).toContain('src/foo.ts');
    expect(screen.getByText('No other references found')).toBeTruthy();
  });

  it('marks the referenced token on an indented hit line in the expanded snippet', async () => {
    // The server's `character` counts the real line; the one-line preview
    // sent beside it is whitespace-trimmed. The mark used to be scanned out of the
    // preview at the untrimmed column, shifted by exactly the indentation, so
    // on any indented hit line it either vanished or named the wrong span. It
    // is now scanned out of the line as the snippet actually shows it.
    const api = installApi();
    const line3 = '    const nifty = frobnicate(2);'; // 'frobnicate' starts at column 18
    const def = { path: 'src/foo.ts', line: 3, character: 18, preview: line3.trim() };
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> =>
      Promise.resolve(
        p.kind === 'definition'
          ? { status: 'ok', kind: 'definition', locations: [def] }
          : { status: 'ok', kind: 'references', locations: [] },
      ),
    );
    api.readSourceFile.mockResolvedValue({
      path: 'src/foo.ts',
      fromLine: 1,
      lines: ['line one', 'line two', line3, 'line four', 'line five'],
      totalLines: 5,
    });
    render(<SheetStack
        initial={{ kind: 'peek', target: target, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);
    await waitFor(() => expect(document.querySelector('.lsp-tok')?.textContent).toBe('frobnicate'));
  });

  it("passes on the server's own reason when a definition dead-ends on an import", async () => {
    // A tree with no dependencies installed (a clone whose agent never ran an
    // install) can't point at React's declaration. The engine used to answer with
    // the import line itself, which the sheet showed as the definition; now it
    // sends the server's diagnostic as a note, and that replaces the bare "No
    // definition found".
    const api = installApi();
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> =>
      Promise.resolve(
        p.kind === 'definition'
          ? {
              status: 'ok',
              kind: 'definition',
              locations: [],
              note: "The language server can't resolve this import: Cannot find module 'react' or its corresponding type declarations.",
            }
          : { status: 'ok', kind: 'references', locations: [] },
      ),
    );
    render(<SheetStack
        initial={{ kind: 'peek', target: target, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);
    expect(await screen.findByText(/Cannot find module 'react'/)).toBeTruthy();
    expect(screen.queryByText('No definition found')).toBeNull();
  });

  it('still says "No definition found" when there is nothing to add', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue({ status: 'ok', kind: 'definition', locations: [] } as LspResult);
    render(<SheetStack
        initial={{ kind: 'peek', target: target, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);
    expect(await screen.findByText('No definition found')).toBeTruthy();
  });

  it('walks through the setup when the project configures no language server', async () => {
    // The engine only says `noServer`; every word below is the UI's own, and the
    // only thing it varies is the clicked file's extension. The walkthrough is
    // what the note's button reveals, under the text matches that now lead.
    const api = installApi();
    api.lspQuery.mockResolvedValue({
      status: 'no-server',
      ext: '.zig',
    } as LspResult);
    render(<SheetStack
        initial={{ kind: 'peek', target: { ...target, file: 'src/main.zig' }, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);
    await userEvent.click(await screen.findByRole('button', { name: 'Set one up' }));
    expect(await screen.findByText('No language server for .zig files')).toBeTruthy();
    expect(screen.getByText('Install one in .greenhouse/Containerfile')).toBeTruthy();
    expect(screen.getByText('Configure it in .greenhouse/lsp.json')).toBeTruthy();
    expect(document.querySelectorAll('.lsp-setup-code').length).toBe(2);
    expect(document.body.textContent).toContain('"extensions": [".zig"]');
    expect(screen.getByText(/read from your base branch/)).toBeTruthy();
    // …and it folds away again, so the matches get the sheet back.
    await userEvent.click(screen.getByRole('button', { name: 'Hide setup' }));
    expect(screen.queryByText('No language server for .zig files')).toBeNull();
  });

  it('hands the same fix to an agent, pre-filled, from the peek', async () => {
    // The button is the alternative to doing it by hand: it opens a draft for
    // the peeked task's *project* (a peek only knows its task) in the window a
    // new request is composed in, with the request text already in it
    // (drafts.ts's openDraftWindow). It files nothing by itself.
    const api = installApi({
      getTask: vi.fn().mockResolvedValue({ id: 't1', project_id: 'p9' }),
      createDraft: vi.fn().mockResolvedValue('d1'),
      updateDraft: vi.fn().mockResolvedValue(undefined),
      openTaskWindow: vi.fn(),
    });
    api.lspQuery.mockResolvedValue({ status: 'no-server', ext: '.zig' } as LspResult);
    render(<SheetStack
        initial={{ kind: 'peek', target: { ...target, file: 'src/main.zig' }, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);
    await userEvent.click(await screen.findByRole('button', { name: 'Set one up' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Have an agent set this up' }));
    await waitFor(() => expect(api.openTaskWindow).toHaveBeenCalledWith('d1', { form: true }));
    expect(api.createDraft).toHaveBeenCalledWith('p9');
    const [draftId, prefill] = api.updateDraft.mock.calls[0];
    expect(draftId).toBe('d1');
    expect(prefill.title).toBe('Add .zig language server support');
    expect(prefill.requestText).toMatch(/\.greenhouse\/Containerfile/);
    expect(prefill.requestText).toMatch(/\.greenhouse\/lsp\.json/);
  });

  it('falls back to the plain message when the lookup failed rather than went unconfigured', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue({
      status: 'error',
      reason: 'cannot read src/foo.ts: ENOENT',
    } as LspResult);
    render(<SheetStack
        initial={{ kind: 'peek', target: target, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);
    expect(await screen.findByText('cannot read src/foo.ts: ENOENT')).toBeTruthy();
    expect(document.querySelector('.lsp-setup')).toBeNull();
  });

  it('narrates what it is waiting for while the engine starts up', async () => {
    let emit: ((evt: { name: string; data: unknown }) => void) | null = null;
    const api = installApi({
      onEvent: vi.fn().mockImplementation((cb: (evt: { name: string; data: unknown }) => void) => {
        emit = cb;
        return () => {};
      }),
    });
    // Never resolves: the sheet stays in its loading state so each phase the
    // engine reports is observable.
    api.lspQuery.mockImplementation(() => new Promise<LspResult>(() => {}));
    render(<SheetStack
        initial={{ kind: 'peek', target: target, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);

    // It opens immediately, before the server has said anything.
    expect(document.querySelector('.sheet-panel.sheet-peek')).toBeTruthy();
    const queryId = api.lspQuery.mock.calls[0][1].queryId as string;
    expect(queryId).toBeTruthy();

    emit!({ name: 'lsp:status', data: { queryId, phase: 'container' } });
    expect(await screen.findByText('Starting container…')).toBeTruthy();
    emit!({ name: 'lsp:status', data: { queryId, phase: 'query' } });
    expect(await screen.findByText('Looking up…')).toBeTruthy();
    emit!({ name: 'lsp:status', data: { queryId, phase: 'retry', error: 'lsp process exited (1)' } });
    expect(await screen.findByText('Lookup failed. Retrying… (lsp process exited (1))')).toBeTruthy();
    // A status for someone else's lookup must not hijack this sheet.
    emit!({ name: 'lsp:status', data: { queryId: 'other', phase: 'indexing' } });
    expect(screen.queryByText('Indexing project…')).toBeNull();
  });

  it("shows a project image build's log while it waits for it", async () => {
    // The one wait long enough to be worth watching: a peek on a project whose
    // image nothing has built yet waits out a real `podman build`, and the build's
    // own output is what says how far along it is.
    let emit: ((evt: { name: string; data: unknown }) => void) | null = null;
    const api = installApi({
      onEvent: vi.fn().mockImplementation((cb: (evt: { name: string; data: unknown }) => void) => {
        emit = cb;
        return () => {};
      }),
    });
    api.lspQuery.mockImplementation(() => new Promise<LspResult>(() => {}));
    render(<SheetStack
        initial={{ kind: 'peek', target: target, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);
    const queryId = api.lspQuery.mock.calls[0][1].queryId as string;

    // Before the build has printed anything there is nothing to show, only the
    // phase — the box arrives with the output.
    emit!({ name: 'lsp:status', data: { queryId, phase: 'image' } });
    expect(await screen.findByText('Preparing project image…')).toBeTruthy();
    expect(document.querySelector('.lsp-build-log')).toBeNull();

    emit!({ name: 'lsp:status', data: { queryId, phase: 'image', log: 'STEP 1/2: FROM base' } });
    expect(await screen.findByText('Building project image…')).toBeTruthy();
    const box = document.querySelector('.lsp-build-log');
    expect(box?.textContent).toBe('STEP 1/2: FROM base');

    // Each message carries the whole tail, so the box replaces its contents.
    emit!({
      name: 'lsp:status',
      data: { queryId, phase: 'image', log: 'STEP 1/2: FROM base\nSTEP 2/2: RUN install' },
    });
    await waitFor(() =>
      expect(document.querySelector('.lsp-build-log')?.textContent).toContain('RUN install'),
    );

    // …and it goes away with the build: the next phase carries no log.
    emit!({ name: 'lsp:status', data: { queryId, phase: 'container' } });
    expect(await screen.findByText('Starting container…')).toBeTruthy();
    expect(document.querySelector('.lsp-build-log')).toBeNull();
  });

  it('names the clicked file\'s own extension in the no-server state', async () => {
    // The engine's 'no-server' answer carries only the extension, and the UI
    // writes the sentence — so the sentence has to follow the file clicked, in
    // the note and again in the walkthrough behind it.
    const api = installApi();
    api.lspQuery.mockResolvedValue({ status: 'no-server', ext: '.rb' } as LspResult);
    render(<SheetStack
        initial={{ kind: 'peek', target: { ...target, file: 'x.rb' }, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);
    expect((await screen.findByText(/plain text matches/)).textContent).toContain('.rb');
    await userEvent.click(screen.getByRole('button', { name: 'Set one up' }));
    expect(await screen.findByText('No language server for .rb files')).toBeTruthy();
  });

  // The fallback itself: a file type nothing is configured for still answers the
  // click, with the literal search the search sheet runs over the same tree.
  describe('the search fallback', () => {
    const noServer = { status: 'no-server', ext: '.rb' } as LspResult;
    const rbTarget: LspTarget = { file: 'app/models/widget.rb', word: 'widget', line: 4, character: 6 };

    function hits() {
      return {
        results: [
          { path: 'app/models/widget.rb', line: 4, text: '  def widget_count', ranges: [[6, 12]] },
          { path: 'app/views/index.erb', line: 9, text: '  <%= widget %>', ranges: [[6, 12]] },
        ],
        fileMatches: [],
        truncated: false,
      };
    }

    function renderPeek() {
      render(
        <SheetStack
          initial={{ kind: 'peek', target: rbTarget, source: { kind: 'task', taskId: 't1' } }}
          onClose={() => {}}
          renderMarkdown={renderSheetMarkdown}
        />,
      );
    }

    it('searches the peeked tree for the clicked word and lists what it finds', async () => {
      const api = installApi({ searchSource: vi.fn().mockResolvedValue(hits()) });
      api.lspQuery.mockResolvedValue(noServer);
      renderPeek();

      await waitFor(() =>
        expect(api.searchSource).toHaveBeenCalledWith({ kind: 'task', taskId: 't1' }, 'widget'),
      );
      // The Codebase tab's own results list, so the summary and the rows are its.
      await waitFor(() =>
        expect(document.querySelector('.codebase-results-summary')?.textContent).toBe(
          '2 matches in 2 files',
        ),
      );
      expect(document.querySelectorAll('.codebase-results-hit').length).toBe(2);
      expect(screen.getByText('app/views/index.erb')).toBeTruthy();
    });

    it('opens a match as a file sheet at its line', async () => {
      const api = installApi({
        searchSource: vi.fn().mockResolvedValue(hits()),
        readSourceFile: vi.fn().mockResolvedValue({
          path: 'app/views/index.erb',
          content: 'a\nb\nc\nd\ne\nf\ng\nh\n  <%= widget %>\n',
          totalLines: 9,
        }),
      });
      api.lspQuery.mockResolvedValue(noServer);
      renderPeek();

      const hit = await waitFor(() => {
        const el = document.querySelector('.codebase-results-hit[title="app/views/index.erb:9"]');
        expect(el).toBeTruthy();
        return el as HTMLElement;
      });
      await userEvent.click(hit);

      await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-file')).toBeTruthy());
      expect(document.querySelector('.sheet-title')?.textContent).toBe('app/views/index.erb');
      await waitFor(() =>
        expect(document.querySelector('.sheet-panel.sheet-file tr.target')?.getAttribute('data-ln')).toBe('9'),
      );
    });

    it('reports a search that failed rather than showing an empty list', async () => {
      const api = installApi({ searchSource: vi.fn().mockRejectedValue(new Error('rg is not installed')) });
      api.lspQuery.mockResolvedValue(noServer);
      renderPeek();

      expect(await screen.findByText('rg is not installed')).toBeTruthy();
      // The note is still there to explain why a grep is what answered.
      expect(screen.getByRole('button', { name: 'Set one up' })).toBeTruthy();
    });
  });

  it('expands a reference to peek its surrounding code from the clone', async () => {
    // Path-aware so the origin snippet's read (of target.file) doesn't collide
    // with the reference's read of src/bar.ts.
    const api = installApi({
      readSourceFile: vi.fn().mockImplementation((_t: string, path: string, from: number) =>
        path === 'src/bar.ts'
          ? Promise.resolve({ path, fromLine: 38, lines: ['a', 'b', 'function use(w: Widget) {', 'd', 'e'], totalLines: 100 })
          : Promise.resolve({ path, fromLine: from, lines: ['x1', 'x2', 'x3', 'x4', 'x5'], totalLines: 100 }),
      ),
    });
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> => {
      if (p.kind === 'references')
        return Promise.resolve({ status: 'ok', kind: 'references', locations: [{ path: 'src/bar.ts', line: 40, character: 2, preview: 'function use(w: Widget) {' }] });
      return Promise.resolve({ status: 'ok', kind: p.kind as 'hover', hover: null, locations: [] });
    });
    render(<SheetStack
        initial={{ kind: 'peek', target: target, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);
    // The caret toggles the inline snippet; the path next to it opens the whole
    // file instead (covered below), so this clicks the caret.
    const row = (await screen.findByText('src/bar.ts')).closest('.lsp-loc-head') as HTMLElement;
    await userEvent.click(row.querySelector('.lsp-loc-toggle') as HTMLElement);
    await waitFor(() => expect(api.readSourceFile).toHaveBeenCalledWith({ kind: 'task', taskId: 't1' }, 'src/bar.ts', 38, 5));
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
      readSourceFile: vi.fn().mockImplementation((_t: string, path: string, from: number, count: number) =>
        Promise.resolve({
          path,
          fromLine: from,
          lines: Array.from({ length: count }, (_v, i) => `line${from + i}`),
          totalLines: 100,
        }),
      ),
    });
    // The Definition section auto-expands its row, so its snippet is the one on
    // screen (the sheet no longer opens with a snippet of the clicked line).
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> =>
      Promise.resolve({
        status: 'ok',
        kind: p.kind as 'definition',
        locations:
          p.kind === 'definition'
            ? [{ path: 'src/foo.ts', line: 12, character: 9, preview: 'const w: Widget = load()' }]
            : [],
      }),
    );
    render(<SheetStack
        initial={{ kind: 'peek', target: target, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);
    // It reads its initial 5-line window (2 either side of line 12).
    await waitFor(() => expect(api.readSourceFile).toHaveBeenCalledWith({ kind: 'task', taskId: 't1' }, 'src/foo.ts', 10, 5));
    const up = await waitFor(() => {
      const el = document.querySelector('.lsp-snippet-expand[title="Expand up"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    await userEvent.click(up);
    // Expanding up reveals a chunk above, clamped so it stops at line 1: the
    // window started at 10, so 9 lines (1..9) are read.
    await waitFor(() => expect(api.readSourceFile).toHaveBeenCalledWith({ kind: 'task', taskId: 't1' }, 'src/foo.ts', 1, 9));
  });

  it('clicks an identifier inside a snippet to push a deeper peek onto the stack', async () => {
    const api = installApi({
      readSourceFile: vi.fn().mockResolvedValue({
        path: 'src/foo.txt',
        fromLine: 10,
        lines: ['a', 'b', 'const w: Widget = load()', 'd', 'e'],
        totalLines: 100,
      }),
    });
    // A file with no known language keeps the snippet's text nodes un-fragmented
    // (no hljs sub-spans), so the stubbed caret lands in a single predictable node.
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> =>
      Promise.resolve({
        status: 'ok',
        kind: p.kind as 'definition',
        locations:
          p.kind === 'definition'
            ? [{ path: 'src/foo.txt', line: 12, character: 9, preview: 'const w: Widget = load()' }]
            : [],
      }),
    );
    const t: LspTarget = { file: 'src/foo.txt', word: 'Widget', line: 12, character: 9 };
    render(<SheetStack
        initial={{ kind: 'peek', target: t, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />);
    const outer = await waitFor(() => {
      const el = Array.from(document.querySelectorAll('.linetext')).find(
        (e) => e.textContent === 'const w: Widget = load()',
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(document.querySelectorAll('.sheet-panel.sheet-peek').length).toBe(1);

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
    await waitFor(() => expect(document.querySelectorAll('.sheet-panel.sheet-peek').length).toBe(2));
    const syms = Array.from(document.querySelectorAll('.sheet-sym')).map((e) => e.textContent);
    expect(syms).toContain('load');
    expect(document.querySelector('.sheet-back')).toBeTruthy();
  });
});

// The stack holds sheets of different kinds, so following a reference doesn't
// have to stop at ±2 lines of it: the location's path opens that whole file on
// the same stack, and the file's code is peekable in turn (design/side-sheets.md).
describe('peek → file sheet', () => {
  it("opens the location's whole file on the same stack, at the referenced line", async () => {
    const api = installApi({
      readSourceFile: vi.fn().mockImplementation((_t: string, path: string, from?: number) =>
        from == null
          ? Promise.resolve({ path, content: 'a\nb\nfunction use(w: Widget) {\nd\n', totalLines: 4 })
          : Promise.resolve({ path, fromLine: from, lines: ['x'], totalLines: 100 }),
      ),
    });
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> =>
      Promise.resolve(
        p.kind === 'references'
          ? {
              status: 'ok',
              kind: 'references',
              locations: [{ path: 'src/bar.ts', line: 3, character: 9, preview: 'function use(w: Widget) {' }],
            }
          : { status: 'ok', kind: 'definition', locations: [] },
      ),
    );
    render(
      <SheetStack
        initial={{ kind: 'peek', target, source: { kind: 'task', taskId: 't1' } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />,
    );

    const path = await screen.findByText('src/bar.ts');
    await userEvent.click(path);

    // A file sheet is stacked on the peek — read from the task's own clone (the
    // tree the peek resolved in), not the project working tree.
    await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-file')).toBeTruthy());
    expect(api.readSourceFile).toHaveBeenCalledWith(
      { kind: 'task', taskId: 't1' },
      'src/bar.ts',
      undefined,
      undefined,
    );
    expect(document.querySelector('.sheet-panel.sheet-peek')).toBeTruthy(); // the peek is still under it
    expect(document.querySelector('.sheet-title')?.textContent).toBe('src/bar.ts');
    // The referenced line is the one marked, and the file's code carries the
    // line numbers a selection needs to be asked about.
    await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-file tr.target')).toBeTruthy());
    expect(document.querySelector('.sheet-panel.sheet-file tr.target')?.getAttribute('data-ln')).toBe('3');
    expect(document.querySelector('.sheet-panel.sheet-file .linetext[data-code-line="3"]')).toBeTruthy();
  });
});

// What a pointer sample over code costs. The caret hit test
// (`document.caretRangeFromPoint`) is the expensive half of it — a forced layout
// flush, measured at ~2.8ms per call over a review-sized diff
// (app/scripts/bench-hover.sh) — so the invariant worth pinning is *how many* of
// them a burst of samples performs. jsdom implements no caret API at all, which is
// why this stubs one: the count is the subject, not what it returns.
describe('the hover pointer path', () => {
  // A code line as CodeCell renders one, inside the row whose data-ln the default
  // `lineOf` reads back.
  function codeLine(): HTMLElement {
    const row = document.createElement('tr');
    row.setAttribute('data-ln', '12');
    const span = document.createElement('span');
    span.className = 'linetext';
    span.textContent = '  const fooBar = makeThing(x);';
    row.appendChild(span);
    document.body.appendChild(document.createElement('table')).appendChild(row);
    return span;
  }

  // Stubs a caret API over `span` that answers with a column inside "fooBar",
  // and counts the calls.
  function stubCaret(span: HTMLElement) {
    const calls = { n: 0 };
    const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
    doc.caretRangeFromPoint = () => {
      calls.n++;
      const range = document.createRange();
      range.setStart(span.firstChild!, 10); // inside 'fooBar'
      range.setEnd(span.firstChild!, 10);
      return range;
    };
    return calls;
  }

  const sample = (span: HTMLElement, gestures: ReturnType<typeof codeGestures>, x: number): void =>
    gestures.onMouseMove!({ currentTarget: span, clientX: x, clientY: 8 } as unknown as React.MouseEvent);

  const frame = (): Promise<void> => new Promise((res) => requestAnimationFrame(() => res()));

  it('hit-tests once per frame however many samples the pointer delivers', async () => {
    installApi();
    hideTokenHighlight(); // no highlight left over from an earlier test's span
    const span = codeLine();
    const calls = stubCaret(span);
    const gestures = codeGestures({ kind: 'task', taskId: 't1' }, 'src/foo.ts', () => {});

    for (let i = 0; i < 8; i++) sample(span, gestures, 40 + i);
    expect(calls.n).toBe(0); // nothing yet — the samples are waiting for the frame
    await frame();
    expect(calls.n).toBe(1);

    for (let i = 0; i < 8; i++) sample(span, gestures, 60 + i);
    await frame();
    expect(calls.n).toBe(2); // one more, not nine
  });

  it('drops a queued sample when the pointer leaves, so it cannot paint after', async () => {
    installApi();
    hideTokenHighlight();
    const span = codeLine();
    const calls = stubCaret(span);
    const gestures = codeGestures({ kind: 'task', taskId: 't1' }, 'src/foo.ts', () => {});

    sample(span, gestures, 40);
    gestures.onMouseLeave!({} as unknown as React.MouseEvent);
    await frame();
    expect(calls.n).toBe(0);
  });

  // The box says "clicking this answers", and it says it the same way whichever
  // of the two answers is waiting: the language server's definition and
  // references, or a text search for the word where no server is configured.
  describe('the highlight it paints', () => {
    // jsdom measures every range as 0x0, and paintTokenHighlight treats an empty
    // rect as "nothing to draw" — so give the range a size, as a real layout
    // would. Restored by the caller.
    function stubRangeRect(): () => void {
      const real = Range.prototype.getBoundingClientRect;
      Range.prototype.getBoundingClientRect = () =>
        ({ left: 10, top: 20, width: 42, height: 14, right: 52, bottom: 34, x: 10, y: 20 }) as DOMRect;
      return () => {
        Range.prototype.getBoundingClientRect = real;
      };
    }

    const box = (): HTMLElement | null => document.querySelector('.lsp-tok-hl');

    it('lights a token up over a file type the project configures no server for', async () => {
      const api = installApi();
      hideTokenHighlight();
      const restore = stubRangeRect();
      const source = { kind: 'task' as const, taskId: 'hl-no-server' };
      api.lspQuery.mockResolvedValue({ status: 'no-server', ext: '.md' } as LspResult);
      // One lookup is what memoises the extension; from then on the verdict is
      // synchronous, which is what lets the hover paint without a round trip.
      await ensureResolvable(source, 'design/notes.md', 1, 0);

      const span = codeLine();
      const calls = stubCaret(span);
      const gestures = codeGestures(source, 'design/notes.md', () => {});
      sample(span, gestures, 40);
      await frame();

      // The caret hit test runs here now: the token under the pointer has to be
      // resolved to be drawn around (design/review-pointer-perf.md's amendment).
      expect(calls.n).toBe(1);
      expect(box()?.style.display).toBe('block');
      expect(box()?.className).toBe('lsp-tok-hl');
      expect(span.classList.contains('lsp-hoverable')).toBe(true);
      restore();
    });

    it('paints the same box over a position the language server resolves', async () => {
      const api = installApi();
      hideTokenHighlight();
      const restore = stubRangeRect();
      const source = { kind: 'task' as const, taskId: 'hl-served' };
      api.lspQuery.mockResolvedValue({
        status: 'ok',
        kind: 'definition',
        locations: [{ path: 'src/a.ts', line: 3, character: 0, preview: 'const fooBar = 1' }],
      } as LspResult);
      // The line the row declares and the column the caret stub lands in, so the
      // hover finds this exact verdict cached and paints straight away.
      await ensureResolvable(source, 'src/a.ts', 12, 8);

      const span = codeLine();
      stubCaret(span);
      const gestures = codeGestures(source, 'src/a.ts', () => {});
      sample(span, gestures, 40);
      await frame();

      expect(box()?.style.display).toBe('block');
      // The same class, which is the whole of the rule: one affordance, drawn
      // one way, whatever is behind the click.
      expect(box()?.className).toBe('lsp-tok-hl');
      restore();
    });
  });
});
