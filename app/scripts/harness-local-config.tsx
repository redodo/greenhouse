// Harness for Project settings → Local configuration (the REAL
// ProjectConfigModal, src/renderer/src/ProjectConfigModal.tsx): a project's
// *uncommitted* `.greenhouse/` files, which is how a repo nobody has onboarded
// onto Greenhouse still gets a language server, a derived image, checks — or a
// Live Revision (design/configuration.md §1's "Project — developer" scope).
//
// Stubbed `window.api` only — everything visual is production code. The stub is
// behavioural, not canned: "Open folder" really flips the row to `local`, the way
// dropping a file into the folder it opens does, so the capture shows what the
// human would actually see rather than a mock-up of it.
import React from 'react';
import { createRoot } from 'react-dom/client';
import ProjectConfigModal from '../src/renderer/src/ProjectConfigModal';
import { makeProject } from '../src/renderer/src/test-fixtures';
import { installStubApi, type StubApi } from './lib/stub-api';

const PROJECT = makeProject({ id: 'p1', name: 'acme-platform' });

// The repo commits a Containerfile but no lsp.json — the exact case the overlay
// exists for, since a language server needs both. Nothing commits a
// `live-revision/` bundle, and this install has one of its own.
const COMMITTED: Record<string, boolean> = {
  Containerfile: true,
  'lsp.json': false,
  'checks.yaml': false, // neither layer has one: the row reads "not configured"
  'live-revision': false,
};
const local: Record<string, { size: number; modified: number } | { files: string[] }> = {
  'lsp.json': { size: 214, modified: Date.parse('2026-08-04T12:00:00Z') },
  'live-revision': { files: ['Containerfile', 'seed.mjs', 'start.sh'] },
};

const stub: StubApi = {
  getProjectConfigDir: async (projectId) => `/home/user/.greenhouse/projects/${projectId}/greenhouse`,
  listProjectConfig: async () =>
    (
      [
        ['Containerfile', 'file'],
        ['lsp.json', 'file'],
        ['checks.yaml', 'file'],
        ['live-revision', 'dir'],
      ] as [string, 'file' | 'dir'][]
    ).map(([name, kind]) => ({
      name,
      kind,
      local: local[name] ?? null,
      committed: COMMITTED[name],
    })),
  // The real one creates the folder and hands it to the OS file manager; here it
  // stands in for the human coming back having put a file in it.
  openConfigFolder: async (_projectId, name) => {
    if (!local[name]) local[name] = { size: 0, modified: Date.now() };
    return true;
  },
};
installStubApi(stub);

createRoot(document.getElementById('root')!).render(
  <ProjectConfigModal project={PROJECT} onClose={() => {}} />,
);
