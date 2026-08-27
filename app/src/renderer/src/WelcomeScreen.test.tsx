// The welcome screen a fresh install opens on: what it reports about the host
// tools, and the two ways out of it (add a project, or go sign in).
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import WelcomeScreen from './WelcomeScreen';
import App from './App';
import type { Prerequisite, Project } from './env';
import { makeConfig, makeProject, makeSettings } from './test-fixtures';

const TOOLS: Prerequisite[] = [
  { id: 'git', label: 'git', required: true, state: 'ok', detail: '2.43.0', hint: 'Diffs and the write-back.' },
  {
    id: 'podman',
    label: 'Podman',
    required: true,
    state: 'unconfigured',
    detail: 'cannot find UID/GID mapping',
    hint: 'Installed, but not usable yet.',
  },
  { id: 'gh', label: 'GitHub CLI', required: false, state: 'missing', detail: 'not installed', hint: 'The GitHub PRs page only.' },
];

function installApi(tools: Prerequisite[] = TOOLS) {
  const api = { prerequisites: vi.fn().mockResolvedValue(tools) };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function row(label: string): HTMLElement {
  return screen.getByText(label).closest('.prereq-row') as HTMLElement;
}

describe('WelcomeScreen', () => {
  it('lists each probed tool with its state, and only explains the ones that need it', async () => {
    installApi();
    render(<WelcomeScreen tokenOk onAddProject={vi.fn()} onOpenConfig={vi.fn()} />);

    expect(await screen.findByText('git')).toBeInTheDocument();
    expect(row('git').className).toContain('prereq-ok');
    expect(row('git').querySelector('.prereq-hint')).toBeNull();

    expect(row('Podman').className).toContain('prereq-unconfigured');
    expect(row('Podman')).toHaveTextContent('Installed, but not usable yet.');
    // Optional and absent is still worth a line: it says which feature is gone.
    expect(row('GitHub CLI').className).toContain('prereq-missing');
    expect(row('GitHub CLI')).toHaveTextContent('The GitHub PRs page only.');
  });

  it('reports the app’s own sign-in beside the host tools, and opens Configuration from it', async () => {
    installApi();
    const onOpenConfig = vi.fn();
    render(<WelcomeScreen tokenOk={false} onAddProject={vi.fn()} onOpenConfig={onOpenConfig} />);

    const signIn = await screen.findByText('Claude sign-in');
    expect(row('Claude sign-in').className).toContain('prereq-unconfigured');
    await userEvent.click(signIn);
    expect(onOpenConfig).toHaveBeenCalled();
  });

  it('leaves a signed-in row inert', async () => {
    installApi();
    const onOpenConfig = vi.fn();
    render(<WelcomeScreen tokenOk onAddProject={vi.fn()} onOpenConfig={onOpenConfig} />);

    await userEvent.click(await screen.findByText('Claude sign-in'));
    expect(onOpenConfig).not.toHaveBeenCalled();
  });

  it('re-probes on demand, and adds the first project', async () => {
    const api = installApi();
    const onAddProject = vi.fn();
    render(<WelcomeScreen tokenOk onAddProject={onAddProject} onOpenConfig={vi.fn()} />);

    await screen.findByText('git');
    expect(api.prerequisites).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Re-check' }));
    expect(api.prerequisites).toHaveBeenCalledTimes(2);

    await userEvent.click(screen.getByRole('button', { name: /Add your first project/ }));
    expect(onAddProject).toHaveBeenCalled();
  });
});

// And where it takes the place of the two-pane frame.
describe('App with no projects', () => {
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

  function installAppApi(projects: Project[], onProjects?: () => Promise<Project[]>) {
    // Every listener, not just the last one: several components subscribe
    // (App itself, ServerCrashBanner, …), and which of them subscribed most
    // recently changes as the tree mounts and unmounts.
    const listeners = new Set<(evt: { name: string; data: any }) => void>();
    const api: Record<string, (...a: any[]) => any> = {
      listTasks: vi.fn().mockResolvedValue([]),
      listProjects: onProjects ?? vi.fn().mockResolvedValue(projects),
      getConfig: vi.fn().mockResolvedValue(makeConfig({ settings: makeSettings({}) })),
      tokenStatus: vi.fn().mockResolvedValue({ present: true, validPrefix: true }),
      prerequisites: vi.fn().mockResolvedValue(TOOLS),
      onEvent: vi.fn().mockImplementation((cb: (evt: { name: string; data: any }) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      }),
    };
    (window as unknown as { api: typeof api }).api = new Proxy(api, {
      get: (target, prop: string) => (prop in target ? target[prop] : vi.fn().mockResolvedValue(undefined)),
    });
    return {
      emitEvent: (name: string, data: any) =>
        act(() => {
          for (const cb of listeners) cb({ name, data });
        }),
    };
  }

  it('replaces the requests sidebar with the welcome screen', async () => {
    installAppApi([]);
    render(<App />);

    expect(await screen.findByText('Welcome to Greenhouse')).toBeInTheDocument();
    expect(document.querySelector('.sidebar')).toBeNull();
    // The nav rail stays: Configuration (and so the Claude login) is on it.
    expect(document.querySelector('.nav-rail')).not.toBeNull();
  });

  it('keeps the sidebar once there is a project', async () => {
    installAppApi([makeProject({ id: 'p1', name: 'Project One', host_gitdir: '/repo/p1' })]);
    render(<App />);

    await waitFor(() => expect(document.querySelector('.sidebar')).not.toBeNull());
    expect(screen.queryByText('Welcome to Greenhouse')).toBeNull();
  });

  // An install that has projects starts with none loaded, so a welcome screen
  // rendered off an empty map would flash in front of it on every launch.
  it('waits for the project list before deciding an install is fresh', async () => {
    let resolveProjects: (p: Project[]) => void = () => {};
    installAppApi([], () => new Promise<Project[]>((r) => { resolveProjects = r; }));
    render(<App />);

    await waitFor(() => expect(document.querySelector('.layout')).not.toBeNull());
    expect(screen.queryByText('Welcome to Greenhouse')).toBeNull();
    await act(async () => {
      resolveProjects([]);
    });
    expect(screen.getByText('Welcome to Greenhouse')).toBeInTheDocument();
  });

  // Dev mode's context-menu entry (app/src/main/index.ts sends this event),
  // which is the only way to look at the screen once projects exist.
  it('shows and hides the welcome screen on the dev toggle, over an install with projects', async () => {
    const { emitEvent } = installAppApi([makeProject({ id: 'p1', name: 'Project One', host_gitdir: '/repo/p1' })]);
    render(<App />);
    await waitFor(() => expect(document.querySelector('.sidebar')).not.toBeNull());

    emitEvent('dev:welcome_screen', {});
    expect(await screen.findByText('Welcome to Greenhouse')).toBeInTheDocument();
    expect(document.querySelector('.sidebar')).toBeNull();

    emitEvent('dev:welcome_screen', {});
    expect(screen.queryByText('Welcome to Greenhouse')).toBeNull();
    expect(document.querySelector('.sidebar')).not.toBeNull();
  });
});
