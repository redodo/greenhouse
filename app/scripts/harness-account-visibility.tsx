// React entry for the account-visibility harness
// (harness-account-visibility.html / screenshot-account-visibility.sh).
//
// Mounts the two real surfaces that name a Claude account — DraftDetail's
// compose form and RequestDetail's header row — side by side on a stubbed IPC
// layer, so one capture shows both. `window.__setAccounts(n)` swaps the
// stubbed config between an install with a single account and one with two,
// remounting both panes; that is the whole subject: with one account there is
// no choice to offer, so neither surface mentions accounts at all.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import DraftDetail from '../src/renderer/src/DraftDetail';
import RequestDetail from '../src/renderer/src/RequestDetail';
import type { Account } from '../src/renderer/src/env';
import { makeConfig, makeMessage, makeProject, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';

const ACCOUNTS: Account[] = [
  { id: 'a1', label: 'Work', type: 'login', isDefault: true, present: true, scopes: ['user:inference', 'user:profile'] },
  { id: 'a2', label: 'Personal', type: 'login', isDefault: false, present: true, scopes: ['user:inference', 'user:profile'] },
];

let accountCount = 1;

const PROJECT = makeProject({ id: 'p1', name: 'Greenhouse', host_gitdir: '/home/human/src/greenhouse/.git' });

const DRAFT = makeTask({
  id: 'd1',
  project_id: 'p1',
  lifecycle: 'DRAFT',
  title: 'Retry a truncated signal line',
  request_text: 'The watcher should retry a signal line that arrives half-written.',
});

const REQUEST = makeTask({
  id: 'bc445213',
  project_id: 'p1',
  lifecycle: 'CLARIFYING',
  is_waiting_on_user: 1,
  title: 'Retry a truncated signal line',
  base_branch: 'main',
  model: 'opus',
  effort: 'high',
});

installStubApi({
  getConfig: async () => makeConfig({ accounts: ACCOUNTS.slice(0, accountCount), models: ['opus', 'sonnet'], efforts: ['high', 'low'] }),
  getProject: async () => PROJECT,
  listBranches: async () => ['main'],
  getConversation: async () => ({
    messages: [
      makeMessage({
        id: 'm1',
        task_id: 'bc445213',
        kind: 'questions',
        body: 'Should the retry live in the watcher, or in the caller that reads the file?',
        created_at: Date.parse('2026-08-25T09:12:00Z'),
      }),
    ],
    previews: [],
    widgets: [],
    suggestions: [],
  }),
  onEvent: () => () => {},
});

function Harness(): React.ReactElement {
  const [n, setN] = useState(accountCount);
  (window as unknown as { __setAccounts: (c: number) => void }).__setAccounts = (c) => {
    accountCount = c;
    setN(c);
  };
  return (
    <div className="harness-cols">
      <main className="detail">
        <DraftDetail key={`draft-${n}`} task={DRAFT} />
      </main>
      <main className="detail">
        <RequestDetail key={`request-${n}`} task={REQUEST} />
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
