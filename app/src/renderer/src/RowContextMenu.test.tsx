// Right-clicking a request row (App.tsx's `rowMenu` + context-menu.tsx): the
// menu offers the unread flag in whichever direction the row isn't already in,
// and closes on Escape.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import type { Project, Task } from './env';
import { makeConfig, makeProject, makeSettings, makeTask } from './test-fixtures';

function installDomStubs(): void {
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
}

const PROJECTS: Project[] = [makeProject({ id: 'p1', name: 'Project One', host_gitdir: '/repo/p1' })];

function installApi(tasks: Task[]) {
  const markTaskRead = vi.fn().mockResolvedValue(undefined);
  const markTaskUnread = vi.fn().mockResolvedValue(undefined);
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue(tasks),
    listProjects: vi.fn().mockResolvedValue(PROJECTS),
    getConfig: vi.fn().mockResolvedValue(makeConfig({ settings: makeSettings({ lastProjectId: 'p1' }) })),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    listCodebaseFiles: vi.fn().mockResolvedValue([]),
    markTaskRead,
    markTaskUnread,
    onEvent: vi.fn().mockImplementation(() => () => {}),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return vi.fn().mockResolvedValue(undefined);
    },
  });
  return { markTaskRead, markTaskUnread };
}

const rightClick = (title: string) =>
  act(() => {
    fireEvent.contextMenu(screen.getByText(title), { clientX: 40, clientY: 60 });
  });

describe('request row context menu', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('marks a read request unread', async () => {
    const { markTaskUnread } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    render(<App />);
    await waitFor(() => expect(screen.getByText('Fix the thing')).toBeTruthy());
    rightClick('Fix the thing');
    act(() => {
      screen.getByRole('menuitem', { name: 'Mark as unread' }).click();
    });
    expect(markTaskUnread).toHaveBeenCalledWith('t1');
    expect(screen.queryByRole('menu')).toBeNull(); // closes on pick
  });

  it('offers the other direction for an already-unread request', async () => {
    const { markTaskRead } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 1 }),
    ]);
    render(<App />);
    await waitFor(() => expect(screen.getByText('Fix the thing')).toBeTruthy());
    rightClick('Fix the thing');
    expect(screen.queryByRole('menuitem', { name: 'Mark as unread' })).toBeNull();
    act(() => {
      screen.getByRole('menuitem', { name: 'Mark as read' }).click();
    });
    expect(markTaskRead).toHaveBeenCalledWith('t1');
  });

  it('closes on Escape without touching the request', async () => {
    const { markTaskRead, markTaskUnread } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    render(<App />);
    await waitFor(() => expect(screen.getByText('Fix the thing')).toBeTruthy());
    rightClick('Fix the thing');
    expect(screen.getByRole('menu')).toBeTruthy();
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(markTaskRead).not.toHaveBeenCalled();
    expect(markTaskUnread).not.toHaveBeenCalled();
  });
});
