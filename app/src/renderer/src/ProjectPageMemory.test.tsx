import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import type { Config, Project } from './env';
import { makeConfig, makeProject, makeSettings } from './test-fixtures';

// Which project page is open is remembered on the project row
// (project.last_selected_page), so switching projects and relaunching both land
// on that project's own page instead of carrying one page across all of them.

function installApi(projects: Project[], config: Config) {
  const saveLastSelectedPage = vi.fn().mockResolvedValue(undefined);
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue([]),
    listProjects: vi.fn().mockResolvedValue(projects),
    getConfig: vi.fn().mockResolvedValue(config),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    listCodebaseFiles: vi.fn().mockResolvedValue([]),
    listProjectPrs: vi.fn().mockResolvedValue({ prs: [], stale: false }),
    saveLastSelectedPage,
    onEvent: vi.fn().mockReturnValue(() => {}),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return vi.fn().mockResolvedValue(undefined);
    },
  });
  return { saveLastSelectedPage };
}

const activeTab = (): string | undefined =>
  document.querySelector('.project-tab.active')?.textContent ?? undefined;

describe('the selected project page is remembered per project', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
    localStorage.clear();
  });

  it('restores each project’s own page on switch, and Requests for one never visited', async () => {
    const p1 = makeProject({ id: 'p1', name: 'One', sort_order: 0, last_selected_page: 'codebase' });
    const p2 = makeProject({ id: 'p2', name: 'Two', sort_order: 1, last_selected_page: 'prs' });
    const p3 = makeProject({ id: 'p3', name: 'Three', sort_order: 2, last_selected_page: null });
    installApi([p1, p2, p3], makeConfig({ settings: makeSettings({ lastProjectId: 'p1' }) }));

    render(<App />);
    // Relaunch lands on the page the *restored project* was left on, not on
    // whichever page was last open in any project.
    await waitFor(() => expect(activeTab()).toBe('Codebase'));

    fireEvent.click((screen.getByText('Two').closest('button') as HTMLElement));
    await waitFor(() => expect(activeTab()).toBe('GitHub PRs'));

    fireEvent.click((screen.getByText('Three').closest('button') as HTMLElement));
    await waitFor(() => expect(activeTab()).toBe('Requests'));

    fireEvent.click((screen.getByText('One').closest('button') as HTMLElement));
    await waitFor(() => expect(activeTab()).toBe('Codebase'));
  });

  it('persists a page change on the project row', async () => {
    const p1 = makeProject({ id: 'p1', name: 'One', sort_order: 0, last_selected_page: null });
    const { saveLastSelectedPage } = installApi([p1], makeConfig({ settings: makeSettings({ lastProjectId: 'p1' }) }));

    render(<App />);
    await waitFor(() => expect(activeTab()).toBe('Requests'));

    fireEvent.click(screen.getByTitle('Codebase'));
    await waitFor(() => expect(saveLastSelectedPage).toHaveBeenCalledWith('p1', 'codebase'));
  });

  it('falls back to Requests for a remembered page the project no longer has', async () => {
    // Left on GitHub PRs, then that toggle switched off (or the remote stopped
    // being a GitHub one) — the page isn't there to be restored.
    const p1 = makeProject({ id: 'p1', name: 'One', sort_order: 0, last_selected_page: 'prs', github: null });
    installApi([p1], makeConfig({ settings: makeSettings({ lastProjectId: 'p1' }) }));

    render(<App />);
    await waitFor(() => expect(activeTab()).toBe('Requests'));
    expect(screen.queryByTitle('GitHub PRs')).toBeNull();
  });
});
