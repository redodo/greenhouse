// The window's back/forward history (nav-history.ts) and the two title-bar
// buttons that step through it. TitleBar is a sibling of the route rather than a
// child of App (main.tsx), so these cases render the pair the way a window does
// and drive the real buttons.
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import TitleBar from './TitleBar';
import type { Config, Project, Task } from './env';
import { makeConfig, makeProject, makeSettings, makeTask } from './test-fixtures';

function installApi(tasks: Task[], projects: Project[], config: Config) {
  const onEvent = vi.fn().mockReturnValue(() => {});
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue(tasks),
    listProjects: vi.fn().mockResolvedValue(projects),
    getConfig: vi.fn().mockResolvedValue(config),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    listCodebaseFiles: vi.fn().mockResolvedValue([]),
    // Opening a request mounts its conversation, activity feed and review,
    // which read fields off these answers: the catch-all's undefined would
    // throw there. The review is left loading, since no case looks at it.
    getConversation: vi.fn().mockResolvedValue({ messages: [], suggestions: [] }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
    getReview: vi.fn(() => new Promise(() => {})),
    listProjectPrs: vi.fn().mockResolvedValue({ prs: [], stale: false }),
    setTitleBarColors: vi.fn(),
    // Returns its own unsubscribe, like the preload's does: an effect handed a
    // promise as its cleanup throws when the component unmounts.
    onFullScreen: vi.fn(() => () => {}),
    onEvent,
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return vi.fn().mockResolvedValue(undefined);
    },
  });
  return { onEvent };
}

// The window as main.tsx assembles it: the strip above, the app below, both
// inside StrictMode — which under React's development build really does mount,
// unmount and remount them, and the history is kept in refs that outlive all
// three.
function renderWindow() {
  return render(
    <React.StrictMode>
      <TitleBar nav />
      <App />
    </React.StrictMode>,
  );
}

const button = (name: 'Back' | 'Forward'): HTMLButtonElement =>
  screen.getByRole('button', { name }) as HTMLButtonElement;

const openRequest = (title: string): void => {
  fireEvent.click(screen.getByText(title));
};

const openTitle = (): string | undefined =>
  document.querySelector('.task-item.active .ti-title')?.textContent ?? undefined;

const activeTab = (): string | undefined =>
  document.querySelector('.project-tab.active')?.textContent ?? undefined;

const pressAlt = (key: 'ArrowLeft' | 'ArrowRight'): void => {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true }));
  });
};

const CONFIG = makeConfig({ settings: makeSettings({ lastProjectId: 'p1' }) });

