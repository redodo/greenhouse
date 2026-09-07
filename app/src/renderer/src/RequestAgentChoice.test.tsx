import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import DraftDetail from './DraftDetail';
import NewRequestWindow from './NewRequestWindow';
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
    createTask: vi.fn().mockResolvedValue('created'),
    getProject: vi.fn().mockResolvedValue(makeProject()),
    updateDraft: vi.fn().mockResolvedValue(undefined),
    startDraft: vi.fn().mockResolvedValue(undefined),
    listBranches: vi.fn().mockResolvedValue(['main']),
    checkRef: vi.fn().mockResolvedValue({ valid: true }),
  };
  Object.assign(window, { api });
  return api;
}

afterEach(() => vi.restoreAllMocks());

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


for (const form of ['draft', 'new window'] as const) {
  const renderForm = () => render(form === 'draft'
    ? <DraftDetail task={draft('opus', 'max')} />
    : <NewRequestWindow projectId="project" initialText="Use the selected model." />);
  const expectSubmission = async (api: ReturnType<typeof installApi>, model: string, effort: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
    const fields = expect.objectContaining({ model, effort });
    await waitFor(() => form === 'draft'
      ? expect(api.startDraft).toHaveBeenCalledWith('draft', fields)
      : expect(api.createTask).toHaveBeenCalledWith(fields));
  };
  const codexAccounts = config.accounts.map((a) => ({ ...a, isDefault: a.id === 'codex' }));

  it(`${form} updates the displayed and submitted choices when the default account changes`, async () => {
    const api = installApi();
    renderForm();
    await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('opus'));
    act(() => api.emit('accounts:updated', codexAccounts));
    expect(document.querySelector('.toggle-group button.active')).toHaveTextContent('Default (Codex account)');
    expect(screen.getByLabelText('Model')).toHaveValue('gpt-6-astra');
    expect(screen.getByLabelText('Effort')).toHaveValue('medium');
    if (form === 'draft') {
      expect(api.updateDraft).toHaveBeenCalledWith('draft', { model: 'gpt-6-astra', effort: 'medium' });
    }
    await expectSubmission(api, 'gpt-6-astra', 'medium');
  });

  it(`${form} preserves a compatible explicit choice when another account becomes the default`, async () => {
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

  it.each(['accounts:updated', 'config:updated'])(`${form} keeps a %s event that arrives before startup finishes`, async (event) => {
    let finish!: (c: Config) => void;
    const api = installApi(vi.fn<() => Promise<Config>>().mockImplementation(() => new Promise((resolve) => { finish = resolve; })));
    renderForm();
    expect(screen.getByRole('button', { name: 'Submit request' })).toBeDisabled();
    act(() => api.emit(event, event === 'accounts:updated' ? codexAccounts : { ...config, accounts: codexAccounts }));
    await act(async () => finish(config));
    expect(screen.getByLabelText('Model')).toHaveValue('gpt-6-astra');
    await expectSubmission(api, 'gpt-6-astra', 'medium');
  });

  it(`${form} corrects an effort that the newly selected model does not accept`, async () => {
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

  it(`${form} ignores incompatible defaults stored on an account`, async () => {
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
