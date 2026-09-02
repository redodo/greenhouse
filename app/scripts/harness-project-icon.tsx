// React entry for the project-icon harness (harness-project-icon.html /
// screenshot-project-icon.sh). Mounts the REAL App on a stubbed IPC layer, so
// what is photographed is the nav rail's own discs (App.tsx's RailProject) and
// the real Icon field in Project settings (project-icon.tsx), not a mock-up.
//
// Four projects, because the point of an icon is telling one project from
// another at a glance: one already wears an emoji, one a picture, and two are
// still on the initials the rail has always drawn.
//
// `updateProject` really writes the icon and broadcasts `project:updated`, so
// the capture shows the rail picking up a pick the way the app does rather than
// posed frames. `saveAttachment` stands in for the attachments store: it hands
// back an inline `data:` URL instead of the `attachment://img/…` one the main
// process answers with, since the privileged `attachment:` scheme only exists
// inside the app itself. Everything before that point is production code, the
// canvas downscale in attachments.tsx included.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import { makeConfig, makeProject, makeSettings, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { Project, Task } from '../src/renderer/src/env';

const now = Date.now();

// A 44px camomile-on-slate square, standing in for the picture a human would
// pick off their computer: drawn here rather than shipped as a fixture file so
// the harness needs nothing but itself, and small enough to read as an icon.
const PICTURE =
  'data:image/svg+xml;base64,' +
  btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">` +
      `<rect width="64" height="64" fill="#1f2937"/>` +
      `<circle cx="32" cy="32" r="16" fill="#fbbf24"/>` +
      `<circle cx="32" cy="32" r="6" fill="#111827"/>` +
      `</svg>`,
  );

// The picture the stubbed file dialog answers with: a 240px 'G' on a teal
// gradient, drawn here so the harness carries no binary fixture. Bytes, not a
// data: URL, because that is what a picked file is by the time the renderer sees
// it (env.d.ts's PickedImage).
async function drawLogo(): Promise<Uint8Array<ArrayBuffer>> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 240;
  const ctx = canvas.getContext('2d')!;
  const bg = ctx.createLinearGradient(0, 0, 240, 240);
  bg.addColorStop(0, '#0f766e');
  bg.addColorStop(1, '#065f46');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 240, 240);
  ctx.fillStyle = '#fde68a';
  ctx.font = 'bold 140px system-ui';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('G', 120, 130);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  return new Uint8Array(await blob!.arrayBuffer());
}

const projects = new Map<string, Project>(
  [
    makeProject({ id: 'p1', name: 'Greenhouse', host_gitdir: '/src/greenhouse/.git', sort_order: 0 }),
    makeProject({
      id: 'p2',
      name: 'Wintergarden',
      host_gitdir: '/src/wintergarden/.git',
      sort_order: 1,
      icon: '🌿',
      github: null,
    }),
    makeProject({
      id: 'p3',
      name: 'Seed Ledger',
      host_gitdir: '/src/seed-ledger/.git',
      sort_order: 2,
      icon: PICTURE,
      github: null,
    }),
    makeProject({ id: 'p4', name: 'Potting Shed', host_gitdir: '/src/potting-shed/.git', sort_order: 3 }),
  ].map((p) => [p.id, p]),
);

const tasks: Task[] = [
  makeTask({
    id: 'b17c9e42',
    project_id: 'p1',
    title: 'set a project icon',
    lifecycle: 'WORKING',
    run_state: 'running',
    updated_at: now - 4 * 60_000,
  }),
  makeTask({
    id: 'e51d0a93',
    project_id: 'p1',
    title: 'name the exact model behind the header badge',
    lifecycle: 'AWAITING_REVIEW',
    head_commit: '8e635412a7b9c0d1e2f30415263748596a7b8c9d',
    mergeability: 'CLEAN',
    updated_at: now - 90 * 60_000,
  }),
  makeTask({
    id: '4d90c7a1',
    project_id: 'p1',
    title: 'compact the rail to a tinted icon strip',
    lifecycle: 'MERGED',
    head_commit: '5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7081',
    updated_at: now - 900 * 60_000,
  }),
];
const rows = new Map(tasks.map((t) => [t.id, t]));

type Listener = (evt: { name: string; data: unknown }) => void;
const listeners = new Set<Listener>();
const emit = (name: string, data: unknown) => {
  for (const l of listeners) l({ name, data });
};

installStubApi({
  listProjects: async () => [...projects.values()],
  getProject: async (id: string) => projects.get(id),
  listTasks: async () => [...rows.values()],
  getTask: async (id: string) => rows.get(id),
  getConfig: async () =>
    makeConfig({ settings: makeSettings({ mode: 'dark', theme: 'charcoal', lastProjectId: 'p1' }) }),
  getActivity: async () => ({ items: [], persisted: false }),
  tokenStatus: async () => ({ present: true, validPrefix: true, label: null, accounts: [] }),
  listCodebaseFiles: async () => [],
  updateProject: async (id: string, patch: { name?: string; icon?: string | null }) => {
    const next = {
      ...projects.get(id)!,
      ...(patch.name ? { name: patch.name } : {}),
      ...(patch.icon === undefined ? {} : { icon: patch.icon }),
    };
    projects.set(id, next);
    emit('project:updated', next);
    return next;
  },
  // The store, minus the store: the field hands over the bytes its own canvas
  // downscale produced, and gets back a URL that loads on this page.
  saveAttachment: async (name: string, bytes: Uint8Array) => {
    const mime = name.endsWith('.png') ? 'image/png' : 'image/jpeg';
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return `data:${mime};base64,${btoa(binary)}`;
  },
  deleteAttachment: async () => true,
  // The native file dialog, minus the OS. Main's pick-project-image opens a
  // dialog in the project's own repository directory and answers with the chosen
  // file's name, MIME type and bytes; the harness draws that file instead of
  // asking anyone, and everything the field does with it afterwards (the canvas
  // downscale, the store round trip, the <img> in the disc) is production code.
  pickProjectImage: async () => ({ name: 'logo.png', type: 'image/png', bytes: await drawLogo() }),
  onEvent: (cb) => {
    listeners.add(cb as Listener);
    return () => {
      listeners.delete(cb as Listener);
    };
  },
});

document.documentElement.dataset.theme = 'charcoal';
document.documentElement.dataset.mode = 'dark';

createRoot(document.getElementById('root')!).render(<App />);
