import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DraftDetail from './DraftDetail';
import { makeConfig, makeProject, makeTask } from './test-fixtures';
import type { Config } from './env';

const config = makeConfig({
  models: ['opus', 'sonnet'],
  efforts: ['medium', 'high', 'max'],
  settings: { model: 'opus', effort: 'medium' },
  accounts: [
    { id: 'claude', label: 'Claude account', type: 'login', vendor: 'claude', present: true, isDefault: true },
    { id: 'codex', label: 'Codex account', type: 'codex', vendor: 'codex', present: true, isDefault: false },
  ],
  agents: {
    claude: { models: ['opus', 'sonnet'].map((id) => ({ id, label: id, efforts: ['medium', 'high', 'max'], defaultEffort: 'medium' })) },
    codex: { models: [{ id: 'gpt-6-astra', label: 'GPT-6-Astra', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' }] },
  },
});

function installApi(getConfig = vi.fn<() => Promise<Config>>().mockResolvedValue(config)) {
  const listeners = new Set<Parameters<Window['api']['onEvent']>[0]>();
  vi.spyOn(window, 'close').mockImplementation(() => {});
  const api = {
    getConfig,
    onEvent: vi.fn((cb: Parameters<Window['api']['onEvent']>[0]) => {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    }),
    emit: (name: string, data: unknown) => listeners.forEach((cb) => cb({ name, data })),
    getProject: vi.fn().mockResolvedValue(makeProject()),
    updateDraft: vi.fn().mockResolvedValue(undefined),
    startDraft: vi.fn().mockResolvedValue(undefined),
    listBranches: vi.fn().mockResolvedValue(['main']),
    checkRef: vi.fn().mockResolvedValue({ valid: true }),
  };
  Object.assign(window, { api });
  return api;
}

// Unmounted before the mocks are restored: an unmount writes any queued
// autosave, and a restored updateDraft returns no promise to catch.
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const draft = (model: string, effort = 'high', account_id: string | null = null) => makeTask({
  id: 'draft', lifecycle: 'DRAFT', title: 'Check the chosen model', request_text: 'Use the selected account and model.',
  base_branch: 'main', model, effort, account_id,
});

it.each([
  ['gpt-6-astra', 'high', null, 'opus', 'high'],
  ['opus', 'max', 'codex', 'gpt-6-astra', 'medium'],
  ['sonnet', 'max', 'claude', 'sonnet', 'max'],
])('submits the displayed choices when reopening %s/%s under %s', async (model, effort, accountId, expectedModel, expectedEffort) => {
  const api = installApi();
  render(<DraftDetail task={draft(model!, effort!, accountId)} />);
  await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue(expectedModel));
  expect(screen.getByLabelText('Effort')).toHaveValue(expectedEffort);
  fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
  await waitFor(() => expect(api.startDraft).toHaveBeenCalledWith('draft', expect.objectContaining({ model: expectedModel, effort: expectedEffort, accountId: accountId ?? '' })));
  if (model !== expectedModel || effort !== expectedEffort) {
    expect(api.updateDraft).toHaveBeenCalledWith('draft', expect.objectContaining({ model: expectedModel, effort: expectedEffort }));
  }
});

it('submits Opus after switching from a Codex account to a Claude account', async () => {
  const api = installApi();
  render(<DraftDetail task={draft('gpt-6-astra', 'high', 'codex')} />);
  await screen.findByRole('button', { name: 'Claude account' });
  fireEvent.click(screen.getByRole('button', { name: 'Claude account' }));
  expect(screen.getByLabelText('Model')).toHaveValue('opus');
  fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
  await waitFor(() => expect(api.startDraft).toHaveBeenCalledWith('draft', expect.objectContaining({ accountId: 'claude', model: 'opus' })));
});

it('ignores a config response from the discarded StrictMode effect after an account selection', async () => {
  let finishFirst!: (c: Config) => void;
  const getConfig = vi.fn<() => Promise<Config>>()
    .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
    .mockResolvedValue(config);
  const api = installApi(getConfig);
  render(<React.StrictMode><DraftDetail task={draft('', '')} /></React.StrictMode>);
  await screen.findByRole('button', { name: 'Codex account' });
  fireEvent.click(screen.getByRole('button', { name: 'Codex account' }));
  await act(async () => finishFirst(config));
  expect(screen.getByLabelText('Model')).toHaveValue('gpt-6-astra');
  fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
  await waitFor(() => expect(api.startDraft).toHaveBeenCalledWith('draft', expect.objectContaining({ accountId: 'codex', model: 'gpt-6-astra' })));
});


{
  const renderForm = () => render(<DraftDetail task={draft('opus', 'max')} />);
  const expectSubmission = async (api: ReturnType<typeof installApi>, model: string, effort: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
    await waitFor(() => expect(api.startDraft).toHaveBeenCalledWith('draft', expect.objectContaining({ model, effort })));
  };
  const codexAccounts = config.accounts.map((a) => ({ ...a, isDefault: a.id === 'codex' }));

  it('updates the displayed and submitted choices when the default account changes', async () => {
    const api = installApi();
    renderForm();
    await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('opus'));
    act(() => api.emit('accounts:updated', codexAccounts));
    expect(document.querySelector('.toggle-group button.active')).toHaveTextContent('Default (Codex account)');
    expect(screen.getByLabelText('Model')).toHaveValue('gpt-6-astra');
    expect(screen.getByLabelText('Effort')).toHaveValue('medium');
    expect(api.updateDraft).toHaveBeenCalledWith('draft', { model: 'gpt-6-astra', effort: 'medium' });
    await expectSubmission(api, 'gpt-6-astra', 'medium');
  });

  it('preserves a compatible explicit choice when another account becomes the default', async () => {
    const api = installApi();
    renderForm();
    await screen.findByRole('button', { name: 'Claude account' });
    fireEvent.click(screen.getByRole('button', { name: 'Claude account' }));
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'sonnet' } });
    fireEvent.change(screen.getByLabelText('Effort'), { target: { value: 'high' } });
    act(() => api.emit('accounts:updated', codexAccounts));
    expect(screen.getByLabelText('Model')).toHaveValue('sonnet');
    await expectSubmission(api, 'sonnet', 'high');
  });

  it.each(['accounts:updated', 'config:updated'])('keeps a %s event that arrives before startup finishes', async (event) => {
    let finish!: (c: Config) => void;
    const api = installApi(vi.fn<() => Promise<Config>>().mockImplementation(() => new Promise((resolve) => { finish = resolve; })));
    renderForm();
    expect(screen.getByRole('button', { name: 'Submit request' })).toBeDisabled();
    act(() => api.emit(event, event === 'accounts:updated' ? codexAccounts : { ...config, accounts: codexAccounts }));
    await act(async () => finish(config));
    expect(screen.getByLabelText('Model')).toHaveValue('gpt-6-astra');
    await expectSubmission(api, 'gpt-6-astra', 'medium');
  });

  it('corrects an effort that the newly selected model does not accept', async () => {
    const api = installApi();
    renderForm();
    await screen.findByRole('button', { name: 'Codex account' });
    const limitedModel = { id: 'gpt-limited', label: 'Limited model', efforts: ['low'], defaultEffort: 'low' };
    act(() => api.emit('config:updated', {
      ...config,
      agents: { ...config.agents, codex: { models: [...config.agents!.codex.models, limitedModel] } },
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Codex account' }));
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'gpt-limited' } });
    expect(screen.getByLabelText('Effort')).toHaveValue('low');
    await expectSubmission(api, 'gpt-limited', 'low');
  });

  it('ignores incompatible defaults stored on an account', async () => {
    const invalidDefaults = { ...config, accounts: config.accounts.map((a) => ({ ...a, defaultModel: 'gpt-6-astra', defaultEffort: 'invalid' })) };
    const api = installApi(vi.fn<() => Promise<Config>>().mockResolvedValue(invalidDefaults));
    renderForm();
    await screen.findByRole('button', { name: 'Claude account' });
    fireEvent.click(screen.getByRole('button', { name: 'Claude account' }));
    expect(screen.getByLabelText('Model')).toHaveValue('opus');
    expect(screen.getByLabelText('Effort')).toHaveValue('medium');
    await expectSubmission(api, 'opus', 'medium');
  });
}

