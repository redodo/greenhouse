// Configuration → Sounds: one row per action, each an independent switch plus
// its own sound picker (the two are separate settings so switching a sound off
// remembers which one it was). Both apply immediately — this section has no Save
// button — which is the part worth pinning: a row that only updated local state
// would look right and sound like nothing changed.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ConfigSettings from './ConfigSettings';
import { makeConfig, makeSettings } from './test-fixtures';

function installApi() {
  const config = makeConfig({
    settings: makeSettings({
      soundNewRequest: 'bubble',
      soundNewRequestEnabled: true,
      soundReadyForReview: 'jingle',
      soundReadyForReviewEnabled: true,
      soundNewComment: 'ping',
      soundNewCommentEnabled: false,
    }),
  });
  const api = {
    getConfig: vi.fn().mockResolvedValue(config),
    saveSettings: vi.fn().mockResolvedValue(config),
    listDirs: vi.fn().mockResolvedValue([]),
    listAccounts: vi.fn().mockResolvedValue([]),
    onEvent: vi.fn(() => () => {}),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

async function openSounds() {
  const api = installApi();
  render(<ConfigSettings onClose={() => {}} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole('tab', { name: 'Sounds and narrator' }));
  return api;
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as any).api;
});

describe('Configuration → Sounds', () => {
  it('shows a switch and a picker per action, reflecting the saved settings', async () => {
    await openSounds();

    const request = screen.getByRole('checkbox', { name: /Submitting a new request/ });
    const comment = screen.getByRole('checkbox', { name: /Submitting a comment/ });
    expect(request).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /An agent submitting for review/ })).toBeChecked();
    expect(comment).not.toBeChecked();

    expect(screen.getByLabelText('Sound for submitting a new request')).toHaveValue('bubble');
    expect(screen.getByLabelText('Sound for an agent submitting for review')).toHaveValue('jingle');
    // Off keeps its sound, and shows it — but can't be changed until it's back on.
    const commentPicker = screen.getByLabelText('Sound for submitting a comment');
    expect(commentPicker).toHaveValue('ping');
    expect(commentPicker).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Play submitting a comment sound' })).toBeDisabled();

    // Applies immediately, like the other cosmetic sections.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('saves a switch as soon as it is toggled, without touching the sound', async () => {
    const api = await openSounds();

    fireEvent.click(screen.getByRole('checkbox', { name: /Submitting a comment/ }));
    expect(api.saveSettings).toHaveBeenCalledWith({ soundNewCommentEnabled: true });
    await act(async () => {});
    expect(screen.getByLabelText('Sound for submitting a comment')).toBeEnabled();

    fireEvent.click(screen.getByRole('checkbox', { name: /Submitting a new request/ }));
    expect(api.saveSettings).toHaveBeenCalledWith({ soundNewRequestEnabled: false });
    await act(async () => {});
    expect(screen.getByLabelText('Sound for submitting a new request')).toBeDisabled();
  });

  it('saves a picked sound for that action alone', async () => {
    const api = await openSounds();

    fireEvent.change(screen.getByLabelText('Sound for an agent submitting for review'), {
      target: { value: 'chime' },
    });
    expect(api.saveSettings).toHaveBeenCalledWith({ soundReadyForReview: 'chime' });
    await act(async () => {});
    expect(screen.getByLabelText('Sound for an agent submitting for review')).toHaveValue('chime');
    // The other rows' pickers are untouched.
    expect(screen.getByLabelText('Sound for submitting a new request')).toHaveValue('bubble');
  });
});
