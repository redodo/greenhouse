import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import PrList from './PrList';
import type { Project, PullRequest, Task } from './env';
import { makeConfig, makeProject, makeSettings, makeTask } from './test-fixtures';

// Folding a grouped section away is remembered per project and per page
// (collapsed-sections.ts). It used to be one global set, so collapsing Done in
// one project collapsed it in every other project as well.

afterEach(cleanup);

const isCollapsed = (label: string): boolean =>
  !!screen.getByText(label).closest('li')?.classList.contains('collapsed');

function installApi(tasks: Task[], projects: Project[], prs: PullRequest[] = []) {
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue(tasks),
    listProjects: vi.fn().mockResolvedValue(projects),
    getConfig: vi
      .fn()
      .mockResolvedValue(makeConfig({ settings: makeSettings({ lastProjectId: projects[0]?.id }) })),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    listCodebaseFiles: vi.fn().mockResolvedValue([]),
    listProjectPrs: vi.fn().mockResolvedValue({ prs, limit: 50, enabled: true, error: null }),
    onEvent: vi.fn().mockReturnValue(() => {}),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return vi.fn().mockResolvedValue(undefined);
    },
  });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.animate = vi.fn().mockReturnValue({ cancel: vi.fn(), finished: Promise.resolve() });
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
  localStorage.clear();
});

describe('the request list', () => {
  it('folds a section away in one project without folding it in another', async () => {
    const p1 = makeProject({ id: 'p1', name: 'One', sort_order: 0 });
    const p2 = makeProject({ id: 'p2', name: 'Two', sort_order: 1 });
    installApi(
      [
        makeTask({ id: 't1', project_id: 'p1', lifecycle: 'MERGED' }),
        makeTask({ id: 't2', project_id: 'p2', lifecycle: 'MERGED' }),
      ],
      [p1, p2],
    );

    render(<App />);
    await screen.findByText('Done');
    expect(isCollapsed('Done')).toBe(false);

    fireEvent.click(screen.getByText('Done'));
    await waitFor(() => expect(isCollapsed('Done')).toBe(true));

    fireEvent.click(screen.getByText('Two').closest('button') as HTMLElement);
    await waitFor(() => expect(isCollapsed('Done')).toBe(false));

    fireEvent.click(screen.getByText('One').closest('button') as HTMLElement);
    await waitFor(() => expect(isCollapsed('Done')).toBe(true));
  });

  it('folds a section on the first click of a session', async () => {
    const p1 = makeProject({ id: 'p1', name: 'One', sort_order: 0 });
    installApi([makeTask({ id: 't1', project_id: 'p1', lifecycle: 'MERGED' })], [p1]);

    // StrictMode, as src/renderer/main.tsx mounts the app: it runs each state
    // updater twice in development, which is what used to make this first
    // click read back its own localStorage write and undo itself. jsdom does
    // not reproduce that second run for a click, so what fails without the fix
    // is scripts/screenshot-double-click-section.sh in a real renderer; this
    // states the behaviour the fix is for.
    render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
    await screen.findByText('Done');
    expect(isCollapsed('Done')).toBe(false);

    fireEvent.click(screen.getByText('Done'));
    await waitFor(() => expect(isCollapsed('Done')).toBe(true));
    expect(localStorage.getItem('collapsedSections:requests:p1')).toBe('["done"]');
  });

  it('starts from the pre-per-project global set for a project with none of its own', async () => {
    localStorage.setItem('collapsedSections', JSON.stringify(['done']));
    installApi(
      [makeTask({ id: 't1', project_id: 'p1', lifecycle: 'MERGED' })],
      [makeProject({ id: 'p1', name: 'One', sort_order: 0 })],
    );

    render(<App />);
    await screen.findByText('Done');
    expect(isCollapsed('Done')).toBe(true);

    // Unfolding it has to stick: an empty set for this project is stored, not
    // written away as an absent key that would select the global set again.
    fireEvent.click(screen.getByText('Done'));
    await waitFor(() => expect(isCollapsed('Done')).toBe(false));
    expect(localStorage.getItem('collapsedSections:requests:p1')).toBe('[]');
  });
});

describe('the GitHub PRs list', () => {
  const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
    number: 7,
    title: 'Rename two',
    state: 'OPEN',
    isDraft: false,
    createdAt: Date.parse('2026-07-01T10:00:00Z'),
    updatedAt: Date.parse('2026-07-02T10:00:00Z'),
    url: 'https://github.com/acme/widgets/pull/7',
    author: 'someone',
    headRefName: 'rename-two',
    headRefOid: 'head1',
    baseRefName: 'main',
    baseRefOid: 'base1',
    isCrossRepository: false,
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    ...over,
  });

  it('remembers a folded section per project, and separately from the request list', async () => {
    installApi([], [makeProject({ id: 'p1' })], [pr()]);
    const p1 = makeProject({ id: 'p1' });
    const p2 = makeProject({ id: 'p2' });

    const first = render(<PrList project={p1} selected={null} onSelect={() => {}} />);
    await screen.findByText('Open');
    fireEvent.click(screen.getByText('Open'));
    await waitFor(() => expect(isCollapsed('Open')).toBe(true));
    first.unmount();

    // Same project, freshly mounted: still folded.
    const second = render(<PrList project={p1} selected={null} onSelect={() => {}} />);
    await screen.findByText('Open');
    expect(isCollapsed('Open')).toBe(true);
    second.unmount();

    // Another project's PR list is untouched, and so is the request list's own
    // scope — the two pages' section keys are stored apart.
    render(<PrList project={p2} selected={null} onSelect={() => {}} />);
    await screen.findByText('Open');
    expect(isCollapsed('Open')).toBe(false);
    expect(localStorage.getItem('collapsedSections:requests:p1')).toBe(null);
  });
});