describe('advisor', () => {
  const withAdvisor = (model: string, advisor: string | null, account_id: string | null = null) =>
    makeTask({ ...draft(model, 'high', account_id), advisor });
  const optionsOf = (el: HTMLElement) => Array.from((el as HTMLSelectElement).options).map((o) => o.value);

  it('starts unchecked with the dropdown disabled, and submits no advisor', async () => {
    const api = installApi();
    render(<DraftDetail task={withAdvisor('sonnet', null)} />);
    const box = await screen.findByRole('checkbox', { name: 'Use an advisor' });
    expect(box).not.toBeChecked();
    expect(screen.getByLabelText('Advisor model')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
    await waitFor(() => expect(api.startDraft).toHaveBeenCalledWith('draft', expect.objectContaining({ advisor: '' })));
  });

  it('lists only the advisors that can advise the chosen model', async () => {
    installApi();
    render(<DraftDetail task={withAdvisor('sonnet', null)} />);
    const pick = await screen.findByLabelText('Advisor model');
    expect(optionsOf(pick)).toEqual(['sonnet', 'opus', 'fable']);
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'opus' } });
    expect(optionsOf(screen.getByLabelText('Advisor model'))).toEqual(['opus', 'fable']);
  });

  it('checking the box saves and submits the advisor the dropdown shows', async () => {
    const api = installApi();
    render(<DraftDetail task={withAdvisor('sonnet', null)} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Use an advisor' }));
    expect(api.updateDraft).toHaveBeenCalledWith('draft', { advisor: 'opus' });
    fireEvent.change(screen.getByLabelText('Advisor model'), { target: { value: 'fable' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
    await waitFor(() => expect(api.startDraft).toHaveBeenCalledWith('draft', expect.objectContaining({ advisor: 'fable' })));
  });

  it('replaces an advisor the new model cannot accept', async () => {
    const api = installApi();
    render(<DraftDetail task={withAdvisor('sonnet', 'sonnet')} />);
    await waitFor(() => expect(screen.getByLabelText('Advisor model')).toHaveValue('sonnet'));
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'opus' } });
    expect(screen.getByLabelText('Advisor model')).toHaveValue('opus');
    expect(api.updateDraft).toHaveBeenCalledWith('draft', { advisor: 'opus' });
  });

  it('is hidden for a Codex account, which submits no advisor', async () => {
    const api = installApi();
    render(<DraftDetail task={withAdvisor('gpt-6-astra', 'opus', 'codex')} />);
    await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('gpt-6-astra'));
    expect(screen.queryByRole('checkbox', { name: 'Use an advisor' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
    await waitFor(() => expect(api.startDraft).toHaveBeenCalledWith('draft', expect.objectContaining({ advisor: '' })));
  });
});
