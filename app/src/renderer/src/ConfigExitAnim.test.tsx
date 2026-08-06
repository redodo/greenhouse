import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ConfigSettings from './ConfigSettings';
import ProjectSettingsModal from './ProjectSettingsModal';
import type { Config, Project } from './env';
import { makeConfig } from './test-fixtures';

// Both config popups now stay mounted for one exit animation (140ms, see
// exit-anim.ts) after a close is requested, wearing `.closing` so the CSS can
// scale the card back out and fade the scrim. These tests pin that contract:
// the class appears, onClose is deferred, and it fires exactly once.
const EXIT_MS = 140;

function config(): Config {
  return makeConfig({
    defaultModel: 'claude-opus-5',
    models: ['claude-opus-5'],
    efforts: ['high'],
  });
}

function project(): Project {
  return {
    id: 'p1',
    name: 'Greenhouse',
    host_gitdir: '/home/you/proj/.git',
    context_dirs: null,
  } as Project;
}

function installApi() {
  const api = {
    getConfig: vi.fn().mockResolvedValue(config()),
    saveSettings: vi.fn().mockResolvedValue(config()),
    updateProject: vi.fn().mockResolvedValue(undefined),
    deleteProject: vi.fn().mockResolvedValue(undefined),
    listDirs: vi.fn().mockResolvedValue([]),
    listAccounts: vi.fn().mockResolvedValue([]),
    onEvent: vi.fn(() => () => {}),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (window as any).api;
});

describe('config popup exit animations', () => {
  it('marks the global config modal closing and defers onClose until the animation ends', async () => {
    installApi();
    const onClose = vi.fn();
    const { container } = render(<ConfigSettings onClose={onClose} />);
    await act(async () => {}); // let the form's getConfig() land before faking time
    vi.useFakeTimers();

    fireEvent.click(container.querySelector('.modal-backdrop')!);
    expect(container.querySelector('.modal-backdrop.closing')).toBeTruthy();
    expect(container.querySelector('.modal.closing')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(EXIT_MS));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('animates the global config modal out on Escape, closing only once', async () => {
    installApi();
    const onClose = vi.fn();
    const { container } = render(<ConfigSettings onClose={onClose} />);
    await act(async () => {});
    vi.useFakeTimers();

    // Two dismissals in the same tick (Escape, then a backdrop click on the
    // still-mounted card) must not schedule two closes.
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(container.querySelector('.modal-backdrop')!);
    expect(container.querySelector('.modal.closing')).toBeTruthy();

    act(() => vi.advanceTimersByTime(EXIT_MS));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('animates the project settings modal out from its ✕ button', () => {
    installApi();
    vi.useFakeTimers();
    const onClose = vi.fn();
    const { container } = render(
      <ProjectSettingsModal project={project()} requestCount={0} onClose={onClose} />,
    );

    fireEvent.click(screen.getByText('✕'));
    expect(container.querySelector('.modal.closing')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(EXIT_MS));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('animates the nested delete-confirm out and can reopen it afterwards', () => {
    installApi();
    vi.useFakeTimers();
    const { container } = render(
      <ProjectSettingsModal project={project()} requestCount={0} onClose={() => {}} />,
    );

    fireEvent.click(screen.getByText('Delete project'));
    expect(container.querySelector('.confirm')).toBeTruthy();

    // Escape dismisses the confirm (not the modal behind it) with an animation.
    // Dispatched at whatever holds the focus — the confirm's own backdrop, which
    // is what answers the press and stops it there (design/overlay-focus.md).
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(container.querySelector('.confirm.closing')).toBeTruthy();
    expect(container.querySelector('.confirm-backdrop.closing')).toBeTruthy();
    expect(container.querySelector('.modal.closing')).toBeNull();

    act(() => vi.advanceTimersByTime(EXIT_MS));
    expect(container.querySelector('.confirm')).toBeNull();

    // Reopening must start clean — the closing flag is per-open, not one-shot.
    fireEvent.click(screen.getByText('Delete project'));
    expect(container.querySelector('.confirm')).toBeTruthy();
    expect(container.querySelector('.confirm.closing')).toBeNull();
  });
});
