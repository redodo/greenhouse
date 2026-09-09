// The search box in the title bar (TitleBarSearch.tsx). TitleBar is a sibling of
// the route rather than a child of App (main.tsx), so these cases render the two
// together the way a window does and drive the real box: what App publishes
// (title-search.ts) is then the same object the box searches.
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import TitleBar from './TitleBar';
import type { Config, Project, Task } from './env';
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
const PROJECTS = [makeProject({ id: 'p1', name: 'Greenhouse' }), makeProject({ id: 'p2', name: 'Orchid & Oak' })];

const renderWindow = (): void => {
  render(
    <React.StrictMode>
      <TitleBar nav />
      <App />
    </React.StrictMode>,
  );
};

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
    expect(box()).toBeTruthy();
    expect(document.querySelector('.titlebar-title')).toBeNull();
  });

  // A popout has no App publishing anything, so the strip is the title again.
  it('is not drawn in a window that publishes nothing to search', () => {
    document.title = 'A request';
    render(<TitleBar />);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByText('A request')).toBeTruthy();
  });

  // Nothing to search yet: the welcome screen is what the window is showing, and
  // the strip goes back to being the title.
  it('is not drawn before there is a project', async () => {
    installApi([], [], CONFIG);
    document.title = 'Greenhouse';
    renderWindow();
    await waitFor(() => expect(screen.getByText('Welcome to Greenhouse')).toBeTruthy());
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.querySelector('.titlebar-title')).toBeTruthy();
  });

  it('opens on Ctrl+Space with the current project quoted, and the caret after it', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());

    pressChord();
    expect(box().value).toBe('project:"Greenhouse" ');
    expect(document.activeElement).toBe(box());
    expect(box().selectionStart).toBe('project:"Greenhouse" '.length);
    // The project's own requests, most recently active first.
    expect(rows()).toEqual(['Highlight the query', 'Search box in the title bar']);
  });

  // At rest the strip reads as a prompt: the box holds nothing, and clicking it
  // is the other way to the same query the chord opens with.
  it('is empty until it is taken up, and empty again once it is left', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    expect(box().value).toBe('');
    expect(box().placeholder).toBe('Search requests');

    fireEvent.focus(box());
    await waitFor(() => expect(box().value).toBe('project:"Greenhouse" '));

    type('project:"Greenhouse" search');
    // Left the way a click elsewhere in the page leaves it: the focus moves off
    // the field (a bare blur event with the field still active is what the
    // window losing the focus looks like, which is the case further down).
    box().blur();
    await waitFor(() => expect(box().value).toBe(''));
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
    type('project:"Greenhouse" search');
    expect(rows()).toEqual(['Search box in the title bar']);

    // A window blur leaves the field as the document's active element; only the
    // focus moving elsewhere in the page takes that away first.
    box().focus();
    fireEvent.blur(box());
    expect(box().value).toBe('project:"Greenhouse" search');
    expect(rows()).toEqual(['Search box in the title bar']);
  });

  it('is dismissed when the focus comes back without the window having moved', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();
    box().focus();
    fireEvent.blur(box());
    fireEvent.focus(box());
    await waitFor(() => expect(box().value).toBe(''));
    expect(document.querySelector('.tbs-results')).toBeNull();
  });

  it('stays open when the focus comes back after the window was dragged', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();
    type('project:"Greenhouse" search');
    box().focus();
    fireEvent.blur(box());
    const screenX = Object.getOwnPropertyDescriptor(window, 'screenX');
    Object.defineProperty(window, 'screenX', { value: 160, configurable: true });
    try {
      fireEvent.focus(box());
      expect(box().value).toBe('project:"Greenhouse" search');
      expect(rows()).toEqual(['Search box in the title bar']);
    } finally {
      if (screenX) Object.defineProperty(window, 'screenX', screenX);
      else delete (window as { screenX?: number }).screenX;
    }
  });

  it('paints the qualifier and its value apart, and marks one nobody filters on', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    type('status:merged ratio:2');
    const keys = [...document.querySelectorAll('.tbs-paint .tbs-key')];
    const values = [...document.querySelectorAll('.tbs-paint .tbs-val')];
    expect(keys.map((k) => k.textContent)).toEqual(['status:', 'ratio:']);
    expect(values.map((v) => v.textContent)).toEqual(['merged', '2']);
    // `ratio:` is nobody's qualifier, and only that half of the term is marked.
    expect(keys[0].className).not.toContain('tbs-bad');
    expect(keys[1].className).toContain('tbs-bad');
    expect(values[1].className).not.toContain('tbs-bad');
    // The paint holds the query character for character, or it would slide out
    // of line with the text in the field above it.
    expect(document.querySelector('.tbs-paint')?.textContent).toBe('status:merged ratio:2');
  });

  it('filters as you type and opens the picked request in this window', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    type('project:"Greenhouse" search');
    expect(rows()).toEqual(['Search box in the title bar']);

    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(openRow()).toBe('Search box in the title bar'));
    // Picking one closes the list.
    expect(document.querySelector('.tbs-results')).toBeNull();
  });

  // What the human asked for after the first round: with the caret in a
  // qualifier's value, the list is that qualifier's values rather than requests.
  it('offers the projects while a project: value is typed, and writes the pick into the query', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    type('project:');
    expect(rows()).toEqual(['Greenhouse', 'Orchid & Oak']);

    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    fireEvent.keyDown(box(), { key: 'Enter' });
    // Quoted because the name has a space in it, and the list goes back to
    // being the requests that query finds.
    await waitFor(() => expect(box().value).toBe('project:"Orchid & Oak" '));
    await waitFor(() => expect(rows()).toEqual(['Speak the review aloud']));
  });

  it('offers the statuses the requests actually have, most used first', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    type('status:');
    expect(rows()).toEqual(['awaiting_review', 'merged']);
    type('status:me');
    expect(rows()).toEqual(['merged']);
  });

  it('steps through the results with the arrow keys', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(openRow()).toBe('Search box in the title bar'));
  });

  // The box searches every project, so a result can be somewhere the window is
  // not: opening it goes there rather than selecting a row nothing shows.
  it('switches project for a result from another one', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    type('aloud');
    expect(rows()).toEqual(['Speak the review aloud']);
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(openRow()).toBe('Speak the review aloud'));
    expect(document.querySelector('.project-item.active')?.getAttribute('aria-label')).toBe('Orchid & Oak');
  });

  it('says so when nothing matches, and closes on Escape', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByText('Highlight the query')).toBeTruthy());
    pressChord();

    type('project:"Greenhouse" nothing here');
    expect(rows()).toEqual([]);
    expect(screen.getByText('No requests match')).toBeTruthy();

    fireEvent.keyDown(box(), { key: 'Escape' });
    await waitFor(() => expect(document.querySelector('.tbs-results')).toBeNull());
  });
});
