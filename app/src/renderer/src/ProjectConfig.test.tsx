import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ProjectConfigModal from './ProjectConfigModal';
import { makeProject } from './test-fixtures';

// The developer-local `.greenhouse/` overlay's editing surface (design/
// configuration.md §1's "Project — developer" scope). What matters here is that
// the human can tell *which layer is winning* for each file, and that the
// orchestrator's save-time validation is surfaced rather than swallowed — a
// dropped `lsp.json` entry is otherwise indistinguishable from a language that
// just has no server.

afterEach(cleanup);

function installApi(over: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    listProjectConfig: vi.fn().mockResolvedValue([
      { name: 'Containerfile', local: null, committed: true },
      { name: 'lsp.json', local: { size: 12, modified: 1 }, committed: false },
      { name: 'checks.yaml', local: null, committed: false },
    ]),
    readProjectConfig: vi.fn().mockResolvedValue({
      name: 'lsp.json',
      content: '{"ts":{"cmd":["x"]}}',
      committed: null,
    }),
    writeProjectConfig: vi.fn().mockResolvedValue({ name: 'lsp.json', warnings: [] }),
    deleteProjectConfig: vi.fn().mockResolvedValue(true),
    ...over,
  } as Record<string, ReturnType<typeof vi.fn>>;
  (window as unknown as { api: unknown }).api = api;
  return api;
}

beforeEach(() => installApi());

it('says which layer each file comes from', async () => {
  render(<ProjectConfigModal project={makeProject()} onClose={() => {}} />);
  // A local override is marked as such; the file the repo carries is not.
  await waitFor(() => expect(screen.getByText('lsp.json')).toBeTruthy());
  const rows = document.querySelectorAll('.ctx-row');
  expect(rows[0].textContent).toContain('from the repo');
  expect(rows[1].querySelector('.local-config-pill')).toBeTruthy();
  expect(rows[2].textContent).toContain('not configured');
  // An override that doesn't exist yet is offered as an addition, not an edit.
  expect(screen.getAllByRole('button', { name: 'Add override' }).length).toBe(2);
  expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
});

it('surfaces the warnings a save came back with instead of just reporting success', async () => {
  const api = installApi({
    writeProjectConfig: vi.fn().mockResolvedValue({
      name: 'lsp.json',
      warnings: ['"ts" will be ignored — it needs a non-empty "command" array of strings.'],
    }),
  });
  render(<ProjectConfigModal project={makeProject({ id: 'p9' })} onClose={() => {}} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  await waitFor(() => expect(screen.getByRole('textbox')).toBeTruthy());
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.getByText(/"ts" will be ignored/)).toBeTruthy());
  expect(api.writeProjectConfig).toHaveBeenCalledWith('p9', 'lsp.json', '{"ts":{"cmd":["x"]}}');
  expect(screen.queryByText('✓ Saved')).toBeNull();
});

it('a rejected file reports the reason and leaves the editor open', async () => {
  installApi({
    writeProjectConfig: vi.fn().mockRejectedValue(new Error('lsp.json is not valid JSON: bad')),
  });
  render(<ProjectConfigModal project={makeProject()} onClose={() => {}} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  await waitFor(() => expect(screen.getByRole('textbox')).toBeTruthy());
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.getByText(/not valid JSON/)).toBeTruthy());
  expect(screen.getByRole('textbox')).toBeTruthy();
});

it('a new override starts from what the repo commits, not from blank', async () => {
  const api = installApi({
    readProjectConfig: vi.fn().mockResolvedValue({
      name: 'Containerfile',
      content: null,
      committed: 'RUN apt-get install -y zig\n',
    }),
  });
  render(<ProjectConfigModal project={makeProject() } onClose={() => {}} />);
  const [addFirst] = await screen.findAllByRole('button', { name: 'Add override' });
  await userEvent.click(addFirst);
  await waitFor(() =>
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('RUN apt-get install -y zig\n'),
  );
  // Nothing is written until Save — opening the editor must not create the file.
  expect(api.writeProjectConfig).not.toHaveBeenCalled();
  // And with no override yet there is nothing to remove.
  expect(screen.queryByRole('button', { name: 'Remove override' })).toBeNull();
});
