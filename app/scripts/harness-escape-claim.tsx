// React entry for the Escape-claim harness (harness-escape-claim.html /
// screenshot-escape-claim.sh): the reported bug, in the surface it was reported
// on — an enlarged image inside the new-request window, where one Escape used to
// close the lightbox AND trip the window's own Cancel behind it.
//
// Everything on screen is production code: the REAL RequestWindow
// (src/renderer/src/RequestWindow.tsx) on a draft, which is the window a new
// request is composed in, its REAL compose form (DraftDetail.tsx) with its REAL
// CommentBox + attachment strip, and the REAL ImageModal the strip's thumbnail
// opens. Only `window.api` is played by the shared stand-in (lib/stub-api.ts):
// the window asks it for the draft row, the project and the config, and the
// discard dialog's other button asks it to delete the draft, which is what would
// close the capture's own window (the task:deleted that follows).
//
// `seedAttachment` pastes a PNG into the composer the way a human does (a real
// paste event carrying a File), rather than reaching into the strip's state, so
// the thumbnail is the one the app makes.
import React from 'react';
import { createRoot } from 'react-dom/client';
import RequestWindow from '../src/renderer/src/RequestWindow';
import { installStubApi } from './lib/stub-api';
import { makeConfig, makeProject, makeTask } from '../src/renderer/src/test-fixtures';

// The draft, with the reported bug written into it.
const DRAFT = makeTask({
  id: 'draft1',
  project_id: 'p1',
  lifecycle: 'DRAFT',
  title: 'Pressing escape on enlarged image',
  request_text: 'Escape on an enlarged image also cancels the request behind it.',
  base_branch: 'origin/main',
  draft_saved: 0,
});

// The capture drives the real "Discard this request?" dialog, whose danger
// button really does delete the draft, which, in the app, closes the window
// being recorded. Counted rather than ignored, so the run can assert that
// dismissing the dialog with Escape doesn't take the whole request with it.
let closes = 0;
(window as unknown as { closeCount: () => number }).closeCount = () => closes;

installStubApi({
  getTask: async () => DRAFT,
  onEvent: () => () => {},
  deleteTask: async () => {
    closes += 1;
    return true;
  },
  getConfig: async () =>
    makeConfig({
      models: ['claude-opus', 'claude-sonnet'],
      efforts: ['low', 'medium', 'high'],
      settings: { model: 'claude-opus', effort: 'high' },
    }),
  getProject: async () => makeProject({ name: 'greenhouse', host_gitdir: '/home/you/greenhouse/.git' }),
  listBranches: async () => ['origin/main', 'origin/master'],
  listDirs: async () => [],
});

// A stand-in screenshot to attach: a data: PNG, drawn once on a canvas so the
// paste below carries real image bytes (the strip re-encodes what it's given).
async function screenshotFile(): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 540;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#2f5d8a';
  ctx.fillRect(0, 0, 960, 540);
  ctx.fillStyle = '#fff';
  ctx.font = '600 44px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('the screenshot I’m attaching', 480, 290);
  const blob: Blob = await new Promise((r) => canvas.toBlob((b) => r(b!), 'image/png'));
  return new File([blob], 'shot.png', { type: 'image/png' });
}

// Paste it into the composer exactly as a human would: a paste event whose
// clipboardData holds the file, dispatched at the textarea so React's own
// onPaste handler is what picks it up.
async function seedAttachment(): Promise<void> {
  const box = document.querySelector('.draft-detail .rich-input') as HTMLElement | null;
  if (!box) throw new Error('no compose box');
  const dt = new DataTransfer();
  dt.items.add(await screenshotFile());
  box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
}
(window as unknown as { seedAttachment: () => Promise<void> }).seedAttachment = seedAttachment;

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <React.StrictMode>
    <RequestWindow taskId={DRAFT.id} />
  </React.StrictMode>,
);
