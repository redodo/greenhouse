// React entry for the Claude Code version harness (harness-claude-update.html /
// screenshot-claude-update.sh). Mounts the REAL Configuration popout
// (ConfigSettings.tsx's ConfigWindow) on a stubbed IPC layer and opens it on
// its Claude Code section, so the version card (ClaudeCodeUpdate.tsx) and the
// automatic update's switch under it are the shipped ones rather than a
// mock-up.
//
// One state per load, chosen with `?state=`:
//   update    installed is behind npm's `latest`: the up arrow and the button.
//   updating  the same, with the rebuild running (the automatic update's, or
//               the button's): the button held and the line saying so.
//   current   installed matches latest: the checkmark.
//   unknown   no comparison to show (image never built / check failed): the
//               question mark.
//
// Only the IPC is fixture data; the component and the stylesheet are shipped.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigWindow } from '../src/renderer/src/ConfigSettings';
import { makeConfig, makeSettings } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { ClaudeUpdateStatus } from '../src/renderer/src/env';

// fetchedAt is deliberately in the past, and a different age per state, so the
// card's "Checked" row shows real relative phrasing rather than every frame
// reading "less than a minute ago".
const MIN = 60_000;
const STATES: Record<string, ClaudeUpdateStatus> = {
  update: { installed: '2.1.200', latest: '2.1.220', updateAvailable: true, updating: false, error: null, fetchedAt: Date.now() - 8 * MIN },
  updating: { installed: '2.1.200', latest: '2.1.220', updateAvailable: true, updating: true, error: null, fetchedAt: Date.now() - 8 * MIN },
  current: { installed: '2.1.220', latest: '2.1.220', updateAvailable: false, updating: false, error: null, fetchedAt: Date.now() - 95 * MIN },
  unknown: { installed: null, latest: '2.1.220', updateAvailable: false, updating: false, error: null, fetchedAt: Date.now() - 40 * MIN },
};

const state = new URLSearchParams(location.search).get('state') ?? 'current';
const status = STATES[state] ?? STATES.current;

installStubApi({
  // The switch as a fresh install has it: on (orchestrator/src/settings.ts).
  getConfig: async () => makeConfig({ settings: makeSettings({ claudeAutoUpdate: true }) }),
  saveSettings: async () => makeConfig({ settings: makeSettings({ claudeAutoUpdate: true }) }),
  claudeUpdateStatus: async () => status,
  updateClaudeCode: async () => status,
  listAccounts: async () => [],
  listDirs: async () => [],
  defaultTerminalCommand: async () => 'x-terminal-emulator -e',
  onEvent: () => () => {},
});

createRoot(document.getElementById('root')!).render(
  <div className="harness-row">
    <ConfigWindow />
  </div>,
);

// ConfigWindow opens on Claude login (the section a real install needs first),
// so click through to the one this harness is about. Polled rather than done in
// one frame: createRoot().render commits asynchronously, so the nav isn't in the
// DOM yet on the first tick after it returns.
const openClaudeCode = (): void => {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('.config-nav-btn')].find(
    (b) => b.textContent === 'Claude Code',
  );
  if (tab) tab.click();
  else requestAnimationFrame(openClaudeCode);
};
requestAnimationFrame(openClaudeCode);
