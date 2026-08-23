import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import NewRequestWindow from './NewRequestWindow';
import type { Config, Project } from './env';
import { makeConfig as fixtureConfig, makeProject as fixtureProject } from './test-fixtures';

// A config that prefills a non-empty default model and effort. This is the
// shape that caused the regression: the form seeds those fields from config,
// so `dirty` has to compare against the seeded defaults — not against empty —
// or the untouched form looks unsaved the instant it loads.
function makeConfig(overrides: Partial<Config> = {}): Config {
  return fixtureConfig({
    defaultModel: 'claude-opus',
    models: ['claude-opus', 'claude-sonnet'],
    efforts: ['low', 'medium', 'high'],
    ...overrides,
    settings: { model: 'claude-opus', effort: 'high', ...overrides.settings },
  });
}

// A project whose remembered branch differs from the hardcoded 'origin/master'
// initial value — the other half of the regression: the form seeds baseBranch
// from last_used_branch, which likewise must count as a default, not a change.
const makeProject = (overrides: Partial<Project> = {}): Project =>
  fixtureProject({ name: 'demo', host_gitdir: '/repo/.git', last_used_branch: 'origin/main', ...overrides });

function installApi(config: Config, project: Project) {
  const close = vi.fn();
  const api = {
    getConfig: vi.fn().mockResolvedValue(config),
    getProject: vi.fn().mockResolvedValue(project),
    createTask: vi.fn().mockResolvedValue('t1'),
    listBranches: vi.fn().mockResolvedValue(['origin/main', 'origin/master']),
    listDirs: vi.fn().mockResolvedValue([]),
    pickDirectory: vi.fn().mockResolvedValue(null),
  };
  // Only the handful of calls NewRequestWindow makes are stubbed.
  (window as unknown as { api: typeof api }).api = api;
  vi.stubGlobal('close', close);
  return { api, close };
}

describe('NewRequestWindow — instant close', () => {
  beforeEach(() => {
    installApi(makeConfig(), makeProject());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('closes without the discard prompt when Cancel is clicked on a pristine form', async () => {
    const { close } = installApi(makeConfig(), makeProject());
    render(<NewRequestWindow projectId="p1" />);

    // Wait for the async config + project loads (which seed model/effort and the
    // base branch) to settle — the regression only showed up once those landed.
    await waitFor(() => {
      expect(window.api.getConfig).toHaveBeenCalled();
      expect(window.api.getProject).toHaveBeenCalled();
    });
    await screen.findByText('/repo/.git');

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByText('Discard this request?')).not.toBeInTheDocument();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('closes without the discard prompt when Escape is pressed on a pristine form', async () => {
    const { close } = installApi(makeConfig(), makeProject());
    render(<NewRequestWindow projectId="p1" />);

    await waitFor(() => {
      expect(window.api.getConfig).toHaveBeenCalled();
      expect(window.api.getProject).toHaveBeenCalled();
    });
    await screen.findByText('/repo/.git');

    await userEvent.keyboard('{Escape}');

    expect(screen.queryByText('Discard this request?')).not.toBeInTheDocument();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('still guards a genuinely edited form (Cancel pops the discard prompt)', async () => {
    const { close } = installApi(makeConfig(), makeProject());
    render(<NewRequestWindow projectId="p1" />);
    await screen.findByText('/repo/.git');

    // Type into the Title field so the form is really dirty. (Title is a plain
    // <input>; the description box is a contentEditable, which jsdom drives
    // unreliably — the title change alone is enough to flip `dirty`.)
    await userEvent.type(screen.getByPlaceholderText('Title'), 'add a button');

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Now the guard *should* fire, and the window must not close yet.
    expect(screen.getByText('Discard this request?')).toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
  });
});

describe('NewRequestWindow: context directories', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds the folder straight to the list when the OS picker confirms', async () => {
    const { api } = installApi(makeConfig(), makeProject());
    api.pickDirectory = vi.fn().mockResolvedValue('/home/you/reference');
    render(<NewRequestWindow projectId="p1" />);
    await screen.findByText('/repo/.git');

    await userEvent.click(screen.getByTitle('Choose directory…'));

    // No second click on Add: the picked folder is a context directory now,
    // with its own remove button, and the input is left as the human left it.
    expect(await screen.findByText('/home/you/reference')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('/path/to/reference/dir')).toHaveValue('');
  });

  it('leaves the list alone when the picker is cancelled', async () => {
    const { api } = installApi(makeConfig(), makeProject());
    api.pickDirectory = vi.fn().mockResolvedValue(null);
    render(<NewRequestWindow projectId="p1" />);
    await screen.findByText('/repo/.git');

    await userEvent.click(screen.getByTitle('Choose directory…'));

    await waitFor(() => expect(api.pickDirectory).toHaveBeenCalled());
    expect(document.querySelectorAll('.ctx-row')).toHaveLength(0);
  });
});
