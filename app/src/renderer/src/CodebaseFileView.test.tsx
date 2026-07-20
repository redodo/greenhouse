import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CodebaseFileView from './CodebaseFileView';

// Find-within-file reuses the shared `code-find` primitives (CSS Custom
// Highlight API) — the same mechanism the in-diff search uses — so this mirrors
// DiffSearch.test.tsx: stub the pieces jsdom lacks and assert which ranges got
// highlighted under the `code-find` registry.
function installApi(content: string) {
  const api = {
    readCodebaseFile: vi.fn().mockResolvedValue({
      path: 'src/foo.ts',
      size: content.length,
      truncated: false,
      binary: false,
      content,
    }),
    saveCodebaseScroll: vi.fn().mockResolvedValue(undefined),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function installDomStubs() {
  const store = new Map<string, unknown>();
  (globalThis as any).Highlight = class {
    ranges: unknown[];
    priority = 0;
    constructor(...ranges: unknown[]) {
      this.ranges = ranges;
    }
  };
  Object.defineProperty(globalThis.CSS, 'highlights', { configurable: true, value: store });
  Range.prototype.getBoundingClientRect = () =>
    ({ top: 100, bottom: 118, height: 18, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON() {} }) as DOMRect;
  Element.prototype.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  return store;
}

describe('Codebase find-in-file (Ctrl-F)', () => {
  let highlights: Map<string, any>;
  beforeEach(() => {
    installApi('const needle = 1;\nconst other = 2;\nreturn needle;');
    highlights = installDomStubs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('opens on Ctrl-F, counts + highlights matches, and steps with Enter', async () => {
    const user = userEvent.setup();
    render(<CodebaseFileView projectId="p1" filePath="src/foo.ts" revision={null} />);
    await screen.findByText('src/foo.ts');

    expect(screen.queryByPlaceholderText('Find in file…')).toBeNull();
    await user.keyboard('{Control>}f{/Control}');
    const input = await screen.findByPlaceholderText('Find in file…');

    await user.type(input, 'needle');
    await waitFor(() => expect(screen.getByText('1/2')).toBeTruthy());
    expect((highlights.get('code-find') as any).ranges.length).toBe(2);
    expect((highlights.get('code-find-current') as any).ranges.length).toBe(1);

    await user.keyboard('{Enter}');
    expect(screen.getByText('2/2')).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(screen.getByText('1/2')).toBeTruthy(); // wraps 2 → 1
  });

  it('reports no results and closes on Escape', async () => {
    const user = userEvent.setup();
    render(<CodebaseFileView projectId="p1" filePath="src/foo.ts" revision={null} />);
    await screen.findByText('src/foo.ts');
    await user.keyboard('{Control>}f{/Control}');
    const input = await screen.findByPlaceholderText('Find in file…');

    await user.type(input, 'zzzznope');
    await waitFor(() => expect(screen.getByText('No results')).toBeTruthy());

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByPlaceholderText('Find in file…')).toBeNull());
  });
});

describe('Codebase no-newline-at-EOF indicator', () => {
  beforeEach(() => installDomStubs());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('marks the last line when the file has no trailing newline', async () => {
    installApi('const a = 1;\nconst b = 2;');
    const { container } = render(<CodebaseFileView projectId="p1" filePath="src/foo.ts" revision={null} />);
    await screen.findByText('src/foo.ts');

    const markers = await waitFor(() => {
      const found = container.querySelectorAll('.no-newline');
      expect(found.length).toBe(1);
      return found;
    });
    // …and it sits on the last rendered row, not an earlier one.
    const rows = container.querySelectorAll('tr[data-ln]');
    expect(rows[rows.length - 1].contains(markers[0])).toBe(true);
  });

  it('shows no indicator when the file ends with a newline', async () => {
    installApi('const a = 1;\nconst b = 2;\n');
    const { container } = render(<CodebaseFileView projectId="p1" filePath="src/foo.ts" revision={null} />);
    await screen.findByText('src/foo.ts');
    // wait for content to render, then assert no marker
    await waitFor(() => expect(container.querySelectorAll('tr[data-ln]').length).toBe(2));
    expect(container.querySelectorAll('.no-newline').length).toBe(0);
  });
});
