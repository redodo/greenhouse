// A drawing attached to a DRAFT request, edited again from its compose box.
// Copying such an edit back replaces the strip entry *in place* (same id, new
// attachment url — drawing.tsx's `replaceId`), so the set of attachments never
// changes; the draft's autosave used to watch exactly that set, wrote nothing,
// and the edit was gone the next time the draft was opened.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DraftDetail from './DraftDetail';
import { makeTask } from './test-fixtures';

// The 2 MB editor bundle stays out of jsdom, exactly as in drawing.test.tsx —
// what's under test is the save, not the canvas.
vi.mock('./DrawingCanvas', () => ({
  default: ({ onApi }: { onApi: (a: unknown) => void }) => {
    React.useEffect(() => onApi({ sceneVersion: () => 0 }), [onApi]);
    return <div className="excalidraw" data-testid="canvas" tabIndex={0} />;
  },
  sceneToFile: () => '{"elements":[{"type":"rectangle"}]}',
}));
vi.mock('@excalidraw/excalidraw', () => ({
  exportToSvg: async () => document.createElementNS('http://www.w3.org/2000/svg', 'svg'),
}));

const OLD = 'attachment://file/aaa.excalidraw';
const NEW = 'attachment://file/bbb.excalidraw';

const draft = () =>
  makeTask({
    id: 'd1',
    title: 'draw it',
    request_text: `Have a look.\n\n[drawing.excalidraw](${OLD})\n`,
    project_id: 'proj1',
    lifecycle: 'DRAFT',
    draft_saved: 1,
  });

function installApi(): Record<string, ReturnType<typeof vi.fn>> {
  const api: Record<string, ReturnType<typeof vi.fn>> = {
    getConfig: vi.fn().mockResolvedValue({ settings: {}, models: [], efforts: [], accounts: [] }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    getProject: vi.fn().mockResolvedValue({ id: 'proj1', name: 'p', host_gitdir: '/tmp/x.git' }),
    listBranches: vi.fn().mockResolvedValue([]),
    updateDraft: vi.fn().mockResolvedValue(undefined),
    saveAttachment: vi.fn().mockResolvedValue(NEW),
    readAttachmentText: vi.fn().mockResolvedValue('{"elements":[]}'),
  };
  (window as unknown as { api: typeof api }).api = new Proxy(api, {
    get: (t, p: string) => t[p] ?? vi.fn().mockResolvedValue(undefined),
  });
  return api;
}

afterEach(cleanup);

describe('a drawing edited from a draft request', () => {
  it('autosaves the edited drawing over the one it replaced', async () => {
    const api = installApi();
    render(<DraftDetail task={draft()} />);

    // The stored drawing comes back as a chip, not as raw Markdown in the box.
    const chip = await screen.findByTitle('drawing.excalidraw — click to keep editing');
    await userEvent.click(chip);

    const save = await screen.findByRole('button', { name: 'Save' });
    await userEvent.click(save);

    await waitFor(() =>
      expect(api.updateDraft).toHaveBeenCalledWith('d1', {
        requestText: `Have a look.\n\n[drawing.excalidraw](${NEW})\n`,
      }),
    );
  });
});
