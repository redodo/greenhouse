// React entry for the base-branch check harness (harness-branch-check.html /
// screenshot-branch-check.sh). Mounts the REAL NewRequestWindow from
// src/renderer/src/NewRequestWindow.tsx on a stubbed IPC layer, so the fields,
// the Submit button and the error the form renders under them are the shipped
// ones.
//
// The one thing that cannot be real here is the orchestrator: a capture has no
// server process, no project and no repository. `checkRef` — the call the field
// makes when it loses focus — is stubbed against the same branch list this stub
// answers `listBranches` with, and `createTask` applies the check the real one
// runs (Orchestrator#requireRefsExist) as the backstop it is. Everything
// downstream of the answer, which is what the capture is of, is the real
// component.
import React from 'react';
import { createRoot } from 'react-dom/client';
import NewRequestWindow from '../src/renderer/src/NewRequestWindow';
import { makeConfig, makeProject } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';

const BRANCHES = ['main', 'origin/main', 'origin/preview', 'release/2026-08'];

installStubApi({
  getConfig: async () => makeConfig({ settings: { model: '', effort: '' } }),
  getProject: async () =>
    makeProject({
      id: 'p1',
      name: 'Greenhouse',
      host_gitdir: '/home/jane/src/greenhouse/.git',
      last_used_branch: 'main',
    }),
  listBranches: async () => BRANCHES,
  listDirs: async () => [],
  checkRef: async (_hostGitDir, ref) => ({ valid: BRANCHES.includes(ref) }),
  createTask: async ({ baseBranch, tip }) => {
    if (!BRANCHES.includes(baseBranch))
      throw new Error(`no such base branch in the repository: ${baseBranch}`);
    if (tip && !BRANCHES.includes(tip))
      throw new Error(`no such tip in the repository: ${tip}`);
    return 'abcd1234';
  },
});

createRoot(document.getElementById('root')!).render(<NewRequestWindow projectId="p1" />);
