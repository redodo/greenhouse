// The search box in the title bar (TitleBarSearch.tsx). TitleBar is a sibling of
// the route rather than a child of App (main.tsx), so these cases render the two
// together the way a window does and drive the real box: what App publishes
// (title-search.ts) is then the same object the box searches.
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import TitleBar from './TitleBar';
import type { Config, Project, RequestSearchHit, Task } from './env';
import { makeConfig, makeProject, makeSettings, makeTask } from './test-fixtures';

function installApi(tasks: Task[], projects: Project[], config: Config) {
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue(tasks),
    listProjects: vi.fn().mockResolvedValue(projects),
    getConfig: vi.fn().mockResolvedValue(config),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    listCodebaseFiles: vi.fn().mockResolvedValue([]),
    listProjectPrs: vi.fn().mockResolvedValue({ prs: [], stale: false }),
    setTitleBarColors: vi.fn(),
    onFullScreen: vi.fn(() => () => {}),
    onEvent: vi.fn().mockReturnValue(() => {}),
    // Opening a result mounts the request's conversation, activity feed and
    // review, which read fields off these answers: the catch-all's undefined
    // would throw there. The review is left loading, since no case looks at it.
    getConversation: vi.fn().mockResolvedValue({ messages: [], suggestions: [] }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
    getReview: vi.fn(() => new Promise(() => {})),
    // The orchestrator's matching has its own tests (orchestrator/test/
    // request-search.test.ts); this stands in for it with a title substring and
    // the message text in MESSAGES, which is enough to tell what the box sends
    // and what it does with the answer.
    searchRequests: vi.fn(async (query: string, projectId: string | null) =>
      tasks
        .filter((t) => projectId === null || t.project_id === projectId)
        .flatMap((t) => {
          const word = query.toLowerCase();
          const at = t.title.toLowerCase().indexOf(word);
          if (at >= 0) return [{ id: t.id, titleMarks: [[at, at + word.length] as [number, number]] }];
          const said = MESSAGES[t.id];
          const saidAt = said?.toLowerCase().indexOf(word) ?? -1;
          return saidAt >= 0
            ? [{ id: t.id, snippet: said, titleMarks: [], snippetMarks: [[saidAt, saidAt + word.length] as [number, number]] }]
            : [];
        }),
    ),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return vi.fn().mockResolvedValue(undefined);
    },
  });
}

const CONFIG = makeConfig({ settings: makeSettings({ lastProjectId: 'p1' }) });

const TASKS = [
  makeTask({ id: 'aaa11111', title: 'Search box in the title bar', project_id: 'p1', updated_at: 300 }),
  makeTask({ id: 'bbb22222', title: 'Highlight the query', project_id: 'p1', lifecycle: 'MERGED', updated_at: 500 }),
  makeTask({ id: 'ccc33333', title: 'Speak the review aloud', project_id: 'p2', updated_at: 400 }),
];
const MESSAGES: Record<string, string> = { aaa11111: 'Paint the query term by term under the caret' };
const PROJECTS = [makeProject({ id: 'p1', name: 'Greenhouse' }), makeProject({ id: 'p2', name: 'Orchid & Oak' })];

const renderWindow = (): void => {
  render(
    <React.StrictMode>
      <TitleBar nav />
      <App />
    </React.StrictMode>,
  );
};

const searchButton = (): HTMLElement | null => document.querySelector('.titlebar-search-btn');
const box = (): HTMLInputElement => screen.getByRole('combobox', { name: 'Search requests' }) as HTMLInputElement;
const rows = (): string[] => [...document.querySelectorAll('.tbs-row .tbs-title')].map((r) => r.textContent ?? '');
const openRow = (): string | undefined =>
  document.querySelector('.task-item.active .ti-title')?.textContent ?? undefined;

const pressChord = (): void => {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true, bubbles: true }));
  });
};

const type = (value: string): void => {
  fireEvent.change(box(), { target: { value } });
};