describe('back and forward', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
    localStorage.clear();
  });

  it('starts with nowhere to go, and steps back and forward over opened requests', async () => {
    installApi(
      [makeTask({ id: 't1', title: 'First' }), makeTask({ id: 't2', title: 'Second' })],
      [makeProject({ id: 'p1', name: 'One' })],
      CONFIG,
    );
    renderWindow();
    await waitFor(() => expect(screen.getByText('First')).toBeTruthy());

    // Restoring where the window was left is not a navigation: it is one place,
    // and there is nothing behind it.
    expect(button('Back').disabled).toBe(true);
    expect(button('Forward').disabled).toBe(true);

    openRequest('First');
    await waitFor(() => expect(openTitle()).toBe('First'));
    openRequest('Second');
    await waitFor(() => expect(openTitle()).toBe('Second'));
    expect(button('Back').disabled).toBe(false);
    expect(button('Forward').disabled).toBe(true);

    fireEvent.click(button('Back'));
    await waitFor(() => expect(openTitle()).toBe('First'));
    expect(button('Forward').disabled).toBe(false);

    fireEvent.click(button('Forward'));
    await waitFor(() => expect(openTitle()).toBe('Second'));
    expect(button('Forward').disabled).toBe(true);
  });

  it('steps with Alt+← and Alt+→', async () => {
    installApi(
      [makeTask({ id: 't1', title: 'First' }), makeTask({ id: 't2', title: 'Second' })],
      [makeProject({ id: 'p1', name: 'One' })],
      CONFIG,
    );
    renderWindow();
    await waitFor(() => expect(screen.getByText('First')).toBeTruthy());

    openRequest('First');
    await waitFor(() => expect(openTitle()).toBe('First'));
    openRequest('Second');
    await waitFor(() => expect(openTitle()).toBe('Second'));

    pressAlt('ArrowLeft');
    await waitFor(() => expect(openTitle()).toBe('First'));
    pressAlt('ArrowRight');
    await waitFor(() => expect(openTitle()).toBe('Second'));
  });

  it('records the project and the page, not just the open request', async () => {
    installApi(
      [makeTask({ id: 't1', title: 'First', project_id: 'p1' })],
      [
        makeProject({ id: 'p1', name: 'One', sort_order: 0 }),
        makeProject({ id: 'p2', name: 'Two', sort_order: 1 }),
      ],
      CONFIG,
    );
    renderWindow();
    await waitFor(() => expect(screen.getByText('First')).toBeTruthy());

    fireEvent.click(screen.getByTitle('Codebase'));
    await waitFor(() => expect(activeTab()).toBe('Codebase'));
    fireEvent.click(screen.getByLabelText('Two'));
    await waitFor(() => expect(document.querySelector('.side-head-title')?.textContent).toBe('Two'));

    fireEvent.click(button('Back'));
    await waitFor(() => expect(document.querySelector('.side-head-title')?.textContent).toBe('One'));
    expect(activeTab()).toBe('Codebase');

    fireEvent.click(button('Back'));
    await waitFor(() => expect(activeTab()).toBe('Requests'));
    expect(button('Back').disabled).toBe(true);
  });

  it('steps over a request that has been deleted since', async () => {
    const { onEvent } = installApi(
      [
        makeTask({ id: 't1', title: 'First' }),
        makeTask({ id: 't2', title: 'Second' }),
        makeTask({ id: 't3', title: 'Third' }),
      ],
      [makeProject({ id: 'p1', name: 'One' })],
      CONFIG,
    );
    renderWindow();
    await waitFor(() => expect(screen.getByText('First')).toBeTruthy());

    openRequest('First');
    await waitFor(() => expect(openTitle()).toBe('First'));
    openRequest('Second');
    await waitFor(() => expect(openTitle()).toBe('Second'));
    openRequest('Third');
    await waitFor(() => expect(openTitle()).toBe('Third'));

    // 'Second' is deleted while 'Third' is open, the way an untouched draft is
    // dropped the moment it is navigated away from. Every listener gets it, as
    // the main process's broadcast does: the status bar's own widgets register
    // before App does, so which of them is first here is not App's to assume.
    act(() => {
      for (const [listener] of onEvent.mock.calls) {
        (listener as (e: { name: string; data: unknown }) => void)({
          name: 'task:deleted',
          data: { taskId: 't2' },
        });
      }
    });
    // The row is kept mounted for its exit animation, so wait for it to go
    // rather than for the event to have been handled.
    await waitFor(() => expect(screen.queryByText('Second')).toBeNull());

    fireEvent.click(button('Back'));
    await waitFor(() => expect(openTitle()).toBe('First'));
  });

  it('drops what was ahead once you navigate from where back left you', async () => {
    installApi(
      [
        makeTask({ id: 't1', title: 'First' }),
        makeTask({ id: 't2', title: 'Second' }),
        makeTask({ id: 't3', title: 'Third' }),
      ],
      [makeProject({ id: 'p1', name: 'One' })],
      CONFIG,
    );
    renderWindow();
    await waitFor(() => expect(screen.getByText('First')).toBeTruthy());

    openRequest('First');
    await waitFor(() => expect(openTitle()).toBe('First'));
    openRequest('Second');
    await waitFor(() => expect(openTitle()).toBe('Second'));

    fireEvent.click(button('Back'));
    await waitFor(() => expect(openTitle()).toBe('First'));
    expect(button('Forward').disabled).toBe(false);

    openRequest('Third');
    await waitFor(() => expect(openTitle()).toBe('Third'));
    expect(button('Forward').disabled).toBe(true);

    fireEvent.click(button('Back'));
    await waitFor(() => expect(openTitle()).toBe('First'));
  });

  it('is not offered in a window that shows one thing', () => {
    installApi([], [], CONFIG);
    render(<TitleBar />);
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Forward' })).toBeNull();
  });
});
