// A project's icon: the emoji or the picture the human puts in place of the disc
// of initials the nav rail draws by default (project-icon.tsx, and the field for
// it in Project settings).
//
// Two things hold most of the weight here. The rail and the picker draw the
// same glyph, so a project looks in settings exactly as it will look in the
// rail. And a picked picture is written into the attachments store the moment it
// is picked, well before Save, so the modal hands back the ones it does not
// keep: closing on Cancel, and picking twice in a row.
//
// The emoji half goes through emoji-picker-react, and its grid renders only what
// it measures as on screen, so an engine with no layout renders none of it. What
// is ours to pin is therefore the wiring around it, against a stand-in for that
// lazy module: the dropdown's two ways out (pick one, or press anywhere else),
// and a pick reaching the preview and then the row. The real picker is driven in
// a real Chromium instead, by scripts/screenshot-project-icon.sh, which searches
// for an emoji and clicks the result.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ProjectSettingsModal from './ProjectSettingsModal';
import type { PickedImage } from './env';
import { ProjectGlyph, initials } from './project-icon';
import { makeProject } from './test-fixtures';

// The picker module (project-icon.tsx imports it through React.lazy), standing
// in for emoji-picker-react's own search-and-grid: one button, handing back the
// glyph the real one hands back when a human clicks an emoji.
vi.mock('./emoji-picker', () => ({
  default: ({ onPick }: { onPick: (emoji: string) => void }) =>
    React.createElement('button', { onClick: () => onPick('🌱') }, 'pick the seedling'),
}));

afterEach(cleanup);

const STORED = 'attachment://img/aaaaaaaa-1111.png';

function installApi(over: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    updateProject: vi.fn().mockResolvedValue(undefined),
    saveAttachment: vi.fn().mockResolvedValue(STORED),
    deleteAttachment: vi.fn().mockResolvedValue(true),
    pickProjectImage: vi.fn().mockResolvedValue(picked()),
    listPaths: vi.fn().mockResolvedValue([]),
    ...over,
  } as Record<string, ReturnType<typeof vi.fn>>;
  (window as unknown as { api: unknown }).api = api;
  return api;
}

// What the native dialog answers with (main's pick-project-image): the file's
// name, the MIME its extension names, and its bytes. Null is the human
// dismissing it.
function picked(name = 'logo.png', byte = 1): PickedImage {
  return { name, type: 'image/png', bytes: new Uint8Array([byte]) };
}

// Press "Choose image…", which is the only way into the file dialog.
async function chooseImage(): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: 'Choose image…' }));
}

// jsdom implements neither createImageBitmap nor canvas, and the picked image's
// downscale (attachments.tsx's encodeImage) needs both, so stub them the way
// attachments.test.tsx does. A 512px source, so the 256px cap has something to do.
function stubBrowserApis(): void {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 512, height: 512, close: (): void => {} })),
  );
  HTMLCanvasElement.prototype.getContext = (() => ({ drawImage: vi.fn() })) as never;
  HTMLCanvasElement.prototype.toBlob = function toBlob(cb, type): void {
    const bytes = new TextEncoder().encode(`encoded ${this.width}x${this.height}`);
    cb({ type, arrayBuffer: async () => bytes.buffer } as unknown as Blob);
  };
}

describe('the glyph a project wears', () => {
  it('falls back to two initials, which is every project until it is given an icon', () => {
    const { container } = render(<ProjectGlyph name="Payments API" icon={null} />);
    expect(container.textContent).toBe('PA');
    // A single-word name has no second word to take a letter from.
    expect(initials('greenhouse')).toBe('GR');
    expect(initials('  ')).toBe('?');
  });

  it('draws an emoji as text and a stored picture as an image', () => {
    const emoji = render(<ProjectGlyph name="Greenhouse" icon="🌱" />);
    expect(emoji.container.querySelector('.project-glyph-emoji')?.textContent).toBe('🌱');
    expect(emoji.container.querySelector('img')).toBeNull();
    cleanup();

    const picture = render(<ProjectGlyph name="Greenhouse" icon={STORED} />);
    const img = picture.container.querySelector('img');
    expect(img).toHaveAttribute('src', STORED);
    // The name is not repeated in alt text: the rail item's aria-label already
    // states it, and a decorative duplicate would have a reader say it twice.
    expect(img).toHaveAttribute('alt', '');
    // Not draggable: the browser's own image drag would otherwise take over a
    // press on the rail disc and stall the reorder gesture (project-drag.ts).
    expect(img).toHaveAttribute('draggable', 'false');
    expect(picture.container.querySelector('.project-glyph-emoji')).toBeNull();
  });
});

