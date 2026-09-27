import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DraftDetail from './DraftDetail';
import type { Config, Project } from './env';
import { makeConfig as fixtureConfig, makeProject as fixtureProject, makeTask } from './test-fixtures';

// The compose form of a DRAFT task, which is the one form a new request has: in
// the pane, and in the window a new request opens in (RequestWindow.tsx, via
// drafts.ts's openDraftWindow). What is asserted here is the form's conduct
// around leaving it and around the context directories; the branch fields have
// BranchField.test.tsx and the model and account choice
// RequestAgentChoice.test.tsx.

// A config that prefills a non-empty default model and effort: the form seeds
// those fields from config, so an untouched form has to read as untouched with
// them in place.
function makeConfig(overrides: Partial<Config> = {}): Config {
  return fixtureConfig({
    models: ['claude-opus', 'claude-sonnet'],
    efforts: ['low', 'medium', 'high'],
    ...overrides,
    settings: { model: 'claude-opus', effort: 'high', ...overrides.settings },
  });
}

const makeProject = (overrides: Partial<Project> = {}): Project =>
  fixtureProject({ name: 'demo', host_gitdir: '/repo/.git', last_used_branch: 'origin/main', ...overrides });

// A draft as createDraft leaves it: nothing typed, not kept, so the form offers
// Cancel / Save draft / Submit request.
const freshDraft = () =>
  makeTask({ id: 'd1', lifecycle: 'DRAFT', title: '', request_text: '', base_branch: 'origin/main', draft_saved: 0 });

function installApi(config: Config, project: Project) {
  const api = {
    getConfig: vi.fn().mockResolvedValue(config),
    onEvent: vi.fn().mockReturnValue(() => {}),
    getProject: vi.fn().mockResolvedValue(project),
    updateDraft: vi.fn().mockResolvedValue(undefined),
    startDraft: vi.fn().mockResolvedValue('t1'),
    deleteTask: vi.fn().mockResolvedValue(undefined),
    listBranches: vi.fn().mockResolvedValue(['origin/main', 'origin/master']),
    listDirs: vi.fn().mockResolvedValue([]),
    pickDirectory: vi.fn().mockResolvedValue(null),
    // Echo the typed path back as valid; a test overrides this to refuse it.
    checkDir: vi.fn().mockImplementation((dir: string) => Promise.resolve({ dir })),
  };
  // Only the handful of calls DraftDetail makes are stubbed.
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

async function mounted() {
  const api = installApi(makeConfig(), makeProject());
  render(<DraftDetail task={freshDraft()} />);
  await screen.findByText('/repo/.git');
  return api;
}

// Unmounted before the mocks are restored: an unmount writes any queued
// autosave, and a restored updateDraft returns no promise to catch.
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Cancel on a fresh draft deletes it, and the window a draft is composed in
// closes on the task:deleted that follows (RequestWindow.tsx). The discard
// prompt stands in the way only once there is something typed to lose.
describe('DraftDetail: leaving a fresh draft', () => {
  it('deletes a pristine draft outright when Cancel is clicked', async () => {
    const api = await mounted();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByText('Discard this request?')).not.toBeInTheDocument();
    expect(api.deleteTask).toHaveBeenCalledWith('d1');
  });

  it('deletes a pristine draft outright when Escape is pressed', async () => {
    const api = await mounted();

    await userEvent.keyboard('{Escape}');

    expect(screen.queryByText('Discard this request?')).not.toBeInTheDocument();
    expect(api.deleteTask).toHaveBeenCalledWith('d1');
  });

  it('still guards a genuinely edited form (Cancel pops the discard prompt)', async () => {
    const api = await mounted();

    // Type into the Title field so the form is really dirty. (Title is a plain
    // <input>; the description box is a contentEditable, which jsdom drives
    // unreliably; the title change alone is enough to flip `dirty`.)
    await userEvent.type(screen.getByPlaceholderText('Title'), 'add a button');

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByText('Discard this request?')).toBeInTheDocument();
    expect(api.deleteTask).not.toHaveBeenCalled();
  });

  it('offers Save draft, which keeps the draft and takes Cancel away', async () => {
    const api = await mounted();
    await userEvent.type(screen.getByPlaceholderText('Title'), 'add a button');

    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    expect(api.updateDraft).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ title: 'add a button', saved: true }),
    );
  });
});

