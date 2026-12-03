import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ContainerStatus from './ContainerStatus';
import { makeProject } from './test-fixtures';
import type { RunningContainer } from './env';

const PROJECTS = {
  '11223344': makeProject({ id: '11223344', name: 'Greenhouse' }),
};

function container(over: Partial<RunningContainer> = {}): RunningContainer {
  return {
    name: 'greenhouse-1a2b3c4d',
    kind: 'agent',
    label: 'Add a container overview',
    projectId: '11223344',
    state: 'running',
    status: 'Up 4 minutes',
    image: 'greenhouse-agent:real',
    startedAt: Math.round(Date.now() / 1000) - 240,
    ...over,
  };
}

function installApi(containers: RunningContainer[] | Error) {
  const api = {
    listContainers: vi.fn(() =>
      containers instanceof Error ? Promise.reject(containers) : Promise.resolve(containers),
    ),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

const widget = () => document.querySelector('.titlebar-containers') as HTMLElement;
const count = () => document.querySelector('.container-count')?.textContent;

describe('ContainerStatus', () => {
  it('counts what podman answers with, and orders the rows by kind on hover', async () => {
    installApi([
      container({ name: 'greenhouse-lr-9f9f', kind: 'live-revision', label: 'main' }),
      container({ name: 'greenhouse-lsp-1a2b3c4d', kind: 'lsp', label: 'a language server' }),
      container(),
    ]);
    render(<ContainerStatus projects={PROJECTS} />);

    expect(await screen.findByText('3')).toBeInTheDocument();
    await userEvent.hover(widget());

    await screen.findByText('3 containers');
    // Agents first, then language servers, then live revisions, whatever order
    // podman listed them in.
    const names = [...document.querySelectorAll('.container-row-name')].map((e) => e.textContent);
    expect(names).toEqual(['Add a container overview', 'a language server', 'main']);
  });

  // The kind is stated by the row's own icon rather than by a heading over a
  // group of rows, and the project by the same disc the nav rail draws it with.
  it('heads each row with its kind and its project', async () => {
    installApi([container()]);
    render(<ContainerStatus projects={PROJECTS} />);
    await userEvent.hover(widget());

    await screen.findByText('Add a container overview');
    const row = document.querySelector('.container-row') as HTMLElement;
    // The title is the row's long form: the container's own name, its image and
    // podman's status. The kind is the kind glyph's tooltip instead.
    expect(row.title).toMatch(/^greenhouse-1a2b3c4d\n/);
    expect(row.querySelector('.container-row-kind svg')).toBeInTheDocument();
    expect(row.querySelector('.container-row-project')).toHaveTextContent('GR');
  });

  // Each glyph names itself, since neither drawing says in words what it is.
  // Both tooltips are placed to the left of their glyph, because the popover
  // holding them hangs off the right-hand corner of the window.
  it('names the kind glyph and the project disc on hover', async () => {
    installApi([container()]);
    render(<ContainerStatus projects={PROJECTS} />);
    await userEvent.hover(widget());

    await screen.findByText('Add a container overview');
    const row = document.querySelector('.container-row') as HTMLElement;

    await userEvent.hover(row.querySelector('.container-row-kind') as HTMLElement);
    const kindTip = await screen.findByRole('tooltip');
    expect(kindTip.textContent).toBe('Agent');
    expect(kindTip).toHaveClass('hover-tip-left');

    // Each `hover()` is its own pointer session, so the first glyph is left
    // explicitly rather than by the move to the second.
    await userEvent.unhover(row.querySelector('.container-row-kind') as HTMLElement);
    await userEvent.hover(row.querySelector('.container-row-project') as HTMLElement);
    const projectTip = await screen.findByRole('tooltip');
    expect(projectTip.textContent).toBe('Greenhouse');
    expect(projectTip).toHaveClass('hover-tip-left');
  });

  it('leaves the project disc empty for a container no project claims', async () => {
    installApi([container({ kind: 'demo', projectId: undefined, label: 'Live demo' })]);
    render(<ContainerStatus projects={PROJECTS} />);
    await userEvent.hover(widget());

    await screen.findByText('Live demo');
    const row = document.querySelector('.container-row') as HTMLElement;
    expect(row.title).toMatch(/^greenhouse-1a2b3c4d\n/);
    expect(row.querySelector('.container-row-project')).toBeEmptyDOMElement();

    // No project, no name to state: the empty slot shows no tooltip either.
    await userEvent.hover(row.querySelector('.container-row-project') as HTMLElement);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  // A request between turns is paused, not stopped: it still holds its clone and
  // its memory, so the overview counts it and says which state it is in.
  it('lists a frozen request with its own status', async () => {
    installApi([container({ state: 'paused', status: 'Paused' })]);
    render(<ContainerStatus projects={PROJECTS} />);
    await userEvent.hover(widget());

    const state = await screen.findByText('Paused');
    expect(state).toHaveClass('paused');
    // A running one is aged off its start instead, in the app's own phrasing
    // rather than podman's ('Up About a minute ago').
    expect(screen.queryByText('Up 4 mins ago')).not.toBeInTheDocument();
  });

  it('ages a running container off its start time', async () => {
    installApi([container(), container({ name: 'greenhouse-b0b0b0b0', startedAt: Math.round(Date.now() / 1000) })]);
    render(<ContainerStatus projects={PROJECTS} />);
    await userEvent.hover(widget());

    expect(await screen.findByText('Up 4 mins ago')).toBeInTheDocument();
    // Not 'less than a minute ago', which is wider than this column can spend.
    expect(screen.getByText('Up just now')).toBeInTheDocument();
  });

  it('falls back to the container name when nothing in the install claims it', async () => {
    installApi([container({ name: 'greenhouse-lsp-cb-99887766-main', kind: 'lsp', label: null })]);
    render(<ContainerStatus projects={PROJECTS} />);
    await userEvent.hover(widget());

    expect(await screen.findByText('greenhouse-lsp-cb-99887766-main')).toBeInTheDocument();
  });

  it('says why the list is missing when podman cannot be asked', async () => {
    installApi(new Error('podman ps failed: command not found'));
    render(<ContainerStatus projects={PROJECTS} />);
    await userEvent.hover(widget());

    expect(await screen.findByText(/podman ps failed/)).toBeInTheDocument();
    // Nothing was ever counted, so the badge stays off rather than claiming zero.
    expect(count()).toBeUndefined();
  });

  // As with the usage button beside it: the highlight has to survive the
  // pointer leaving the item for the popover (see hover-bridge.ts).
  it('highlights the button while its popover is open', async () => {
    installApi([container()]);
    render(<ContainerStatus projects={PROJECTS} />);
    expect(widget().className).not.toContain('active');

    await userEvent.hover(widget());

    expect(widget().className).toContain('active');
  });

  it('says so when nothing is running', async () => {
    installApi([]);
    render(<ContainerStatus projects={PROJECTS} />);
    await userEvent.hover(widget());

    expect(await screen.findByText('Nothing is running')).toBeInTheDocument();
    expect(count()).toBe('0');
  });
});
