// Where the caret is when each of the two project forms opens.
//
// The new-project form is a form the human came to type into, so it focuses its
// Name field. Project settings is opened to change any one of a dozen things,
// most of them below the name the project already has, so it focuses nothing and
// leaves the focus on the backdrop root that answers Escape (overlay-escape.ts).
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import NewProjectModal from './NewProjectModal';
import ProjectSettingsModal from './ProjectSettingsModal';
import { makeProject } from './test-fixtures';

afterEach(cleanup);

it('puts the caret in the name field of a new project', async () => {
  (window as unknown as { api: unknown }).api = {
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    checkHostRepo: vi.fn().mockResolvedValue({ valid: true }),
  };
  render(<NewProjectModal onClose={() => {}} onCreated={() => {}} />);
  const name = screen.getByPlaceholderText('e.g. Orchard');
  await waitFor(() => expect(document.activeElement).toBe(name));
});

it('focuses no field in an existing project’s settings', async () => {
  const project = makeProject({ name: 'greenhouse' });
  const { container } = render(
    <ProjectSettingsModal project={project} requestCount={0} onClose={() => {}} />,
  );
  const backdrop = container.querySelector('.modal-backdrop');
  await waitFor(() => expect(document.activeElement).toBe(backdrop));
  expect(document.activeElement?.tagName).not.toBe('INPUT');
});