describe('the title bar search box', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
    localStorage.clear();
    installApi(TASKS, PROJECTS, CONFIG);
  });

  it('takes the place of the title in a window with requests to search', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    expect(searchButton()).toBeTruthy();
    expect(document.querySelector('.titlebar-title')).toBeNull();
  });

  // A popout has no App publishing anything, so the strip is the title again.
  it('is not drawn in a window that publishes nothing to search', () => {
    document.title = 'A request';
    render(<TitleBar />);
    expect(searchButton()).toBeNull();
    expect(screen.getByText('A request')).toBeTruthy();
  });

  // Nothing to search yet: the welcome screen is what the window is showing, and
  // the strip goes back to being the title.
  it('is not drawn before there is a project', async () => {
    installApi([], [], CONFIG);
    document.title = 'Greenhouse';
    renderWindow();
    await waitFor(() => expect(screen.getByText('Welcome to Greenhouse')).toBeTruthy());
    expect(searchButton()).toBeNull();
    expect(document.querySelector('.titlebar-title')).toBeTruthy();
  });

  it('opens empty on Ctrl+Space, listing the current project by recency', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());

    pressChord();
    expect(box().value).toBe('');
    expect(document.activeElement).toBe(box());
    expect(rows()).toEqual(['Highlight the query', 'Search box in the title bar']);
  });

  // At rest the strip shows a button and no field; the field opens empty, and
  // is replaced by the button again once it is left.
  it('is a button until it is clicked, and a button again once it is left', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    expect(screen.queryByRole('combobox')).toBeNull();

    fireEvent.click(searchButton()!);
    expect(searchButton()).toBeNull();
    expect(document.activeElement).toBe(box());
    expect(box().value).toBe('');
    expect(box().placeholder).toBe('Search requests');
    expect(rows()).toEqual(['Highlight the query', 'Search box in the title bar']);

    type('search');
    await waitFor(() => expect(rows()).toEqual(['Search box in the title bar']));
    // Left the way a click elsewhere in the page leaves it: the focus moves off
    // the field (a bare blur event with the field still active is what the
    // window losing the focus looks like, which is the case further down).
    box().blur();
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
    expect(document.querySelector('.tbs-results')).toBeNull();
    expect(searchButton()).toBeTruthy();

    fireEvent.click(searchButton()!);
    expect(box().value).toBe('');
  });

  // A press on the title bar takes the focus off the whole window on some
  // desktops (the window manager holds the keyboard for the move) and gives it
  // back on release. The box is kept through that, and what the release means
  // is read off the window: it moved, so it was a drag and the box stays; it
  // did not, so it was a click on the strip and the box is dismissed.
  it('keeps the query while the window itself has lost the focus', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();
    type('search');
    await waitFor(() => expect(rows()).toEqual(['Search box in the title bar']));

    // A window blur leaves the field as the document's active element; only the
    // focus moving elsewhere in the page takes that away first.
    box().focus();
    fireEvent.blur(box());
    expect(box().value).toBe('search');
    expect(rows()).toEqual(['Search box in the title bar']);
  });

  it('is dismissed when the focus comes back without the window having moved', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();
    box().focus();
    fireEvent.blur(box());
    fireEvent.focus(box());
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
    expect(document.querySelector('.tbs-results')).toBeNull();
    expect(searchButton()).toBeTruthy();
  });

  it('stays open when the focus comes back after the window was dragged', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();
    type('search');
    await waitFor(() => expect(rows()).toEqual(['Search box in the title bar']));
    box().focus();
    fireEvent.blur(box());
    const screenX = Object.getOwnPropertyDescriptor(window, 'screenX');
    Object.defineProperty(window, 'screenX', { value: 160, configurable: true });
    try {
      fireEvent.focus(box());
      expect(box().value).toBe('search');
      expect(rows()).toEqual(['Search box in the title bar']);
    } finally {
      if (screenX) Object.defineProperty(window, 'screenX', screenX);
      else delete (window as { screenX?: number }).screenX;
    }
  });

  it('filters as you type and opens the picked request in this window', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    type('search');
    await waitFor(() => expect(rows()).toEqual(['Search box in the title bar']));
    expect(window.api.searchRequests).toHaveBeenLastCalledWith('search', 'p1');

    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(openRow()).toBe('Search box in the title bar'));
    // Picking one closes the list.
    expect(document.querySelector('.tbs-results')).toBeNull();
  });

  // A request found by its conversation rather than its title says why it is
  // in the list.
  it('quotes the message text that matched under a title that did not', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    type('caret');
    await waitFor(() => expect(rows()).toEqual(['Search box in the title bar']));
    expect(document.querySelector('.tbs-row .tbs-snippet')?.textContent).toBe(MESSAGES.aaa11111);
    expect(document.querySelector('.tbs-row .tbs-snippet .tbs-mark')?.textContent).toBe('caret');
  });

  it('highlights the words the orchestrator marked in a title', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    type('box');
    await waitFor(() => expect(rows()).toEqual(['Search box in the title bar']));
    expect([...document.querySelectorAll('.tbs-row .tbs-title .tbs-mark')].map((m) => m.textContent)).toEqual(['box']);
  });

  // An answer the orchestrator sends after a newer keystroke is the answer to
  // a query the box no longer holds.
  it('drops an answer that arrives after a newer query was typed', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    let answerFirst: (r: RequestSearchHit[]) => void = () => {};
    vi.mocked(window.api.searchRequests).mockImplementationOnce(
      () => new Promise((resolve) => (answerFirst = resolve)),
    );
    pressChord();

    type('high');
    type('search');
    await waitFor(() => expect(rows()).toEqual(['Search box in the title bar']));
    await act(async () => answerFirst([{ id: 'bbb22222', titleMarks: [] }]));
    expect(rows()).toEqual(['Search box in the title bar']);
  });

  it('steps through the results with the arrow keys', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(openRow()).toBe('Search box in the title bar'));
  });

  // "Current project" is on by default; turned off, the box searches every
  // project, and a result can be somewhere the window is not: opening it goes
  // there rather than selecting a row nothing shows.
  it('searches every project with Current project off, and switches project for a result', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    type('aloud');
    await waitFor(() => expect(screen.getByText('No requests match')).toBeTruthy());
    const toggle = screen.getByRole('button', { name: 'Current project' });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    // The caret stays in the field, so typing goes on where it was.
    expect(document.activeElement).toBe(box());
    await waitFor(() => expect(rows()).toEqual(['Speak the review aloud']));
    expect(window.api.searchRequests).toHaveBeenLastCalledWith('aloud', null);
    expect(document.querySelector('.tbs-row .tbs-project')?.textContent).toBe('Orchid & Oak');

    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(openRow()).toBe('Speak the review aloud'));
    expect(document.querySelector('.project-item.active')?.getAttribute('aria-label')).toBe('Orchid & Oak');
  });

  it('lists every project by recency when Current project is off and nothing is typed', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    fireEvent.click(screen.getByRole('button', { name: 'Current project' }));
    expect(rows()).toEqual(['Highlight the query', 'Speak the review aloud', 'Search box in the title bar']);
    // Every row names its project, the current one's included.
    expect([...document.querySelectorAll('.tbs-row .tbs-project')].map((p) => p.textContent)).toEqual([
      'Greenhouse',
      'Orchid & Oak',
      'Greenhouse',
    ]);
  });

  it('says so when nothing matches, and closes on Escape', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    type('nothing here');
    await waitFor(() => expect(screen.getByText('No requests match')).toBeTruthy());
    expect(rows()).toEqual([]);

    fireEvent.keyDown(box(), { key: 'Escape' });
    await waitFor(() => expect(document.querySelector('.tbs-results')).toBeNull());
    expect(searchButton()).toBeTruthy();
  });
});
