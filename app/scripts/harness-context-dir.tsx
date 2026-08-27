// React entry for the context-directory picker harness
// (harness-context-dir.html / screenshot-context-dir.sh). Mounts the REAL
// NewRequestWindow from src/renderer/src/NewRequestWindow.tsx on a stubbed IPC
// layer, so the folder button, the list of context directories and the styles
// around them are the shipped ones.
//
// The one thing that cannot be real here is the OS folder chooser:
// `pickDirectory` opens a native GTK dialog from the main process, which is its
// own window and so is invisible to the Chrome DevTools Protocol the capture
// drives. It is stubbed with the paths a human would have picked, answering
// after a beat the way a dialog someone is clicking through does.
import React from 'react';
import { createRoot } from 'react-dom/client';
import NewRequestWindow from '../src/renderer/src/NewRequestWindow';
import { makeConfig, makeProject } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';

const PICKS = ['/home/jane/src/design-system', '/home/jane/notes/api-contract'];
let picked = 0;

installStubApi({
  getConfig: async () => makeConfig({ models: ['opus', 'sonnet', 'haiku', 'fable'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }),
  getProject: async () =>
    makeProject({ id: 'p1', name: 'Greenhouse', host_gitdir: '/home/jane/src/greenhouse/.git' }),
  listBranches: async () => ['origin/main', 'origin/master'],
  listDirs: async () => [],
  // Stands in for the native dialog: the delay is the human clicking through it.
  pickDirectory: async () => {
    await new Promise((r) => setTimeout(r, 700));
    return PICKS[picked++] ?? null;
  },
});

createRoot(document.getElementById('root')!).render(<NewRequestWindow projectId="p1" />);
