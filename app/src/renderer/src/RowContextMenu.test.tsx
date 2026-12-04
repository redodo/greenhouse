// Right-clicking a request row (App.tsx's `rowMenu`/`rowMenuItems` +
// context-menu.tsx): the menu offers Pause or Resume while there is an agent to
// freeze, the popout, the request's live view when the project has one to
// run, the unread flag in whichever direction the row isn't
// already in, plus Rename (which turns the row's label into a text field, on a
// draft as well as on a request that has started), plus Abandon and Delete —
// both behind their confirmation — and closes on Escape, and while it is open the row it was opened on stays marked
// (`ctx-target`). Plus the nav rail's own menu
// (`projectMenu`/`projectMenuItems`), which marks its project the same way and
// offers Pause/Resume over every request of that project at once, a compose
// window for a new request against it, the popout, the project's settings and
// deleting the project.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import DraftDetail from './DraftDetail';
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

const PROJECTS: Project[] = [
  makeProject({ id: 'p1', name: 'Project One', host_gitdir: '/repo/p1' }),
  makeProject({ id: 'p2', name: 'Project Two', host_gitdir: '/repo/p2', sort_order: 1 }),
];

function installApi(tasks: Task[], opts: { liveView?: boolean } = {}) {
  const markTaskRead = vi.fn().mockResolvedValue(undefined);
  const markTaskUnread = vi.fn().mockResolvedValue(undefined);
  const abandonTask = vi.fn().mockResolvedValue(undefined);
  const unabandonTask = vi.fn().mockResolvedValue(undefined);
  const deleteTask = vi.fn().mockResolvedValue(undefined);
  const deleteProject = vi.fn().mockResolvedValue(undefined);
  const pauseTask = vi.fn().mockResolvedValue(undefined);
  const resumeTask = vi.fn().mockResolvedValue(undefined);
  const openTaskWindow = vi.fn();
  const renameTask = vi.fn().mockResolvedValue(undefined);
  const openProjectWindow = vi.fn();
  const createDraft = vi.fn().mockResolvedValue('d2');
  const openProjectFolder = vi.fn().mockResolvedValue(true);
  const openProjectTerminal = vi.fn().mockResolvedValue(true);
  // What the orchestrator answers for the row the menu is opening on. Off by
  // default, which is every project that commits no `.greenhouse/live-view.json`,
  // and so the menu every other test in this file expects.
  const liveViewAvailability = vi.fn().mockResolvedValue({
    taskId: 't1',
    available: !!opts.liveView,
    reason: opts.liveView ? null : 'this project has no .greenhouse/live-view.json',
    phase: 'idle',
    kind: opts.liveView ? 'web' : null,
    url: null,
    error: null,
    local: false,
  });
  const openLiveView = vi.fn().mockResolvedValue({
    taskId: 't1',
    phase: 'live',
    kind: 'web',
    url: 'http://127.0.0.1:20000/',
    error: null,
  });
  const openExternal = vi.fn().mockResolvedValue(true);
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue(tasks),
    listProjects: vi.fn().mockResolvedValue(PROJECTS),
    getConfig: vi.fn().mockResolvedValue(makeConfig({ settings: makeSettings({ lastProjectId: 'p1' }) })),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    listCodebaseFiles: vi.fn().mockResolvedValue([]),
    // Opening a request mounts its conversation and activity feed, which read
    // fields off these answers: the catch-all's undefined would throw there.
    getConversation: vi.fn().mockResolvedValue({ messages: [], suggestions: [] }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
    markTaskRead,
    markTaskUnread,
    abandonTask,
    unabandonTask,
    deleteTask,
    deleteProject,
    pauseTask,
    resumeTask,
    openTaskWindow,
    renameTask,
    openProjectWindow,
    createDraft,
    openProjectFolder,
    openProjectTerminal,
    liveViewAvailability,
    openLiveView,
    openExternal,
    onEvent: vi.fn().mockImplementation(() => () => {}),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return vi.fn().mockResolvedValue(undefined);
    },
  });
  return {
    markTaskRead,
    markTaskUnread,
    abandonTask,
    unabandonTask,
    deleteTask,
    deleteProject,
    pauseTask,
    resumeTask,
    openTaskWindow,
    renameTask,
    openProjectWindow,
    createDraft,
    openProjectFolder,
    openProjectTerminal,
    liveViewAvailability,
    openLiveView,
    openExternal,
  };
}

/** Right-clicks a project in the nav rail, by the initials on its avatar. */
const rightClickProject = async (name: string) => {
  const item = await waitFor(() => {
    const found = Array.from(document.querySelectorAll('.rail-projects .project-item')).find(
      (el) => el.getAttribute('aria-label') === name,
    );
    if (!found) throw new Error(`no rail item for ${name}`);
    return found as HTMLElement;
  });
  act(() => {
    fireEvent.contextMenu(item, { clientX: 12, clientY: 80 });
  });
  return item;
};

