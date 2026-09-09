import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DraftDetail from './DraftDetail';
import { makeConfig, makeProject, makeTask } from './test-fixtures';

// The compose form's branch fields check what they hold against the project's
// repository when they lose focus (branch-field.tsx), so a base branch or tip
// that resolves to nothing is reported at the field rather than by the
// orchestrator refusing the request afterwards. Rendered through the real
// DraftDetail, since where the message goes is half the point.

const BRANCHES = ['main', 'origin/main'];

function installApi() {
  const api = {
    onEvent: vi.fn().mockReturnValue(() => {}),
    getConfig: vi.fn().mockResolvedValue(makeConfig()),
    getProject: vi
      .fn()
      .mockResolvedValue(makeProject({ host_gitdir: '/repo/.git', last_used_branch: 'main' })),
    updateDraft: vi.fn().mockResolvedValue(undefined),
    startDraft: vi.fn().mockResolvedValue('t1'),
    listBranches: vi.fn().mockResolvedValue(BRANCHES),
    listDirs: vi.fn().mockResolvedValue([]),
    checkRef: vi.fn(async (_dir: string, ref: string) => ({ valid: BRANCHES.includes(ref) })),
  };
  (window as unknown as { api: typeof api }).api = api;
  vi.stubGlobal('close', vi.fn());
  return api;
}

const baseField = (): HTMLInputElement => screen.getByPlaceholderText('Base branch');
const tipField = (): HTMLInputElement => screen.getByPlaceholderText('Fork off the base branch');

async function mounted() {
  const api = installApi();
  render(<DraftDetail task={makeTask({ id: 'd1', lifecycle: 'DRAFT', title: '', request_text: '', base_branch: 'main' })} />);
  await screen.findByText('/repo/.git');
  return api;
}

describe('the compose form’s branch fields', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports a base branch the repository does not have, on blur', async () => {
    const api = await mounted();

    await userEvent.clear(baseField());
    await userEvent.type(baseField(), 'mian');
    await userEvent.tab();

    await screen.findByText('✕ no such branch in this repository');
    expect(api.checkRef).toHaveBeenCalledWith('/repo/.git', 'mian');
    expect(baseField().className).toContain('invalid');

    // Editing it takes the message away again: it was about what was typed
    // before, and the next blur is what asks again.
    await userEvent.type(baseField(), 'x');
    expect(screen.queryByText('✕ no such branch in this repository')).not.toBeInTheDocument();
    expect(baseField().className).not.toContain('invalid');
  });

  it('leaves a branch the repository does have alone', async () => {
    await mounted();

    await userEvent.clear(baseField());
    await userEvent.type(baseField(), 'origin/main');
    await userEvent.tab();

    await waitFor(() => expect(window.api.checkRef).toHaveBeenCalledWith('/repo/.git', 'origin/main'));
    expect(screen.queryByText('✕ no such branch in this repository')).not.toBeInTheDocument();
  });

  it('checks both fields on submit, and files nothing while one is wrong', async () => {
    const api = await mounted();

    const description = document.querySelector('.comment-box .rich-input') as HTMLElement;
    await userEvent.type(description, 'rework the printer branch');
    // Typed and submitted without ever leaving the field, so the blur check
    // never ran and this is the pre-submit one.
    await userEvent.type(tipField(), 'no-such-tip');
    await userEvent.click(screen.getByRole('button', { name: 'Submit request' }));

    await screen.findByText('✕ no such branch in this repository');
    expect(api.startDraft).not.toHaveBeenCalled();

    // An empty tip is not an error: it means "fork off the base branch".
    await userEvent.clear(tipField());
    await userEvent.click(screen.getByRole('button', { name: 'Submit request' }));
    await waitFor(() => expect(api.startDraft).toHaveBeenCalled());
    expect(api.startDraft.mock.calls[0][1].baseBranch).toBe('main');
  });
});
