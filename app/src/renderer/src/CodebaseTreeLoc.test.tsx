import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CodebaseTree from './CodebaseTree';

// The Codebase tree's per-row LOC numbers: the count comes from `codebaseLoc`
// (one call for the whole tree, orchestrator/src/cloc.js), directories show the
// sum of everything beneath them, and hovering a number reveals the cloc
// breakdown. The tree must also survive having no counts at all — they arrive in
// a second request that can fail or be slow.
const FILES = ['app/src/a.ts', 'app/src/b.ts', 'app/logo.png', 'README.md'];
const LOC = {
  files: {
    'app/src/a.ts': { language: 'TypeScript', code: 100, comment: 20, blank: 5 },
    'app/src/b.ts': { language: 'TypeScript', code: 1200, comment: 30, blank: 10 },
    // app/logo.png is binary: absent from the map, so it gets no count at all.
    'README.md': { language: 'Markdown', code: 7, comment: 0, blank: 2 },
  },
};

function installApi(loc: unknown) {
  const api = {
    listCodebaseFiles: vi.fn().mockResolvedValue(FILES),
    codebaseLoc: vi.fn().mockResolvedValue(loc),
  };
  (window as unknown as { api: typeof api }).api = api;
  Element.prototype.scrollIntoView = vi.fn();
  return api;
}

function renderTree(expanded: string[] = ['app', 'app/src']) {
  return render(
    <CodebaseTree
      projectId="p1"
      revision={null}
      selectedFile={null}
      onSelectFile={vi.fn()}
      expanded={new Set(expanded)}
      onToggle={vi.fn()}
    />,
  );
}

describe('Codebase tree LOC counts', () => {
  beforeEach(() => installApi(LOC));
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as any).api;
  });

  const locOf = (label: string): string | undefined =>
    screen.getByText(label).parentElement?.querySelector('.tree-loc')?.textContent ?? undefined;

  it('shows each file its code count and each directory the sum below it', async () => {
    renderTree();
    await waitFor(() => expect(document.querySelectorAll('.tree-loc').length).toBeGreaterThan(0));

    expect(locOf('a.ts')).toBe('100');
    expect(locOf('b.ts')).toBe('1.2k'); // compact so a narrow sidebar never wraps
    expect(locOf('README.md')).toBe('7');
    // app = src (100 + 1200) + nothing for the binary logo.
    expect(locOf('app')).toBe('1.3k');
    expect(locOf('src')).toBe('1.3k');
    // A file with no counts shows no number rather than a zero.
    expect(screen.getByText('logo.png').parentElement?.querySelector('.tree-loc')).toBe(null);
  });

  it('reveals the cloc breakdown on hover — language for a file, file count for a dir', async () => {
    renderTree();
    await waitFor(() => expect(document.querySelectorAll('.tree-loc').length).toBeGreaterThan(0));
    const user = userEvent.setup();

    await user.hover(screen.getByText('a.ts').parentElement!.querySelector('.tree-loc')!);
    const fileTip = await screen.findByRole('tooltip');
    expect(fileTip.textContent).toContain('TypeScript');
    expect(fileTip.textContent).toContain('20'); // comment
    expect(fileTip.textContent).toContain('125'); // total lines

    await user.unhover(screen.getByText('a.ts').parentElement!.querySelector('.tree-loc')!);
    expect(screen.queryByRole('tooltip')).toBe(null);

    await user.hover(screen.getByText('src').parentElement!.querySelector('.tree-loc')!);
    const dirTip = await screen.findByRole('tooltip');
    expect(dirTip.textContent).toContain('Files');
    expect(dirTip.textContent).toContain('2');
    expect(dirTip.textContent).toContain('1,365'); // 1300 code + 50 comment + 15 blank
  });

  it('still renders the tree when the counts never arrive', async () => {
    installApi(undefined);
    renderTree();
    expect(await screen.findByText('a.ts')).toBeTruthy();
    expect(document.querySelectorAll('.tree-loc').length).toBe(0);
  });
});
