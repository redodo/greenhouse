import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CodebaseTree from './CodebaseTree';
import type { MetricId } from './codebase-metrics';

// The Codebase tree's per-row numbers: they come from `codebaseLoc` (one `scc`
// run for the whole tree, orchestrator/src/scc.js), directories show the sum of
// everything beneath them, the row shows whichever statistic the sidebar's
// dropdown selected, and hovering reveals all of them at once. The tree must
// also survive having no numbers at all — they arrive in a second request that
// can fail, or find no scc installed.
const FILES = ['app/src/a.ts', 'app/src/b.ts', 'app/logo.png', 'README.md'];
const stat = (o: Partial<Record<string, number | string | boolean>>) => ({
  language: 'TypeScript',
  lines: 0,
  code: 0,
  comment: 0,
  blank: 0,
  complexity: 0,
  uloc: 0,
  bytes: 0,
  generated: false,
  minified: false,
  ...o,
});
const STATS = {
  files: {
    'app/src/a.ts': stat({ code: 100, comment: 20, blank: 5, lines: 125, complexity: 9, uloc: 90 }),
    'app/src/b.ts': stat({ code: 1200, comment: 30, blank: 10, lines: 1240, complexity: 40, uloc: 1100 }),
    // app/logo.png isn't counted: absent from the map, so it gets no number.
    'README.md': stat({ language: 'Markdown', code: 7, comment: 0, blank: 2, lines: 9, uloc: 7 }),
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

function renderTree(metric: MetricId = 'code', shading = true, expanded: string[] = ['app', 'app/src']) {
  return render(
    <CodebaseTree
      projectId="p1"
      revision={null}
      selectedFile={null}
      onSelectFile={vi.fn()}
      expanded={new Set(expanded)}
      onToggle={vi.fn()}
      metric={metric}
      shading={shading}
    />,
  );
}

describe('Codebase tree statistics', () => {
  beforeEach(() => installApi(STATS));
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as any).api;
  });

  const numberOn = (label: string): string | undefined =>
    screen.getByText(label).parentElement?.querySelector('.tree-loc')?.textContent ?? undefined;
  const painted = () => waitFor(() => expect(document.querySelectorAll('.tree-loc').length).toBeGreaterThan(0));

  it('shows each file its code count and each directory the sum below it', async () => {
    renderTree();
    await painted();

    expect(numberOn('a.ts')).toBe('100');
    expect(numberOn('b.ts')).toBe('1.2k'); // compact so a narrow sidebar never wraps
    expect(numberOn('README.md')).toBe('7');
    // app = src (100 + 1200) + nothing for the uncounted logo.
    expect(numberOn('app')).toBe('1.3k');
    expect(numberOn('src')).toBe('1.3k');
    // A file with no statistics shows no number rather than a zero.
    expect(screen.getByText('logo.png').parentElement?.querySelector('.tree-loc')).toBe(null);
  });

  it('shows the selected statistic, summed over a directory', async () => {
    renderTree('complexity');
    await painted();
    expect(numberOn('a.ts')).toBe('9');
    expect(numberOn('src')).toBe('49'); // 9 + 40
  });

  it('derives a ratio from a directory\'s summed fields, not from its files\' ratios', async () => {
    renderTree('commentRatio');
    await painted();
    // 50 comment over 1350 comment+code, not the mean of 20/120 and 30/1230.
    expect(numberOn('src')).toBe('3.7%');
    expect(numberOn('a.ts')).toBe('17%'); // 20/120, no decimal above 10%
  });

  it('derives repeated lines from code minus unique lines', async () => {
    renderTree('repeated');
    await painted();
    expect(numberOn('a.ts')).toBe('10'); // 100 code, 90 unique
    expect(numberOn('b.ts')).toBe('100');
    expect(numberOn('src')).toBe('110');
  });

  it('reveals every statistic on hover, whichever one the row is showing', async () => {
    renderTree('code');
    await painted();
    const user = userEvent.setup();

    await user.hover(screen.getByText('a.ts').parentElement!.querySelector('.tree-loc')!);
    const fileTip = await screen.findByRole('tooltip');
    expect(fileTip.textContent).toContain('TypeScript');
    expect(fileTip.textContent).toContain('20'); // comment
    expect(fileTip.textContent).toContain('125'); // total lines
    expect(fileTip.textContent).toContain('17%'); // comment share, 20/120
    expect(fileTip.textContent).toContain('Repeated');

    await user.unhover(screen.getByText('a.ts').parentElement!.querySelector('.tree-loc')!);
    expect(screen.queryByRole('tooltip')).toBe(null);

    await user.hover(screen.getByText('src').parentElement!.querySelector('.tree-loc')!);
    const dirTip = await screen.findByRole('tooltip');
    expect(dirTip.textContent).toContain('Files');
    expect(dirTip.textContent).toContain('2');
    expect(dirTip.textContent).toContain('1,365'); // total lines, 125 + 1240
  });

  const heatOn = (label: string): number =>
    Number(
      (screen.getByText(label).parentElement as HTMLElement | null)?.style.getPropertyValue('--stat-heat') || 0,
    );

  it('shades only the tail of the distribution, hottest at the extreme', async () => {
    renderTree('code');
    await painted();
    // Three counted files: 7, 100, 1200. Only the top quarter is shaded, so the
    // biggest is hot and the smaller two are left plain.
    expect(heatOn('b.ts')).toBe(1);
    expect(heatOn('a.ts')).toBe(0);
    expect(heatOn('README.md')).toBe(0);
  });

  it('heats the low end for a statistic whose low end is the interesting one', async () => {
    renderTree('commentRatio');
    await painted();
    // README.md has no comments at all — that's the end worth looking at.
    expect(heatOn('README.md')).toBe(1);
    expect(heatOn('b.ts')).toBe(0);
  });

  it('paints nothing when the shading toggle is off, but still ranks the rows', async () => {
    renderTree('code', false);
    await painted();
    expect(heatOn('b.ts')).toBe(0);
    expect(document.querySelectorAll('.tree-row[style*="stat-heat"]').length).toBe(0);
    // The numbers are untouched — only the tint is gone.
    expect(numberOn('b.ts')).toBe('1.2k');
    await userEvent.setup().hover(screen.getByText('b.ts').parentElement!.querySelector('.tree-loc')!);
    expect((await screen.findByRole('tooltip')).textContent).toContain('highest here');
  });

  it('ranks directories against directories, not against files', async () => {
    renderTree('code');
    await painted();
    // app (1.3k) and src (1.3k) tie, so neither is an outlier among directories
    // even though both dwarf every file.
    expect(heatOn('app')).toBe(0);
    expect(heatOn('src')).toBe(0);
  });

  it('spells the percentile out on the hover card, so colour is never the only channel', async () => {
    renderTree('code');
    await painted();
    await userEvent.setup().hover(screen.getByText('b.ts').parentElement!.querySelector('.tree-loc')!);
    const tip = await screen.findByRole('tooltip');
    expect(tip.textContent).toContain('highest here');
  });

  it('names a missing scc instead of quietly showing no numbers', async () => {
    installApi({ files: {}, error: 'scc is not installed on the host' });
    renderTree();
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('scc is not installed on the host');
    expect(screen.getByText('scc')).toBeTruthy(); // what to install
    expect(document.querySelectorAll('.tree-loc').length).toBe(0);
    expect(screen.getByText('a.ts')).toBeTruthy(); // the tree itself still works
  });

  it('still renders the tree when the statistics never arrive', async () => {
    installApi(undefined);
    renderTree();
    expect(await screen.findByText('a.ts')).toBeTruthy();
    expect(document.querySelectorAll('.tree-loc').length).toBe(0);
    expect(screen.queryByRole('status')).toBe(null);
  });
});
