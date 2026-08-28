import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ProjectConfigModal from './ProjectConfigModal';
import { makeProject } from './test-fixtures';

// The developer-local `.greenhouse/` overlay's surface (design/configuration.md
// §1's "Project — developer" scope). What matters here is that the human can tell
// *which layer is winning* for each surface, and that every one of them — the
// three files and the `live-revision/` bundle — opens the folder its override
// lives in, since that is where the editing happens now
// (design/live-revision-spike.md §2.1, decision 2).

afterEach(cleanup);

function installApi(over: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    listProjectConfig: vi.fn().mockResolvedValue([
      { name: 'Containerfile', kind: 'file', local: null, committed: true },
      { name: 'lsp.json', kind: 'file', local: { size: 12, modified: 1 }, committed: false },
      { name: 'checks.yaml', kind: 'file', local: null, committed: false },
      { name: 'live-revision', kind: 'dir', local: { files: ['Containerfile', 'start.sh'] }, committed: false },
    ]),
    getProjectConfigDir: vi.fn().mockResolvedValue('/home/u/.greenhouse/projects/p1/greenhouse'),
    openConfigFolder: vi.fn().mockResolvedValue(true),
    ...over,
  } as Record<string, ReturnType<typeof vi.fn>>;
  (window as unknown as { api: unknown }).api = api;
  return api;
}

beforeEach(() => installApi());

it('says which layer each surface comes from', async () => {
  render(<ProjectConfigModal project={makeProject()} onClose={() => {}} />);
  // A local override is marked as such; the file the repo carries is not.
  await waitFor(() => expect(screen.getByText('lsp.json')).toBeTruthy());
  const rows = document.querySelectorAll('.ctx-row');
  expect(rows[0].textContent).toContain('from the repo');
  expect(rows[1].querySelector('.local-config-pill')).toBeTruthy();
  expect(rows[2].textContent).toContain('not configured');
  // An override that doesn't exist yet is offered as an addition, not an edit.
  expect(screen.getAllByRole('button', { name: 'Add override…' }).length).toBe(2);
  expect(screen.getAllByRole('button', { name: 'Open folder' }).length).toBe(2);
});

it('shows the live-revision bundle as a directory, with the files it holds', async () => {
  render(<ProjectConfigModal project={makeProject()} onClose={() => {}} />);
  await waitFor(() => expect(screen.getByText('live-revision/')).toBeTruthy());
  const row = document.querySelectorAll('.ctx-row')[3];
  expect(row.textContent).toContain('Containerfile, start.sh');
});

it('opens the folder an override lives in, and re-reads the list on the way back', async () => {
  const api = installApi();
  render(<ProjectConfigModal project={makeProject({ id: 'p9' })} onClose={() => {}} />);
  await waitFor(() => expect(screen.getByText('live-revision/')).toBeTruthy());
  const rows = document.querySelectorAll('.ctx-row');
  await userEvent.click(rows[3].querySelector('button') as HTMLButtonElement);
  expect(api.openConfigFolder).toHaveBeenCalledWith('p9', 'live-revision');
  // Whatever the human did in there is what the list should then show.
  await waitFor(() => expect(api.listProjectConfig.mock.calls.length).toBeGreaterThan(1));
});

it('blocks scrolling from reaching the settings card it is stacked on', async () => {
  // This modal is mounted inside ProjectSettingsModal's own scrollable card,
  // so an unblocked wheel over its backdrop scrolled that card behind it.
  const { container } = render(<ProjectConfigModal project={makeProject()} onClose={() => {}} />);
  await screen.findByText('Containerfile');
  const backdrop = container.querySelector('.modal-backdrop')!;

  const overScrim = new WheelEvent('wheel', { bubbles: true, cancelable: true });
  backdrop.dispatchEvent(overScrim);
  expect(overScrim.defaultPrevented).toBe(true);

  // Its own card keeps scrolling.
  const overCard = new WheelEvent('wheel', { bubbles: true, cancelable: true });
  container.querySelector('.modal')!.dispatchEvent(overCard);
  expect(overCard.defaultPrevented).toBe(false);
});

it('reports a folder that would not open instead of looking like it did', async () => {
  installApi({ openConfigFolder: vi.fn().mockResolvedValue(false) });
  render(<ProjectConfigModal project={makeProject()} onClose={() => {}} />);
  const [addFirst] = await screen.findAllByRole('button', { name: 'Add override…' });
  await userEvent.click(addFirst);
  await waitFor(() => expect(screen.getByText(/Could not open that folder/)).toBeTruthy());
});