// The request text autosaves on a debounce. Leaving the draft inside it used to
// cancel the pending write, which lost the last edit, and an attachment that
// had just landed on the strip with it.
describe('DraftDetail: an edit made just before leaving', () => {
  it('is written when the form unmounts inside the debounce', async () => {
    const api = await mounted();
    const saveAttachment = vi.fn().mockResolvedValue('attachment://file/ab-1.txt');
    Object.assign(window.api, { saveAttachment });
    const file = new File(['notes'], 'notes.txt', { type: 'text/plain' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(5) });

    await userEvent.upload(document.querySelector('.cb-file-input') as HTMLInputElement, file);
    await screen.findByText('notes.txt');
    const textSaves = () => api.updateDraft.mock.calls.filter(([, patch]) => 'requestText' in patch);
    expect(textSaves(), 'still inside the debounce').toEqual([]);

    cleanup();
    expect(textSaves()).toEqual([['d1', { requestText: '[notes.txt](attachment://file/ab-1.txt)\n' }]]);
  });

  // The draft row still names a chip's file when the chip is removed, so the
  // orchestrator keeps the file then; the text saved without it is what
  // unlinks it (Orchestrator#updateDraft). Leaving inside the debounce used to
  // skip that save, and the file stayed in the store for good.
  it('removes a chip taken off just before leaving from the saved text', async () => {
    const api = installApi(makeConfig(), makeProject());
    const deleteAttachment = vi.fn().mockResolvedValue(true);
    Object.assign(window.api, { deleteAttachment });
    render(
      <DraftDetail
        task={makeTask({
          id: 'd1',
          lifecycle: 'DRAFT',
          title: 'kept',
          request_text: 'look\n\n[notes.txt](attachment://file/ab-1.txt)\n',
          base_branch: 'origin/main',
          draft_saved: 1,
        })}
      />,
    );
    await screen.findByText('notes.txt');

    await userEvent.click(screen.getByTitle('Remove attachment'));
    expect(deleteAttachment).toHaveBeenCalledWith('attachment://file/ab-1.txt');
    cleanup();
    expect(api.updateDraft).toHaveBeenCalledWith('d1', { requestText: 'look' });
  });
});

describe('DraftDetail: context directories', () => {
  it('adds the folder straight to the list when the OS picker confirms', async () => {
    const api = await mounted();
    api.pickDirectory.mockResolvedValue('/home/you/reference');

    await userEvent.click(screen.getByTitle('Choose directory…'));

    // No second click on Add: the picked folder is a context directory now,
    // with its own remove button, the input is left as the human left it, and
    // the draft row has it already.
    expect(await screen.findByText('/home/you/reference')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('/path/to/reference/dir')).toHaveValue('');
    expect(api.updateDraft).toHaveBeenCalledWith('d1', { contextDirs: ['/home/you/reference'] });
  });

  it('leaves the list alone when the picker is cancelled', async () => {
    const api = await mounted();
    api.pickDirectory.mockResolvedValue(null);

    await userEvent.click(screen.getByTitle('Choose directory…'));

    await waitFor(() => expect(api.pickDirectory).toHaveBeenCalled());
    expect(document.querySelectorAll('.ctx-row')).toHaveLength(0);
  });

  // A typed path becomes a podman mount when the container is created, and a
  // mount whose source is missing fails the whole container, after the
  // request exists, when nothing about it is editable any more. So Add is
  // where a bad path is refused: the message lands under the field, nothing
  // enters the list, and the input keeps the spelling so it can be fixed.
  it('refuses a path the directory check rejects, keeping it in the input', async () => {
    const api = await mounted();
    api.checkDir.mockResolvedValue({ dir: '/missing/dir', error: 'no such directory' });

    const input = screen.getByPlaceholderText('/path/to/reference/dir');
    await userEvent.type(input, '/missing/dir');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText(/no such directory: \/missing\/dir/)).toBeInTheDocument();
    expect(document.querySelectorAll('.ctx-row')).toHaveLength(0);
    expect(input).toHaveValue('/missing/dir');
  });

  // The check answers the resolved absolute path (`~` expanded, trailing
  // separators dropped) and the list stores that: the value the mount will
  // actually use, and the one the orchestrator re-checks when the request is
  // filed.
  it('stores the resolved path the directory check answers', async () => {
    const api = await mounted();
    api.checkDir.mockResolvedValue({ dir: '/home/you/reference' });

    const input = screen.getByPlaceholderText('/path/to/reference/dir');
    await userEvent.type(input, '~/reference/');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText('/home/you/reference')).toBeInTheDocument();
    expect(api.checkDir).toHaveBeenCalledWith('~/reference/');
    expect(input).toHaveValue('');
  });
});
