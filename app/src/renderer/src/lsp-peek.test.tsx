import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { identifierAt, LspPeek, type PeekTarget } from './lsp-peek';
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

const target: PeekTarget = {
  file: 'src/foo.ts',
  word: 'Widget',
  line: 12,
  character: 6,
  x: 100,
  y: 100,
};

describe('LspPeek', () => {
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

    render(<LspPeek taskId="t1" target={target} onClose={() => {}} />);

    expect(await screen.findByText('type Widget = { id: string }')).toBeTruthy();
    expect(screen.getByText('Definition')).toBeTruthy();
    // References count reflected in the section title
    expect(screen.getByText('References (2)')).toBeTruthy();
    expect(screen.getByText('src/bar.ts')).toBeTruthy();
    expect(screen.getByText(':40')).toBeTruthy();
  });

  it('shows the reason when no language server is configured', async () => {
    const api = installApi();
    api.lspQuery.mockResolvedValue({ supported: false, reason: 'no language server for ruby' } as LspResult);
    render(<LspPeek taskId="t1" target={{ ...target, file: 'x.rb' }} onClose={() => {}} />);
    expect(await screen.findByText('no language server for ruby')).toBeTruthy();
  });

  it('expands a reference to peek its surrounding code from the clone', async () => {
    const api = installApi({
      readTaskFile: vi.fn().mockResolvedValue({ path: 'src/bar.ts', fromLine: 38, lines: ['a', 'b', 'function use(w: Widget) {', 'd', 'e'], totalLines: 100 }),
    });
    api.lspQuery.mockImplementation((_t: string, p: { kind: string }): Promise<LspResult> => {
      if (p.kind === 'references')
        return Promise.resolve({ supported: true, kind: 'references', locations: [{ path: 'src/bar.ts', line: 40, character: 2, preview: 'function use(w: Widget) {' }] });
      return Promise.resolve({ supported: true, kind: p.kind as 'hover', hover: null, locations: [] });
    });
    render(<LspPeek taskId="t1" target={target} onClose={() => {}} />);
    const row = await screen.findByText('src/bar.ts');
    await userEvent.click(row);
    await waitFor(() => expect(api.readTaskFile).toHaveBeenCalledWith('t1', 'src/bar.ts', 38, 5));
    // The hit line is rendered in the snippet.
    await waitFor(() => expect(screen.getByText('function use(w: Widget) {')).toBeTruthy());
  });
});
