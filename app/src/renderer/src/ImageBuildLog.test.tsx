import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ActivityPeek, useImageBuildLog } from './ActivityPane';
import { buildingImage } from './agent-status';
import { makeTask } from './test-fixtures';

// The container image build under "Building podman container…": the orchestrator
// streams `podman build`'s output as `task:image_build` snapshots while a turn
// waits on it (its appendImageBuildLog), and the live activity row shows the
// tail. The box is only there while a build is — the wait is what it explains.

function installApi(log = '') {
  let emit: ((evt: { name: string; data: any }) => void) | null = null;
  const api = {
    onEvent: vi.fn().mockImplementation((cb: (evt: { name: string; data: any }) => void) => {
      emit = cb;
      return () => {
        emit = null;
      };
    }),
    taskImageBuildLog: vi.fn().mockResolvedValue({ log }),
    resolveRequestRefs: vi.fn().mockResolvedValue({}),
  };
  (window as unknown as { api: typeof api }).api = api;
  return {
    api,
    emitEvent: (name: string, data: any) => act(() => emit?.({ name, data })),
    subscribed: () => emit !== null,
  };
}

// The hook on its own, rendered by a probe that prints whatever it answers.
function Probe({ taskId, building }: { taskId: string; building: boolean }): React.ReactElement {
  return <pre data-testid="log">{useImageBuildLog(taskId, building)}</pre>;
}

const box = (): HTMLElement | null => document.querySelector('.activity-build-log');

describe('buildingImage', () => {
  it('is the running turn waiting on a build, and nothing else', () => {
    expect(buildingImage(makeTask({ run_state: 'running', phase: 'building_image' }))).toBe(true);
    expect(buildingImage(makeTask({ run_state: 'running', phase: 'launching' }))).toBe(false);
    expect(buildingImage(makeTask({ run_state: 'running', phase: null }))).toBe(false);
    expect(buildingImage(makeTask({ run_state: 'idle', phase: 'building_image' }))).toBe(false);
    // Same precedence as agentStatus: a paused task reads as paused, not building.
    expect(buildingImage(makeTask({ paused: 1, run_state: 'running', phase: 'building_image' }))).toBe(
      false,
    );
  });
});

describe('useImageBuildLog', () => {
  it('seeds the tail so a window opened mid-build has the box straight away', async () => {
    const { api } = installApi('STEP 1/9: FROM node:22\nSTEP 2/9: RUN apt-get install -y ripgrep');
    render(<Probe taskId="t1" building />);
    await act(async () => {});
    expect(api.taskImageBuildLog).toHaveBeenCalledWith('t1');
    expect(screen.getByTestId('log').textContent).toContain('RUN apt-get install -y ripgrep');
  });

  it('follows the build, taking each snapshot as the whole tail', async () => {
    const { emitEvent } = installApi();
    render(<Probe taskId="t1" building />);
    await act(async () => {});
    emitEvent('task:image_build', { taskId: 't1', log: 'STEP 1/9: FROM node:22' });
    expect(screen.getByTestId('log').textContent).toBe('STEP 1/9: FROM node:22');
    emitEvent('task:image_build', { taskId: 't1', log: 'STEP 1/9: FROM node:22\nSTEP 2/9: RUN bun install' });
    expect(screen.getByTestId('log').textContent).toContain('RUN bun install');
    // another request's build is not this one's
    emitEvent('task:image_build', { taskId: 'other', log: 'not mine' });
    expect(screen.getByTestId('log').textContent).not.toContain('not mine');
  });

  it('asks nothing while no build is running, and lets go the moment one ends', async () => {
    const { api, emitEvent, subscribed } = installApi('STEP 1/9: FROM node:22');
    const { rerender } = render(<Probe taskId="t1" building={false} />);
    await act(async () => {});
    expect(api.taskImageBuildLog).not.toHaveBeenCalled();
    expect(subscribed()).toBe(false);

    rerender(<Probe taskId="t1" building />);
    await act(async () => {});
    expect(screen.getByTestId('log').textContent).toContain('FROM node:22');

    rerender(<Probe taskId="t1" building={false} />);
    await act(async () => {});
    expect(screen.getByTestId('log').textContent).toBe('');
    // and a late snapshot can't put it back
    emitEvent('task:image_build', { taskId: 't1', log: 'too late' });
    expect(screen.getByTestId('log').textContent).toBe('');
  });

  it('re-reads the tail when the event stream admits it shed events', async () => {
    const { api, emitEvent } = installApi('STEP 1/9: FROM node:22');
    render(<Probe taskId="t1" building />);
    await act(async () => {});
    api.taskImageBuildLog.mockResolvedValue({ log: 'STEP 7/9: RUN pip install -r requirements.txt' });
    emitEvent('stream:dropped', { count: 12 });
    await act(async () => {});
    expect(screen.getByTestId('log').textContent).toContain('RUN pip install');
  });
});

describe('the live activity row', () => {
  it('shows the build under the row while it runs, in place of the steps', () => {
    installApi();
    render(
      <ActivityPeek
        items={[]}
        status="Building podman container…"
        spin
        buildLog={'STEP 2/9: RUN apt-get install -y ripgrep\n--> a9f10ca8396'}
        activityKey="live"
        onOpen={() => {}}
      />,
    );
    expect(screen.getByText('Building podman container…')).toBeTruthy();
    expect(box()?.textContent).toContain('RUN apt-get install -y ripgrep');
    // no steps yet, so no peek box competing with it
    expect(document.querySelector('.activity-peek-box')).toBeNull();
  });

  it('has no box when no build is running', () => {
    installApi();
    render(
      <ActivityPeek items={[]} status="Launching agent…" spin activityKey="live" onOpen={() => {}} />,
    );
    expect(box()).toBeNull();
  });

  // The build gets its own loading indicator in the node — a cog turning in a
  // dashed rim (BuildCog) — in place of the general-purpose one every other kind
  // of waiting shows. The node stands its own solid border down while it is up,
  // because the cog's dashed ring is drawn where that border was.
  it('turns a cog in the node while the image is being built', () => {
    installApi();
    const { container } = render(
      <ActivityPeek
        items={[]}
        status="Building podman container…"
        spin
        building
        activityKey="live"
        onOpen={() => {}}
      />,
    );
    expect(container.querySelector('.build-cog')).toBeTruthy();
    expect(container.querySelector('.activity-action-node')?.classList.contains('building')).toBe(true);
    // and the general-purpose one isn't also in there
    expect(container.querySelector('.activity-action-node .spinner')).toBeNull();
  });

  it('hands the node back to the ordinary loader once the build is over', () => {
    installApi();
    const { container } = render(
      <ActivityPeek items={[]} status="Launching agent…" spin activityKey="live" onOpen={() => {}} />,
    );
    expect(container.querySelector('.build-cog')).toBeNull();
    expect(container.querySelector('.activity-action-node .spinner')).toBeTruthy();
    expect(container.querySelector('.activity-action-node')?.classList.contains('building')).toBe(
      false,
    );
  });
});