describe('Project settings → Icon', () => {
  beforeEach(() => {
    installApi();
    stubBrowserApis();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('saves the emoji the human picked, previewing it before they do', async () => {
    const api = installApi();
    render(<ProjectSettingsModal project={makeProject()} requestCount={0} onClose={() => {}} />);

    await userEvent.click(screen.getByRole('button', { name: 'Choose emoji' }));
    // The picker is a lazy chunk (emoji-picker.tsx), so it arrives a tick later.
    await userEvent.click(await screen.findByRole('button', { name: 'pick the seedling' }));

    // The dropdown closes on the pick and the preview disc wears it right away,
    // so the human sees the rail's own rendering before committing to it.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.rail-avatar')?.textContent).toBe('🌱');

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateProject).toHaveBeenCalled());
    expect(api.updateProject.mock.calls[0][1]).toMatchObject({ icon: '🌱' });
  });

  it('stores a picked image and saves the URL it was stored under', async () => {
    const api = installApi();
    render(<ProjectSettingsModal project={makeProject()} requestCount={0} onClose={() => {}} />);

    await chooseImage();
    await waitFor(() => expect(api.saveAttachment).toHaveBeenCalled());
    // The dialog opens in the project's own repository directory, which is the
    // whole reason it is a native one: it is asked for by project, not by path.
    expect(api.pickProjectImage).toHaveBeenCalledWith(makeProject().id);
    // Downscaled and re-encoded on the way in, like a pasted screenshot: what
    // reaches the store is the field's own bytes, not the file it was handed.
    const [name, bytes] = api.saveAttachment.mock.calls[0];
    expect(name).toBe('project-icon.png');
    expect(new TextDecoder().decode(bytes)).toBe('encoded 256x256'); // capped, not the 512px source
    await waitFor(() => expect(document.querySelector('.project-glyph-img')).toBeTruthy());

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateProject).toHaveBeenCalled());
    expect(api.updateProject.mock.calls[0][1]).toMatchObject({ icon: STORED });
  });

  it('stores nothing when the human dismisses the file dialog', async () => {
    const api = installApi({ pickProjectImage: vi.fn().mockResolvedValue(null) });
    render(<ProjectSettingsModal project={makeProject()} requestCount={0} onClose={() => {}} />);

    await chooseImage();
    expect(api.saveAttachment).not.toHaveBeenCalled();
    expect(document.querySelector('.project-glyph-img')).toBeNull();
  });

  it('is a dropdown: a press anywhere else closes it, picking nothing', async () => {
    const api = installApi();
    render(<ProjectSettingsModal project={makeProject({ icon: '🌿' })} requestCount={0} onClose={() => {}} />);

    const trigger = screen.getByRole('button', { name: 'Choose emoji' });
    await userEvent.click(trigger);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    // The scrim behind the panel, which is what a press outside the dropdown
    // lands on.
    await userEvent.click(document.querySelector('.emoji-backdrop') as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.rail-avatar')?.textContent).toBe('🌿'); // still the icon it had

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateProject).toHaveBeenCalled());
    expect(api.updateProject.mock.calls[0][1]).toMatchObject({ icon: '🌿' });
  });

  it('clears an icon back to the initials', async () => {
    const api = installApi();
    render(
      <ProjectSettingsModal project={makeProject({ icon: '🌱' })} requestCount={0} onClose={() => {}} />,
    );
    expect(document.querySelector('.rail-avatar')?.textContent).toBe('🌱');

    await userEvent.click(screen.getByRole('button', { name: 'Back to initials' }));
    expect(document.querySelector('.rail-avatar')?.textContent).toBe('GR'); // "greenhouse"
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateProject).toHaveBeenCalled());
    expect(api.updateProject.mock.calls[0][1]).toMatchObject({ icon: null });
  });

  it('gives back a picture it stored when the human cancels instead of saving', async () => {
    const api = installApi();
    render(<ProjectSettingsModal project={makeProject()} requestCount={0} onClose={() => {}} />);

    await chooseImage();
    await waitFor(() => expect(api.saveAttachment).toHaveBeenCalled());
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(api.deleteAttachment).toHaveBeenCalledWith(STORED);
    expect(api.updateProject).not.toHaveBeenCalled();
  });

  it('gives back the picture a second pick replaced, and keeps the saved one', async () => {
    const second = 'attachment://img/bbbbbbbb-2222.png';
    const api = installApi({
      saveAttachment: vi.fn().mockResolvedValueOnce(STORED).mockResolvedValueOnce(second),
      pickProjectImage: vi
        .fn()
        .mockResolvedValueOnce(picked('one.png', 1))
        .mockResolvedValueOnce(picked('two.png', 2)),
    });
    // This project already wears a picture, which the modal must not reclaim:
    // switching to an emoji leaves that to the orchestrator's own reclaim, which
    // runs after the row stops naming it.
    const project = makeProject({ icon: 'attachment://img/cccccccc-3333.png' });
    render(<ProjectSettingsModal project={project} requestCount={0} onClose={() => {}} />);

    await chooseImage();
    await waitFor(() => expect(document.querySelector('.project-glyph-img')).toHaveAttribute('src', STORED));
    await chooseImage();
    await waitFor(() => expect(document.querySelector('.project-glyph-img')).toHaveAttribute('src', second));

    expect(api.deleteAttachment.mock.calls.map((c) => c[0])).toEqual([STORED]);
  });
});
