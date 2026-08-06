import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import type { DiffFile } from './env';
import { makeReviewOf } from './test-fixtures';

// A synthetic file whose code lines contain a repeated token ("needle") so the
// search has a predictable number of matches to count and step through.
function makeFile(): DiffFile {
  return {
    path: 'src/foo.ts',
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 1,
        oldCount: 3,
        newStart: 1,
        newCount: 3,
        header: 'fn demo',
        lines: [
          { type: 'context', oldNo: 1, newNo: 1, text: 'const needle = 1;' },
          { type: 'add', oldNo: null, newNo: 2, text: 'const needle = 2;' },
          { type: 'del', oldNo: 3, newNo: null, text: 'const haystack = 3;' },
          { type: 'add', oldNo: null, newNo: 3, text: 'return needle;' },
          // PascalCase names get their own <span> (hljs-type-ref), as do
          // keywords — so a query spanning one of those edges is the case that
          // exercises cross-token matching.
          { type: 'context', oldNo: 4, newNo: 4, text: 'const Widget = makeWidget();' },
        ],
      },
    ],
  };
}

function installApi() {
  const api = {
    getReview: vi.fn().mockResolvedValue(makeReviewOf([makeFile()])),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

// jsdom implements neither the CSS Custom Highlight API nor real layout, so
// stub the pieces DiffSearch touches. `highlights` is a Map-like registry we
// can inspect to prove which ranges got highlighted.
function installDomStubs() {
  const store = new Map<string, unknown>();
  (globalThis as any).Highlight = class {
    ranges: unknown[];
    priority = 0;
    constructor(...ranges: unknown[]) {
      this.ranges = ranges;
    }
  };
  Object.defineProperty(globalThis.CSS, 'highlights', {
    configurable: true,
    value: store,
  });
  Range.prototype.getBoundingClientRect = () =>
    ({ top: 100, bottom: 118, height: 18, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON() {} }) as DOMRect;
  Element.prototype.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  // jsdom ships neither observer; the diff eagerly mounts its files (so the
  // IO never fires) and the search bar just measures its own height.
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
  return store;
}

describe('in-diff search (Ctrl-F)', () => {
  let highlights: Map<string, any>;
  beforeEach(() => {
    installApi();
    highlights = installDomStubs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function renderFilesTab() {
    render(<ReviewView source={{ kind: 'task', taskId: "t1" }} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />);
    // wait for the diff to load & render (the file header shows the path)
    await screen.findByText('src/foo.ts');
  }

  it('opens on Ctrl-F, counts matches, highlights, and steps with the counter', async () => {
    const user = userEvent.setup();
    await renderFilesTab();

    // no search bar until Ctrl-F
    expect(screen.queryByPlaceholderText('Search in diff…')).toBeNull();

    await user.keyboard('{Control>}f{/Control}');
    const input = await screen.findByPlaceholderText('Search in diff…');

    await user.type(input, 'needle');
    // three "needle" occurrences across the rendered code cells
    await waitFor(() => expect(screen.getByText('1/3')).toBeTruthy());
    expect((highlights.get('diff-search') as any).ranges.length).toBe(3);
    expect((highlights.get('diff-search-current') as any).ranges.length).toBe(1);

    // Enter → next, wraps around; Shift-Enter → previous
    await user.keyboard('{Enter}');
    expect(screen.getByText('2/3')).toBeTruthy();
    await user.keyboard('{Enter}{Enter}');
    expect(screen.getByText('1/3')).toBeTruthy(); // wrapped 3 → 1
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    expect(screen.getByText('3/3')).toBeTruthy(); // wrapped back 1 → 3
  });

  it('matches a query spanning syntax-token boundaries', async () => {
    const user = userEvent.setup();
    await renderFilesTab();
    await user.keyboard('{Control>}f{/Control}');
    const input = await screen.findByPlaceholderText('Search in diff…');

    // The rendered line really is split into several text nodes — otherwise this
    // test would pass even with per-node matching.
    const line = screen.getByText('makeWidget', { selector: '.linetext *' }).closest('.linetext')!;
    expect(line.childNodes.length).toBeGreaterThan(1);

    // `Widget` is its own hljs-type-ref span; `const` its own keyword span.
    await user.type(input, 'const Widget = makeWidget');
    await waitFor(() => expect(screen.getByText('1/1')).toBeTruthy());
    expect((highlights.get('diff-search') as any).ranges.length).toBe(1);

    // Case-insensitive across the boundary too.
    await user.clear(input);
    await user.type(input, 'CONST widget');
    await waitFor(() => expect(screen.getByText('1/1')).toBeTruthy());
  });

  it('reports no results and closes on Escape', async () => {
    const user = userEvent.setup();
    await renderFilesTab();
    await user.keyboard('{Control>}f{/Control}');
    const input = await screen.findByPlaceholderText('Search in diff…');

    await user.type(input, 'zzzznope');
    await waitFor(() => expect(screen.getByText('No results')).toBeTruthy());

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByPlaceholderText('Search in diff…')).toBeNull());
  });
});
