import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SheetStack from './sheet-stack';
import { renderSheetMarkdown } from './markdown';
import { searchQueryFor } from './lsp-peek';
import type { CodebaseSearchResponse } from './env';
import type { LspSource } from './sheets';

// The search sheet (design/side-sheets.md §1): selecting a string in code and
// clicking the search icon greps the tree that code came from, on the same stack
// as the peek and the deep dive — and a hit opens the whole file at its line.

const RESULT: CodebaseSearchResponse = {
  results: [
    { path: 'src/a.ts', line: 12, text: '  const greet = 1;', ranges: [[8, 13]] },
    { path: 'src/b.ts', line: 3, text: 'greet();', ranges: [[0, 5]] },
  ],
  fileMatches: [{ path: 'src/greet.ts', ranges: [[4, 9]] }],
  truncated: false,
};

function installApi(overrides: Record<string, unknown> = {}) {
  const api = {
    searchSource: vi.fn().mockResolvedValue(RESULT),
    searchCodebase: vi.fn().mockResolvedValue(RESULT),
    readSourceFile: vi.fn().mockResolvedValue({ path: 'src/a.ts', content: 'const greet = 1;\n', totalLines: 1 }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    lspQuery: vi.fn().mockResolvedValue({ status: 'ok', kind: 'definition', locations: [] }),
    ...overrides,
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function openSearch(source: LspSource = { kind: 'task', taskId: 't1' }, query = 'greet'): void {
  render(
    <SheetStack
      initial={{ kind: 'search', target: { query }, source }}
      renderMarkdown={renderSheetMarkdown}
      onClose={() => {}}
    />,
  );
}

// The field is debounced, so let the trailing edge fire.
async function settleSearch(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 200));
  });
}

describe('search sheet', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => vi.restoreAllMocks());

  it('searches the task clone for the selected string and lists the hits', async () => {
    const api = installApi();
    openSearch();
    await settleSearch();

    expect(api.searchSource).toHaveBeenCalledWith({ kind: 'task', taskId: 't1' }, 'greet');
    // Filename matches on top, then the content hits grouped per file.
    expect(await screen.findByText('1 file matching “greet”')).toBeTruthy();
    expect(screen.getByText('2 matches in 2 files')).toBeTruthy();
    expect(document.querySelectorAll('.codebase-results-hit').length).toBe(2);
    // The query is the reviewer's from here on, so the field holds it.
    expect((screen.getByLabelText('Search the codebase') as HTMLInputElement).value).toBe('greet');
  });

  it('re-searches as the query is edited, one search per pause', async () => {
    const api = installApi();
    openSearch();
    await settleSearch();
    expect(api.searchSource).toHaveBeenCalledTimes(1);

    const input = screen.getByLabelText('Search the codebase');
    fireEvent.change(input, { target: { value: 'greeter' } });
    await settleSearch();
    expect(api.searchSource).toHaveBeenCalledTimes(2);
    expect(api.searchSource).toHaveBeenLastCalledWith({ kind: 'task', taskId: 't1' }, 'greeter');
  });

  it('opens a hit as a file sheet on top of itself, at the matched line', async () => {
    installApi();
    openSearch();
    await settleSearch();

    await userEvent.click(screen.getByTitle('src/a.ts:12'));
    await waitFor(() => expect(document.querySelectorAll('.sheet-panel').length).toBe(2));
    expect(document.querySelector('.sheet-panel.sheet-file')).toBeTruthy();
  });

  it('searches a project revision when that is the tree the code came from', async () => {
    const api = installApi();
    openSearch({ kind: 'codebase', projectId: 'p1', revision: 'main' });
    await settleSearch();
    expect(api.searchCodebase).toHaveBeenCalledWith('p1', 'greet', 'main');
    expect(api.searchSource).not.toHaveBeenCalled();
    expect(screen.getByTitle('codebase @ main')).toBeTruthy();
  });

  it('reports a failed search rather than an empty list', async () => {
    installApi({ searchSource: vi.fn().mockResolvedValue({ results: [], truncated: false, error: 'rg is not installed' }) });
    openSearch();
    await settleSearch();
    expect(await screen.findByText('rg is not installed')).toBeTruthy();
  });
});

// A literal, line-oriented grep can't match across a newline, so only a
// single-line selection is offered the search — and an essay isn't a string.
describe('which selections offer a search', () => {
  const sel = (over: Partial<{ startLine: number; endLine: number; text: string }>) => ({
    startLine: 1,
    endLine: 1,
    text: 'greet',
    ranges: [],
    ...over,
  });

  it('takes a single line, trimmed', () => {
    expect(searchQueryFor(sel({ text: '  greet(name)  ' }))).toBe('greet(name)');
  });

  it('declines a multi-line selection, a blank one, and an oversized one', () => {
    expect(searchQueryFor(sel({ endLine: 2, text: 'greet\nname' }))).toBeNull();
    expect(searchQueryFor(sel({ text: '   ' }))).toBeNull();
    expect(searchQueryFor(sel({ text: 'x'.repeat(201) }))).toBeNull();
  });
});
