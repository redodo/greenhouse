// Harness for Project settings → Local configuration (the REAL
// ProjectConfigModal, src/renderer/src/ProjectConfigModal.tsx): the editor for a
// project's *uncommitted* `.greenhouse/` files, which is how a repo nobody has
// onboarded onto Greenhouse still gets a language server, a derived image or checks
// (design/configuration.md §1's "Project — developer" scope).
//
// Stubbed `window.api` only — everything visual is production code. The stub is
// behavioural, not canned: it really holds the local override it's handed, and it
// really answers with the validation warnings the orchestrator's
// validateLocalConfigFile produces for a dropped `lsp.json` entry, so the capture
// shows what the human would actually see rather than a mock-up of it.
import React from 'react';
import { createRoot } from 'react-dom/client';
import ProjectConfigModal from '../src/renderer/src/ProjectConfigModal';
import { makeProject } from '../src/renderer/src/test-fixtures';
import { installStubApi, type StubApi } from './lib/stub-api';

const PROJECT = makeProject({ id: 'p1', name: 'acme-platform' });

// The repo commits a Containerfile but no lsp.json — the exact case the overlay
// exists for, since a language server needs both.
const COMMITTED: Record<string, string | null> = {
  Containerfile: 'RUN apt-get update && apt-get install -y postgresql-client\n',
  'lsp.json': null,
  'checks.yaml': null,
};
const local: Record<string, string> = {
  'lsp.json':
    '{\n  "typescript": {\n    "command": ["typescript-language-server", "--stdio"],\n    "extensions": [".ts", ".tsx"]\n  },\n  "python": {\n    "command": ["pyright-langserver", "--stdio"]\n  }\n}\n',
};

const stub: StubApi = {
  getProjectConfigDir: async (projectId) => `/home/user/.greenhouse/projects/${projectId}/greenhouse`,
  listProjectConfig: async () =>
    ['Containerfile', 'lsp.json', 'checks.yaml'].map((name) => ({
      name,
      local: local[name] ? { size: local[name].length, modified: Date.parse('2026-08-04T12:00:00Z') } : null,
      committed: COMMITTED[name] != null,
    })),
  readProjectConfig: async (_projectId, name) => ({
    name,
    content: local[name] ?? null,
    committed: COMMITTED[name] ?? null,
  }),
  // The same warning the orchestrator answers with: an entry without `extensions`
  // parses fine and then never matches a file, which is worth saying at save time
  // rather than leaving as a peek that mysteriously never appears.
  writeProjectConfig: async (_projectId, name, content) => {
    local[name] = content;
    return {
      name,
      warnings: /"python":\s*\{\s*"command"/.test(content)
        ? ['"python" has no "extensions", so it will never match a file.']
        : [],
    };
  },
  deleteProjectConfig: async (_projectId, name) => {
    delete local[name];
    return true;
  },
};
installStubApi(stub);

createRoot(document.getElementById('root')!).render(
  <ProjectConfigModal project={PROJECT} onClose={() => {}} />,
);
