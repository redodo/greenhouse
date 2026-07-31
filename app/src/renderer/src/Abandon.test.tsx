// Abandoning a request: the header's split button (Abandon by default, Delete
// behind the caret) and where an abandoned request lands in the sidebar. The
// point of Abandon is that it's the *reversible* neighbour of Delete, so what's
// pinned here is that the safe action is the default one, that the same button
// undoes it, and that an abandoned request stops asking for the human's
// attention — it sinks to its own section below Done even when it was abandoned
// mid-question, with `waiting_for` still set on the row.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';
import { AbandonMenu } from './RequestDetail';
import type { Config, Project, Task } from './env';
import { makeProject, makeTask } from './test-fixtures';

const CONFIG = {
  accounts: [],
  settings: { lastProjectId: 'p1', lastProjectPage: 'requests', loadingIndicator: 'morph' },
} as unknown as Config;

function installApi(tasks: Task[] = [], projects: Project[] = []) {
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue(tasks),
    listProjects: vi.fn().mockResolvedValue(projects),
    getConfig: vi.fn().mockResolvedValue(CONFIG),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    listCodebaseFiles: vi.fn().mockResolvedValue([]),
    abandonTask: vi.fn().mockResolvedValue(undefined),
    unabandonTask: vi.fn().mockResolvedValue(undefined),
    onEvent: vi.fn().mockReturnValue(() => {}),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return vi.fn().mockResolvedValue(undefined);
    },
  });
  return api;
}

describe('AbandonMenu', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as any).api;
  });

  it('makes Abandon the default and keeps Delete behind the caret', async () => {
    const api = installApi();
    const onDelete = vi.fn();
    render(<AbandonMenu task={makeTask({ id: 't1' })} onDelete={onDelete} />);

    // Nothing destructive is one click away: the visible button is Abandon.
    expect(screen.getByRole('button', { name: 'Abandon' })).toBeTruthy();
    expect(screen.queryByText(/Delete/)).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Abandon' }));
    expect(api.abandonTask).toHaveBeenCalledWith('t1');
    expect(onDelete).not.toHaveBeenCalled();

    // Delete lives in the dropdown, and still routes to the confirm dialog.
    await userEvent.click(screen.getByTitle('More request options'));
    await userEvent.click(screen.getByRole('menuitem', { name: /Delete request…/ }));
    expect(onDelete).toHaveBeenCalled();
  });

  it('offers Unabandon on an abandoned request', async () => {
    const api = installApi();
    render(<AbandonMenu task={makeTask({ id: 't1', lifecycle: 'ABANDONED' })} onDelete={vi.fn()} />);

    await userEvent.click(screen.getByRole('button', { name: 'Unabandon' }));
    expect(api.unabandonTask).toHaveBeenCalledWith('t1');
    expect(api.abandonTask).not.toHaveBeenCalled();
  });

  it('leaves an integrated request its plain Delete button', () => {
    installApi();
    render(<AbandonMenu task={makeTask({ id: 't1', lifecycle: 'MERGED' })} onDelete={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Abandon' })).toBeNull();
  });
});

describe('the sidebar’s Abandoned section', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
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
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as any).api;
  });

  it('sorts below Done and takes precedence over “needs you”', async () => {
    const tasks = [
      makeTask({ id: 't-active', title: 'still working', project_id: 'p1', lifecycle: 'WORKING' }),
      makeTask({ id: 't-done', title: 'landed', project_id: 'p1', lifecycle: 'MERGED' }),
      // Abandoned mid-question: the row still carries waiting_for='human', which
      // would otherwise file it under "Needs you" — the one thing it no longer does.
      makeTask({
        id: 't-gone',
        title: 'given up on',
        project_id: 'p1',
        lifecycle: 'ABANDONED',
        waiting_for: 'human',
      }),
    ];
    installApi(tasks, [makeProject({ id: 'p1', name: 'Project One', host_gitdir: '/repo/p1' })]);

    await act(async () => {
      render(<App />);
    });
    await screen.findByText('Abandoned');

    const rows = Array.from(document.querySelectorAll('.task-list li')).map((li) =>
      (li.textContent || '').trim(),
    );
    const at = (s: string) => rows.findIndex((r) => r.startsWith(s));
    expect(at('In progress')).toBeLessThan(at('Done'));
    expect(at('Done')).toBeLessThan(at('Abandoned'));
    expect(at('given up on')).toBeGreaterThan(at('Abandoned'));
    expect(rows.some((r) => r.startsWith('Needs you'))).toBe(false);
  });
});