/** A request's title in the sidebar. Scoped to the list because a running
    request's title is also on its card in the project overview, which is what
    the pane shows while no request is selected. */
const rowTitle = (title: string): HTMLElement =>
  within(document.querySelector('.task-list') as HTMLElement).getByText(title);

/** Right-clicks a request row by its title, and waits for the menu. The wait is
    the point: the menu's first item is offered only on a request with a Live
    Revision to open, and App.tsx asks the orchestrator that before it opens the
    menu rather than growing an item under the pointer afterwards. */
const rightClick = async (title: string): Promise<HTMLElement> => {
  fireEvent.contextMenu(rowTitle(title), { clientX: 40, clientY: 60 });
  return await screen.findByRole('menu');
};

describe('request row context menu', () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    localStorage.clear();
  });

  // The item under the popout, on a request whose own revision the project knows
  // how to run (design/live-revision-spike.md §5.3). It opens the same window the
  // request header's Live Revision button does, without opening the request.
  it('offers the live view under the popout, and opens its page in the browser once it answers', async () => {
    const { openLiveView, liveViewAvailability, openExternal } = installApi(
      [makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing' })],
      { liveView: true },
    );
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    expect(liveViewAvailability).toHaveBeenCalledWith('t1');
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent).slice(0, 2)).toEqual(['Open in new window', 'Open live view']);
    expect(items[1].querySelector('.mm-accel')?.textContent).toBe('l');
    act(() => {
      items[1].click();
    });
    expect(openLiveView).toHaveBeenCalledWith('t1');
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith('http://127.0.0.1:20000/'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('leaves it out when the project has no live view', async () => {
    // A menu of plain items drops what it cannot offer rather than disabling it
    // (context-menu.tsx), so the reason lives on the request header's button,
    // which stays visible and says why in its tooltip.
    installApi([makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing' })]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    expect(screen.queryByRole('menuitem', { name: 'Open live view' })).toBeNull();
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent).slice(0, 2)).toEqual([
      'Open in new window',
      'Mark as unread',
    ]);
  });

  it('pops the request out into its own window', async () => {
    const { openTaskWindow } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    act(() => {
      screen.getByRole('menuitem', { name: 'Open in new window' }).click();
    });
    expect(openTaskWindow).toHaveBeenCalledWith('t1');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('marks a read request unread', async () => {
    const { markTaskUnread } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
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
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    expect(screen.queryByRole('menuitem', { name: 'Mark as unread' })).toBeNull();
    act(() => {
      screen.getByRole('menuitem', { name: 'Mark as read' }).click();
    });
    expect(markTaskRead).toHaveBeenCalledWith('t1');
  });

  // Pause and Resume: the pane header's pair, offered from the row so a working
  // agent can be frozen without opening it first. They lead the menu bar a Live
  // Revision above them, and only one of the two is ever in it.
  it('pauses a working request from the top of its menu', async () => {
    const { pauseTask } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', lifecycle: 'WORKING', run_state: 'running' }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    const items = screen.getAllByRole('menuitem');
    expect(items[0].textContent).toBe('Pause');
    expect(items[0].querySelector('.mm-accel')?.textContent).toBe('P');
    expect(screen.queryByRole('menuitem', { name: 'Resume' })).toBeNull();
    act(() => {
      items[0].click();
    });
    expect(pauseTask).toHaveBeenCalledWith('t1');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('offers Resume, on its own letter, once the request is paused', async () => {
    const { resumeTask, pauseTask } = installApi([
      makeTask({
        id: 't1',
        project_id: 'p1',
        title: 'Fix the thing',
        lifecycle: 'WORKING',
        run_state: 'running',
        paused: 1,
      }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    expect(screen.getAllByRole('menuitem')[0].textContent).toBe('Resume');
    expect(screen.queryByRole('menuitem', { name: 'Pause' })).toBeNull();
    act(() => {
      fireEvent.keyDown(window, { key: 'r' });
    });
    expect(resumeTask).toHaveBeenCalledWith('t1');
    expect(pauseTask).not.toHaveBeenCalled();
  });

  // 'r' can only mean one item at a time, and while Resume is up it means
  // Resume, so the unread flag underlines a letter that still does something.
  it('hands the unread flag its own letter while Resume holds r', async () => {
    const { resumeTask, markTaskRead } = installApi([
      makeTask({
        id: 't1',
        project_id: 'p1',
        title: 'Fix the thing',
        lifecycle: 'WORKING',
        run_state: 'running',
        paused: 1,
        unread: 1,
      }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    const read = screen.getByRole('menuitem', { name: 'Mark as read' });
    expect(read.querySelector('.mm-accel')?.textContent).toBe('M');
    act(() => {
      fireEvent.keyDown(window, { key: 'r' });
    });
    expect(resumeTask).toHaveBeenCalledWith('t1');
    expect(markTaskRead).not.toHaveBeenCalled();
  });

  it('offers neither when no turn is running to freeze', async () => {
    installApi([
      makeTask({
        id: 't1',
        project_id: 'p1',
        title: 'Fix the thing',
        lifecycle: 'AWAITING_REVIEW',
        run_state: 'idle',
      }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    expect(screen.queryByRole('menuitem', { name: 'Pause' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Resume' })).toBeNull();
    expect(screen.getAllByRole('menuitem')[0].textContent).toBe('Open in new window');
  });

  // Same rule as the pane's header, which hides its own ⏸/▶ for these: an
  // integrated or abandoned request has no agent left to freeze or thaw.
  it('keeps both off an abandoned request, even a paused one', async () => {
    installApi([
      makeTask({
        id: 't1',
        project_id: 'p1',
        title: 'Fix the thing',
        lifecycle: 'ABANDONED',
        run_state: 'running',
        paused: 1,
      }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    expect(screen.queryByRole('menuitem', { name: 'Pause' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Resume' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Unabandon' })).toBeTruthy();
  });

  // Every action is drawn as well as named (context-menu.tsx's `icon`), in both
  // menus and whichever items the state puts in them: one glyph per item, so
  // the column down the left has no gap in it, and each of them hidden from
  // assistive tech so what a screen reader announces is still the bare title.
  it('gives every item in either menu exactly one glyph', async () => {
    installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', lifecycle: 'WORKING', run_state: 'running' }),
      makeTask({ id: 't2', project_id: 'p1', title: 'A shelved thing', lifecycle: 'ABANDONED' }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    const glyphs = () =>
      screen.getAllByRole('menuitem').map((item) => {
        const icons = item.querySelectorAll('.mm-icon');
        return `${icons.length}:${icons[0]?.querySelectorAll('svg').length}:${icons[0]?.getAttribute('aria-hidden')}`;
      });

    await rightClick('Fix the thing'); // Pause, popout, the unread flag, Rename, Abandon, Delete
    expect(glyphs()).toEqual(Array(6).fill('1:1:true'));
    fireEvent.keyDown(window, { key: 'Escape' });

    await rightClick('A shelved thing'); // the popout, the unread flag, Rename, Unabandon, Delete
    expect(glyphs()).toEqual(Array(5).fill('1:1:true'));
    fireEvent.keyDown(window, { key: 'Escape' });

    // Pause, new request, popout, folder, terminal, Configure, Delete
    await rightClickProject('Project One');
    expect(glyphs()).toEqual(Array(7).fill('1:1:true'));
  });

  it('closes on Escape without touching the request', async () => {
    const { markTaskRead, markTaskUnread } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    expect(screen.getByRole('menu')).toBeTruthy();
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(markTaskRead).not.toHaveBeenCalled();
    expect(markTaskUnread).not.toHaveBeenCalled();
  });

  it('abandons a request only once the confirmation is answered', async () => {
    const { abandonTask } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', lifecycle: 'WORKING' }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    act(() => {
      screen.getByRole('menuitem', { name: 'Abandon…' }).click();
    });
    expect(abandonTask).not.toHaveBeenCalled(); // the dialog first
    await screen.findByText('Abandon this request?');
    await act(async () => {
      screen.getByRole('button', { name: 'Abandon' }).click();
    });
    expect(abandonTask).toHaveBeenCalledWith('t1');
    await waitFor(() => expect(screen.queryByText('Abandon this request?')).toBeNull());
  });

  it('lets the confirmation be cancelled without deleting', async () => {
    const { deleteTask } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', lifecycle: 'WORKING' }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    act(() => {
      screen.getByRole('menuitem', { name: 'Delete request…' }).click();
    });
    await screen.findByText('Delete this request?');
    act(() => {
      screen.getByRole('button', { name: 'Cancel' }).click();
    });
    expect(deleteTask).not.toHaveBeenCalled();
    expect(screen.queryByText('Delete this request?')).toBeNull();
  });

  it('deletes once confirmed', async () => {
    const { deleteTask } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', lifecycle: 'WORKING' }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    act(() => {
      screen.getByRole('menuitem', { name: 'Delete request…' }).click();
    });
    await screen.findByText('Delete this request?');
    await act(async () => {
      screen.getByRole('button', { name: 'Delete' }).click();
    });
    expect(deleteTask).toHaveBeenCalledWith('t1');
  });

  it('offers Unabandon instead of Abandon on an abandoned request', async () => {
    const { unabandonTask } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', lifecycle: 'ABANDONED' }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    expect(screen.queryByRole('menuitem', { name: 'Abandon…' })).toBeNull();
    act(() => {
      screen.getByRole('menuitem', { name: 'Unabandon' }).click();
    });
    // Restoring throws nothing away, so it goes straight through, like the header's.
    expect(unabandonTask).toHaveBeenCalledWith('t1');
  });

  // The project menu's own Pause/Resume: the row menu's pair, over every
  // request of the project that was right-clicked at once. Each names how many
  // requests it means and which state they're in, and is only there when that
  // count is nonzero, so an idle project offers neither — which is what the
  // popout test below reads back as the whole menu. They sit directly under Add
  // new request, which is always the first item.
  it('pauses every working request of the project from its menu', async () => {
    const { pauseTask } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', lifecycle: 'WORKING', run_state: 'running' }),
      makeTask({ id: 't2', project_id: 'p1', title: 'Fix the other thing', lifecycle: 'WORKING', run_state: 'running' }),
      // Idle, so not counted — and neither is the other project's own.
      makeTask({ id: 't3', project_id: 'p1', title: 'Fix a third thing', lifecycle: 'AWAITING_REVIEW' }),
      makeTask({ id: 't4', project_id: 'p2', title: 'Elsewhere', lifecycle: 'WORKING', run_state: 'running' }),
    ]);
    render(<App />);
    await rightClickProject('Project One');
    const items = screen.getAllByRole('menuitem');
    expect(items[0].textContent).toBe('Add new request');
    expect(items[1].textContent).toBe('Pause 2 running requests');
    expect(items[1].querySelector('.mm-accel')?.textContent).toBe('P');
    expect(screen.queryByRole('menuitem', { name: /^Resume/ })).toBeNull();
    act(() => {
      items[1].click();
    });
    expect(pauseTask.mock.calls.map((c) => c[0])).toEqual(['t1', 't2']);
  });

  it('counts and thaws only the paused ones, on r, under Pause', async () => {
    const { resumeTask, pauseTask } = installApi([
      makeTask({
        id: 't1',
        project_id: 'p1',
        title: 'Fix the thing',
        lifecycle: 'WORKING',
        run_state: 'running',
        paused: 1,
      }),
      makeTask({ id: 't2', project_id: 'p1', title: 'Fix the other thing', lifecycle: 'WORKING', run_state: 'running' }),
    ]);
    render(<App />);
    await rightClickProject('Project One');
    // Both, since the project is doing both — Pause first, under Add new
    // request, and one of each reads as one *request* rather than one requests.
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent).slice(0, 3)).toEqual([
      'Add new request',
      'Pause 1 running request',
      'Resume 1 paused request',
    ]);
    act(() => {
      fireEvent.keyDown(window, { key: 'r' }); // 'New request' globally
    });
    expect(resumeTask.mock.calls.map((c) => c[0])).toEqual(['t1']);
    expect(pauseTask).not.toHaveBeenCalled();
  });

  // Same rule as a row's own pair: an integrated or abandoned request has no
  // agent left to freeze or thaw, whatever its columns still say.
  it('leaves integrated and abandoned requests out of both counts', async () => {
    installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', lifecycle: 'MERGED', run_state: 'running' }),
      makeTask({
        id: 't2',
        project_id: 'p1',
        title: 'Fix the other thing',
        lifecycle: 'ABANDONED',
        run_state: 'running',
        paused: 1,
      }),
    ]);
    render(<App />);
    await rightClickProject('Project One');
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent).slice(0, 2)).toEqual([
      'Add new request',
      'Open in new window',
    ]);
  });

  // Filing against the project under the pointer, which needn't be the selected
  // one — the sidebar's own New request button can only ever file against the
  // selected project, so this is the item that composes for another one without
  // switching to it. 'n' reaches it, and what opens is a draft in a window of its
  // own (drafts.ts's openDraftWindow) rather than a draft in the pane.
  it('opens a draft in its own window for the project that was right-clicked', async () => {
    const { createDraft, openTaskWindow } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    render(<App />);
    await rightClickProject('Project Two');
    const item = screen.getByRole('menuitem', { name: 'Add new request' });
    expect(item.querySelector('.mm-accel')?.textContent).toBe('n');
    act(() => {
      fireEvent.keyDown(window, { key: 'n' });
    });
    expect(createDraft).toHaveBeenCalledWith('p2');
    await waitFor(() => expect(openTaskWindow).toHaveBeenCalledWith('d2', { form: true }));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('pops a rail project out into its own window', async () => {
    const { openProjectWindow } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    render(<App />);
    await rightClickProject('Project One');
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'Add new request',
      'Open in new window',
      'Open folder',
      'Open in terminal',
      'Configure…',
      'Delete project…',
    ]);
    act(() => {
      items[1].click();
    });
    expect(openProjectWindow).toHaveBeenCalledWith('p1', 'Project One');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  // The repo the human works in, handed to their file manager. Which directory
  // that is stays main's to resolve, so the renderer only names the project it
  // was opened on — and that's the right-clicked one, not the selected one.
  it('opens the folder of the project that was right-clicked', async () => {
    const { openProjectFolder } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    render(<App />);
    await rightClickProject('Project Two');
    const item = screen.getByRole('menuitem', { name: 'Open folder' });
    expect(item.querySelector('.mm-accel')?.textContent).toBe('f');
    await act(async () => {
      fireEvent.keyDown(window, { key: 'f' });
    });
    expect(openProjectFolder).toHaveBeenCalledWith('p2');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  // The same directory, handed to the emulator instead of the file manager. The
  // project it means is the right-clicked one here too, and 't' is the letter
  // that reaches it.
  it('opens a terminal in the folder of the project that was right-clicked', async () => {
    const { openProjectTerminal } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    render(<App />);
    await rightClickProject('Project Two');
    const item = screen.getByRole('menuitem', { name: 'Open in terminal' });
    expect(item.querySelector('.mm-accel')?.textContent).toBe('t');
    await act(async () => {
      fireEvent.keyDown(window, { key: 't' });
    });
    expect(openProjectTerminal).toHaveBeenCalledWith('p2');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  // An emulator that isn't installed is this item's own way of failing, on top
  // of the moved repo the folder can hit: the template naming it is the human's
  // setting, so the reason has to reach them rather than being swallowed.
  it('says why no terminal opened', async () => {
    const { openProjectTerminal } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    openProjectTerminal.mockRejectedValue(
      new Error(
        "Error invoking remote method 'open-project-terminal': Error: could not launch `x-terminal-emulator`: not found",
      ),
    );
    render(<App />);
    await rightClickProject('Project One');
    await act(async () => {
      screen.getByRole('menuitem', { name: 'Open in terminal' }).click();
    });
    expect(await screen.findByText('Opening the terminal failed.')).toBeTruthy();
    expect(screen.getByText('could not launch `x-terminal-emulator`: not found')).toBeTruthy();
  });

  // Nothing opening is the one failure the rail can't show by itself: the menu
  // has closed and no dialog was involved, so the reason lands in the detail
  // pane (action-error.tsx) instead of being lost. A repo moved out from under
  // the project is the likely one, and its rejection arrives in the shape a
  // real invoke rejects in — Electron's own frame around the reason.
  it('says why the folder did not open, without the IPC frame around it', async () => {
    const { openProjectFolder } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    openProjectFolder.mockRejectedValue(
      new Error(
        "Error invoking remote method 'open-project-folder': Error: cannot locate a git repo at or above /repo/p1",
      ),
    );
    render(<App />);
    await rightClickProject('Project One');
    await act(async () => {
      screen.getByRole('menuitem', { name: 'Open folder' }).click();
    });
    expect(await screen.findByText('Opening the folder failed.')).toBeTruthy();
    expect(screen.getByText('cannot locate a git repo at or above /repo/p1')).toBeTruthy();
    act(() => {
      screen.getByText('Dismiss').click();
    });
    expect(screen.queryByText('Opening the folder failed.')).toBeNull();
  });

  // 'c' opens Configuration globally, so this also pins down that the menu's
  // own meaning for the letter wins for as long as the menu is up.
  it('opens the settings of the project that was right-clicked, not the open one', async () => {
    installApi([makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 })]);
    render(<App />);
    await rightClickProject('Project Two');
    expect(screen.getByRole('menuitem', { name: 'Configure…' }).querySelector('.mm-accel')?.textContent).toBe('C');
    await act(async () => {
      fireEvent.keyDown(window, { key: 'c' });
    });

    await screen.findByText('Project settings');
    expect(screen.queryByText('Configuration')).toBeNull(); // not the app-level one
    expect(screen.getByDisplayValue('Project Two')).toBeTruthy();
    expect(screen.getByText('/repo/p2')).toBeTruthy();
    // …and the sidebar is still showing the project it was showing.
    expect(document.querySelector('.side-head-title .brand')?.textContent).toBe('Project One');
  });

  it('deletes a project only once the confirmation is answered', async () => {
    const { deleteProject } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
      makeTask({ id: 't2', project_id: 'p1', title: 'Fix the other thing', unread: 0 }),
    ]);
    render(<App />);
    await rightClickProject('Project One');
    act(() => {
      screen.getByRole('menuitem', { name: 'Delete project…' }).click();
    });
    expect(deleteProject).not.toHaveBeenCalled(); // the dialog first
    // Naming the project, and what goes with it — the settings modal's question.
    await screen.findByText('Delete “Project One”?');
    expect(screen.getByText(/including all 2 of its requests/)).toBeTruthy();

    act(() => {
      screen.getByRole('button', { name: 'Cancel' }).click();
    });
    expect(deleteProject).not.toHaveBeenCalled();
    expect(screen.queryByText('Delete “Project One”?')).toBeNull();

    await rightClickProject('Project One');
    act(() => {
      screen.getByRole('menuitem', { name: 'Delete project…' }).click();
    });
    await act(async () => {
      screen.getByRole('button', { name: 'Delete project' }).click();
    });
    expect(deleteProject).toHaveBeenCalledWith('p1');
  });

  // Nothing behind the dialog would carry the failure — the rail item it was
  // asked from is still there, but says nothing.
  it('keeps the delete confirmation up, saying why, when the delete fails', async () => {
    const { deleteProject } = installApi([]);
    deleteProject.mockRejectedValueOnce(new Error('container still running'));
    render(<App />);
    await rightClickProject('Project Two');
    act(() => {
      screen.getByRole('menuitem', { name: 'Delete project…' }).click();
    });
    await act(async () => {
      screen.getByRole('button', { name: 'Delete project' }).click();
    });
    expect(await screen.findByText('✕ container still running')).toBeTruthy();
    expect(screen.getByText('Delete “Project Two”?')).toBeTruthy();
  });

  // The pointer is over the menu by the time it is up, so nothing else says
  // which row the menu belongs to — see `.task-item.ctx-target` in styles.css.
  it('marks the row (and only that row) for as long as its menu is open', async () => {
    installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
      makeTask({ id: 't2', project_id: 'p1', title: 'Fix the other thing', unread: 0 }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    const rowOf = (title: string) => screen.getByText(title).closest('.task-item')!;
    await rightClick('Fix the thing');
    expect(rowOf('Fix the thing').classList.contains('ctx-target')).toBe(true);
    expect(rowOf('Fix the other thing').classList.contains('ctx-target')).toBe(false);
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(rowOf('Fix the thing').classList.contains('ctx-target')).toBe(false);
  });

  it('marks the rail project its menu is open on', async () => {
    installApi([makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 })]);
    render(<App />);
    const project = await rightClickProject('Project One');
    expect(project.classList.contains('ctx-target')).toBe(true);
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(project.classList.contains('ctx-target')).toBe(false);
  });

  // The accelerators (context-menu.tsx's `accel`). 'r' and 'u' are New request
  // and the usage peek globally, so the point of the capture-phase listener is
  // that the menu's meaning wins while it is open.
  it('picks an item by its underlined letter, ahead of the app\'s own shortkeys', async () => {
    const { markTaskUnread, openTaskWindow } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());

    await rightClick('Fix the thing');
    // Underlined on the meaningful word, not the first match ("new").
    const item = screen.getByRole('menuitem', { name: 'Open in new window' });
    expect(item.querySelector('.mm-accel')?.textContent).toBe('w');
    act(() => {
      fireEvent.keyDown(window, { key: 'w' });
    });
    expect(openTaskWindow).toHaveBeenCalledWith('t1');
    expect(screen.queryByRole('menu')).toBeNull();

    await rightClick('Fix the thing');
    act(() => {
      fireEvent.keyDown(window, { key: 'u' });
    });
    expect(markTaskUnread).toHaveBeenCalledWith('t1');
  });

  it('holds the key back from the shortkey underneath it', async () => {
    installApi([makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 1 })]);
    const global = vi.fn();
    window.addEventListener('keydown', global);
    try {
      render(<App />);
      await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
      await rightClick('Fix the thing');
      act(() => {
        fireEvent.keyDown(window, { key: 'r' }); // 'New request' globally
      });
      expect(global).not.toHaveBeenCalled();
      // …and a letter no item claims still reaches it.
      act(() => {
        fireEvent.keyDown(window, { key: 'c' });
      });
      expect(global).toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', global);
    }
  });

  it('leaves a modified chord alone, so Ctrl/⌘ combos still work over the menu', async () => {
    const { deleteTask } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', lifecycle: 'WORKING' }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    act(() => {
      fireEvent.keyDown(window, { key: 'd', ctrlKey: true });
    });
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.queryByText('Delete this request?')).toBeNull();
    expect(deleteTask).not.toHaveBeenCalled();
  });

  // A scroll only reaches the menu because scroll events don't bubble, so
  // context-menu.tsx has to listen in the capture phase, where it hears every
  // scroller in the window. The request's container-image build log follows its
  // own tail as podman prints (build-log.tsx), which is a scroll a few times a
  // second in the pane beside the list, and it used to shut the menu.
  const stubRect = (el: Element, r: { left: number; top: number; right: number; bottom: number }) => {
    el.getBoundingClientRect = () =>
      ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top }) as DOMRect;
  };

  it('survives a build log following its tail in the pane beside the list', async () => {
    installApi([makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', lifecycle: 'WORKING' })]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing'); // at (40, 60), over the sidebar

    // The box the build prints into, where it really lives: inside the detail
    // pane, well to the right of the row the menu belongs to.
    const log = document.createElement('pre');
    log.className = 'activity-build-log';
    document.querySelector('.detail')!.appendChild(log);
    stubRect(log, { left: 320, top: 200, right: 1200, bottom: 460 });

    act(() => {
      fireEvent.scroll(log);
    });
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('still closes when the list the row is in scrolls out from under it', async () => {
    installApi([makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', lifecycle: 'WORKING' })]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');

    const list = document.querySelector('.task-list')!;
    stubRect(list, { left: 0, top: 40, right: 280, bottom: 800 }); // covers (40, 60)
    act(() => {
      fireEvent.scroll(list);
    });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keeps Abandon off an integrated request, which has nothing left to abandon', async () => {
    installApi([makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', lifecycle: 'MERGED' })]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    expect(screen.queryByRole('menuitem', { name: 'Abandon…' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Delete request…' })).toBeTruthy();
  });

  // Rename: the row's label becomes a text field in place (App.tsx's
  // RowRenameInput), committing on Enter or on losing focus and abandoning on
  // Escape.
  const startRenaming = async (title: string): Promise<HTMLInputElement> => {
    await rightClick(title);
    act(() => {
      screen.getByRole('menuitem', { name: 'Rename…' }).click();
    });
    return await waitFor(() => {
      const input = document.querySelector('.ti-title-edit');
      if (!input) throw new Error('no rename field');
      return input as HTMLInputElement;
    });
  };

  it('renames a request in place, from its own row', async () => {
    const { renameTask } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing' }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    const input = await startRenaming('Fix the thing');
    expect(input.value).toBe('Fix the thing'); // the field opens on the title it replaced
    act(() => {
      fireEvent.change(input, { target: { value: 'Fix the other thing' } });
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(renameTask).toHaveBeenCalledWith('t1', 'Fix the other thing');
    await waitFor(() => expect(document.querySelector('.ti-title-edit')).toBeNull());
  });

  it('sits between the unread flag and the two that give up on the request', async () => {
    installApi([makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing' })]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    await rightClick('Fix the thing');
    expect(screen.getAllByRole('menuitem').map((i) => i.getAttribute('aria-label'))).toEqual([
      'Open in new window',
      'Mark as unread',
      'Rename…',
      'Abandon…',
      'Delete request…',
    ]);
  });

  it('commits the edit when the field loses focus', async () => {
    const { renameTask } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing' }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    const input = await startRenaming('Fix the thing');
    act(() => {
      fireEvent.change(input, { target: { value: '  Renamed by blur  ' } });
      fireEvent.blur(input);
    });
    expect(renameTask).toHaveBeenCalledWith('t1', 'Renamed by blur'); // trimmed
  });

  it('abandons the edit on Escape, and writes nothing on the blur that follows', async () => {
    const { renameTask } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing' }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    const input = await startRenaming('Fix the thing');
    act(() => {
      fireEvent.change(input, { target: { value: 'Never mind' } });
      fireEvent.keyDown(input, { key: 'Escape' });
      fireEvent.blur(input);
    });
    expect(renameTask).not.toHaveBeenCalled();
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
  });

  it('writes nothing when the title is left alone or emptied', async () => {
    const { renameTask } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing' }),
    ]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    const untouched = await startRenaming('Fix the thing');
    act(() => {
      fireEvent.keyDown(untouched, { key: 'Enter' });
    });
    expect(renameTask).not.toHaveBeenCalled();

    const input = await startRenaming('Fix the thing');
    act(() => {
      fireEvent.change(input, { target: { value: '   ' } });
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(renameTask).not.toHaveBeenCalled(); // an empty title would leave the row nameless
  });

  it('keeps a click in the field from selecting the request underneath it', async () => {
    installApi([makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing' })]);
    render(<App />);
    await waitFor(() => expect(rowTitle('Fix the thing')).toBeTruthy());
    const input = await startRenaming('Fix the thing');
    act(() => {
      fireEvent.click(input);
    });
    expect(document.querySelector('.task-item.active')).toBeNull();
    expect(document.querySelector('.ti-title-edit')).toBeTruthy();
  });

  it('renames a draft too, keeping its placeholder while the field is empty', async () => {
    const { renameTask } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: '', lifecycle: 'DRAFT' }),
    ]);
    render(<App />);
    await waitFor(() => expect(screen.getByText('untitled draft')).toBeTruthy());
    await rightClick('untitled draft');
    act(() => {
      screen.getByRole('menuitem', { name: 'Rename…' }).click();
    });
    const input = await waitFor(() => {
      const el = document.querySelector('.ti-title-edit');
      if (!el) throw new Error('no rename field');
      return el as HTMLInputElement;
    });
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('untitled draft');
    act(() => {
      fireEvent.change(input, { target: { value: 'Add a footer' } });
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(renameTask).toHaveBeenCalledWith('t1', 'Add a footer');
  });
});

// The sidebar title's dropdown (App.tsx's `headMenu`/`headMenuItems`), which
// replaced the gear that used to sit beside the title: the same menu component
// as above, but opened by a left click on the selected project's name and
// anchored under it rather than at the pointer.
describe("the sidebar title's dropdown", () => {
  beforeEach(installDomStubs);
  afterEach(() => {
    localStorage.clear();
  });

  const openHeadMenu = async (): Promise<HTMLElement> => {
    const button = await waitFor(() => {
      const el = document.querySelector('.side-head-menu');
      if (!el) throw new Error('no title button');
      return el as HTMLElement;
    });
    // The rect the menu is placed from: jsdom measures every box as 0x0, so say
    // where the button is rather than asserting on the numbers jsdom invents.
    button.getBoundingClientRect = () => ({ left: 16, bottom: 44, top: 20, right: 180 }) as DOMRect;
    act(() => {
      fireEvent.mouseDown(button);
      fireEvent.click(button);
    });
    return button;
  };

  it('opens under the title, offering the three project actions', async () => {
    installApi([makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 })]);
    render(<App />);
    await openHeadMenu();

    const menu = await screen.findByRole('menu');
    expect(Array.from(menu.querySelectorAll('.mm-item')).map((el) => el.getAttribute('aria-label'))).toEqual([
      'Configure…',
      'Open folder',
      'Open in terminal',
    ]);
    // Pinned to the button's bottom-left corner. ContextMenu keeps a menu on
    // screen by measuring itself, and jsdom's every box is 0x0, so what this
    // pins down is the corner it was given, not the clamping.
    expect((menu as HTMLElement).style.left).toBe('16px');
    expect((menu as HTMLElement).style.top).toBe('44px');
  });

  it('acts on the selected project, and closes when the title is clicked again', async () => {
    const { openProjectTerminal } = installApi([
      makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 }),
    ]);
    render(<App />);
    await openHeadMenu();
    await act(async () => {
      screen.getByRole('menuitem', { name: 'Open in terminal' }).click();
    });
    expect(openProjectTerminal).toHaveBeenCalledWith('p1');

    // A second click on the button closes the menu rather than reopening it:
    // the mousedown that precedes the click is what dismisses it.
    const button = await openHeadMenu();
    await screen.findByRole('menu');
    act(() => {
      fireEvent.mouseDown(button);
      fireEvent.click(button);
    });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens the project settings from Configure…', async () => {
    installApi([makeTask({ id: 't1', project_id: 'p1', title: 'Fix the thing', unread: 0 })]);
    render(<App />);
    await openHeadMenu();
    await act(async () => {
      screen.getByRole('menuitem', { name: 'Configure…' }).click();
    });
    await screen.findByText('Project settings');
    expect(screen.getByDisplayValue('Project One')).toBeTruthy();
  });
});

// The other half of renaming a draft: its compose form (DraftDetail) is where a
// draft's title is normally typed, and it keeps the whole form in local state so
// the echoes of its own autosaves can't clobber what is being typed. A rename
// from the row writes to the row instead, so the form has to take that title in
// deliberately — otherwise its next save puts the old one back.
describe('a draft renamed from its row while its compose form is open', () => {
  beforeEach(installDomStubs);

  function draft(over: Partial<Task> = {}): Task {
    return makeTask({
      id: 'd1',
      project_id: 'p1',
      title: 'Add a footer',
      request_text: 'Please do this.',
      lifecycle: 'DRAFT',
      draft_saved: 1,
      ...over,
    });
  }

  function installDraftApi() {
    const api: Record<string, ReturnType<typeof vi.fn>> = {
      onEvent: vi.fn().mockReturnValue(() => {}),
      getConfig: vi.fn().mockResolvedValue(makeConfig()),
      getProject: vi.fn().mockResolvedValue(PROJECTS[0]),
      listBranches: vi.fn().mockResolvedValue([]),
      updateDraft: vi.fn().mockResolvedValue(undefined),
    };
    (window as unknown as { api: typeof api }).api = api;
    return api;
  }

  const titleField = (): HTMLInputElement =>
    screen.getByPlaceholderText('Title') as HTMLInputElement;

  it('shows the new title and saves it, not the one the form was mounted on', async () => {
    const api = installDraftApi();
    const { rerender } = render(<DraftDetail task={draft()} />);
    await waitFor(() => expect(titleField().value).toBe('Add a footer'));

    rerender(<DraftDetail task={draft({ title: 'Add a footer to every page' })} />);
    await waitFor(() => expect(titleField().value).toBe('Add a footer to every page'));

    // The form's next save of the title (its own field losing focus) writes the
    // renamed one; before the adopt effect it wrote 'Add a footer' back.
    act(() => {
      fireEvent.blur(titleField());
    });
    expect(api.updateDraft).toHaveBeenCalledWith('d1', { title: 'Add a footer to every page' });
  });

  it('ignores the echo of its own title save', async () => {
    const api = installDraftApi();
    const { rerender } = render(<DraftDetail task={draft()} />);
    await waitFor(() => expect(titleField().value).toBe('Add a footer'));

    act(() => {
      fireEvent.change(titleField(), { target: { value: 'Typed here' } });
      fireEvent.blur(titleField());
    });
    expect(api.updateDraft).toHaveBeenCalledWith('d1', { title: 'Typed here' });

    // The row event that write comes back as must not re-set the field.
    rerender(<DraftDetail task={draft({ title: 'Typed here' })} />);
    await waitFor(() => expect(titleField().value).toBe('Typed here'));
  });
});
