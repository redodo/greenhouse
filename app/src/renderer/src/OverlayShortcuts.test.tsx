// The app's global shortcuts act on the page ('r' files a new request, 'c'
// opens Configuration, Ctrl+j/k switches project), so they stand down while an
// overlay holds the keyboard (overlayHoldsKeyboard in overlay-escape.ts): a
// press aimed at a modal must not also reorganize the page behind its scrim.
// The pinned Shortkeys card stands in for every such overlay here, being the
// one the main window offers on its own. Its button lives in the window's title
// bar strip, so these render TitleBar beside App the way main.tsx does.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';
import TitleBar from './TitleBar';
import type { Project } from './env';
import { makeConfig, makeProject, makeSettings } from './test-fixtures';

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
  makeProject({ id: 'p1', name: 'Project One', host_gitdir: '/repo/p1', sort_order: 0 }),
  makeProject({ id: 'p2', name: 'Project Two', host_gitdir: '/repo/p2', sort_order: 1 }),
];

function installApi() {
  const api: Record<string, (...a: any[]) => any> = {
    listTasks: vi.fn().mockResolvedValue([]),
    listProjects: vi.fn().mockResolvedValue(PROJECTS),
    getConfig: vi.fn().mockResolvedValue(makeConfig({ settings: makeSettings({ lastProjectId: 'p1' }) })),
    tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
    listCodebaseFiles: vi.fn().mockResolvedValue([]),
    createDraft: vi.fn().mockResolvedValue('t-new'),
    onEvent: vi.fn().mockReturnValue(() => {}),
    // TitleBar's two window-level subscriptions: the second's answer is an
    // effect cleanup, so it has to be a function rather than the Proxy's
    // promise.
    setTitleBarColors: vi.fn(),
    onFullScreen: vi.fn().mockReturnValue(() => {}),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return vi.fn().mockResolvedValue(undefined);
    },
  });
  return api;
}

const activeProject = (): string | null | undefined =>
  document.querySelector('.project-item.active')?.getAttribute('aria-label');

describe('global shortcuts while an overlay is up', () => {
  let api: ReturnType<typeof installApi>;
  beforeEach(() => {
    installDomStubs();
    api = installApi();
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  async function renderApp(): Promise<ReturnType<typeof userEvent.setup>> {
    const user = userEvent.setup();
    render(
      <>
        <TitleBar nav />
        <App />
      </>,
    );
    await waitFor(() => expect(activeProject()).toBe('Project One'));
    // The strip loads the Shortkeys button as a chunk of its own.
    await screen.findByRole('button', { name: 'Shortkeys' });
    return user;
  }

  it("holds back 'r' and 'c' while a modal is up, and hands them back when it closes", async () => {
    const user = await renderApp();
    await user.click(screen.getByRole('button', { name: 'Shortkeys' }));
    expect(document.querySelector('.shortkeys-modal')).toBeTruthy();

    await user.keyboard('r');
    expect(api.createDraft).not.toHaveBeenCalled();
    await user.keyboard('c');
    expect(document.querySelector('.config-modal')).toBeNull();

    // Escape starts the exit, and with it the modal stops answering for the
    // keyboard: the very next press is the page's again.
    await user.keyboard('{Escape}');
    await user.keyboard('r');
    expect(api.createDraft).toHaveBeenCalledWith('p1');
  });

  it('holds back the project switcher too, which would swap the pane behind the scrim', async () => {
    const user = await renderApp();
    expect(activeProject()).toBe('Project One');

    await user.click(screen.getByRole('button', { name: 'Shortkeys' }));
    await user.keyboard('{Control>}j{/Control}');
    expect(activeProject()).toBe('Project One');

    await user.keyboard('{Escape}');
    await user.keyboard('{Control>}j{/Control}');
    expect(activeProject()).toBe('Project Two');
  });
});
