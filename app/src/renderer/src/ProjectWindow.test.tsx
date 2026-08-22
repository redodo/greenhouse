import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import type { Config, Project } from './env';
import { makeConfig, makeProject, makeSettings } from './test-fixtures';

// Ctrl/⌘- or middle-clicking a project in the nav rail opens that project in its
// own window (#project=<id> → <App projectId>), which is the same app scoped to
// one project: sidebar + content, no rail, and pinned to its project.

function installApi(projects: Project[], config: Config) {
  const openProjectWindow = vi.fn();
  const saveSettings = vi.fn().mockResolvedValue(undefined);
  let emit: (name: string, data: unknown) => void = () => {};
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue([]),
    listProjects: vi.fn().mockResolvedValue(projects),
    getConfig: vi.fn().mockResolvedValue(config),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    listCodebaseFiles: vi.fn().mockResolvedValue([]),
    listProjectPrs: vi.fn().mockResolvedValue({ prs: [], stale: false }),
    openProjectWindow,
    saveSettings,
    onEvent: vi.fn().mockImplementation((cb: (e: { name: string; data: unknown }) => void) => {
      emit = (name, data) => cb({ name, data });
      return () => {};
    }),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return vi.fn().mockResolvedValue(undefined);
    },
  });
  return { openProjectWindow, saveSettings, emitEvent: (n: string, d: unknown) => emit(n, d) };
}

const p1 = () => makeProject({ id: 'p1', name: 'One', sort_order: 0 });
const p2 = () => makeProject({ id: 'p2', name: 'Two', sort_order: 1 });
const config = () => makeConfig({ settings: makeSettings({ lastProjectId: 'p1' }) });

const projectTitle = (): string | undefined =>
  document.querySelector('.side-head-title .brand')?.textContent ?? undefined;

describe('opening a project in its own window', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
    localStorage.clear();
  });

  it('pops the project out on Ctrl-click and middle-click, without selecting it', async () => {
    const { openProjectWindow } = installApi([p1(), p2()], config());
    render(<App />);
    await waitFor(() => expect(projectTitle()).toBe('One'));

    fireEvent.click((screen.getByText('Two').closest('button') as HTMLElement), { ctrlKey: true });
    expect(openProjectWindow).toHaveBeenLastCalledWith('p2', 'Two');
    // The rail selection stays put: a popout is not a navigation.
    expect(projectTitle()).toBe('One');

    // No fireEvent.auxClick in this Testing Library — build the event by hand.
    fireEvent(
      (screen.getByText('Two').closest('button') as HTMLElement),
      new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }),
    );
    expect(openProjectWindow).toHaveBeenCalledTimes(2);

    fireEvent.click((screen.getByText('Two').closest('button') as HTMLElement));
    await waitFor(() => expect(projectTitle()).toBe('Two'));
    expect(openProjectWindow).toHaveBeenCalledTimes(2);
  });

  it('shows just sidebar + content for its own project, whatever was last open', async () => {
    installApi([p1(), p2()], config());
    render(<App projectId="p2" />);

    await waitFor(() => expect(projectTitle()).toBe('Two'));
    expect(document.querySelector('.nav-rail')).toBeNull();
    expect(document.querySelector('.sidebar')).toBeTruthy();
    expect(document.title).toBe('Two');
  });

  it('leaves the remembered project alone, and closes when its own is deleted', async () => {
    const { saveSettings, emitEvent } = installApi([p1(), p2()], config());
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    render(<App projectId="p2" />);
    await waitFor(() => expect(projectTitle()).toBe('Two'));
    expect(saveSettings).not.toHaveBeenCalled();

    act(() => emitEvent('project:deleted', { projectId: 'p1' }));
    expect(close).not.toHaveBeenCalled();
    act(() => emitEvent('project:deleted', { projectId: 'p2' }));
    expect(close).toHaveBeenCalled();
  });
});
