// The Codebase tab's bare-key bindings (j/k walking the tree, '/' focusing
// the search box) stand down while an overlay holds the keyboard
// (overlayHoldsKeyboard in overlay-escape.ts). This tab pushes its own sheet
// stack (peek a symbol, open a file), and a press aimed at a sheet must not
// also walk the tree or move the focus to the search box behind the scrim.
import React from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Backdrop from './backdrop';
import CodebaseSearch from './CodebaseSearch';
import CodebaseTree from './CodebaseTree';

function installApi(): void {
  const api: Record<string, any> = {
    listCodebaseFiles: vi.fn().mockResolvedValue(['src/a.ts', 'src/b.ts']),
    codebaseLoc: vi.fn().mockResolvedValue({ files: {} }),
    searchCodebase: vi.fn().mockResolvedValue({ results: [], fileMatches: [] }),
    listCodebaseRevisions: vi.fn().mockResolvedValue([]),
    liveRevisionAvailability: vi
      .fn()
      .mockResolvedValue({ key: 'codebase:p1', available: false, reason: 'pick a revision', phase: 'idle' }),
    onEvent: vi.fn(() => () => {}),
  };
  (window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (target, prop: string) => (target[prop] ??= vi.fn().mockResolvedValue(undefined)),
  });
  Element.prototype.scrollIntoView = vi.fn();
}

beforeEach(installApi);

const overlayUp = () =>
  render(
    <Backdrop className="modal-backdrop" onEscape={() => {}}>
      <div className="modal">a sheet over the tab</div>
    </Backdrop>,
  );

it('j walks the tree only once no overlay holds the keyboard', async () => {
  const onSelectFile = vi.fn();
  render(
    <CodebaseTree
      projectId="p1"
      revision={null}
      selectedFile="src/a.ts"
      onSelectFile={onSelectFile}
      expanded={new Set(['src'])}
      onToggle={() => {}}
      metric="code"
      shading={false}
    />,
  );
  await screen.findByText('a.ts');

  const overlay = overlayUp();
  await userEvent.keyboard('j');
  expect(onSelectFile).not.toHaveBeenCalled();

  overlay.unmount();
  await userEvent.keyboard('j');
  expect(onSelectFile).toHaveBeenCalledWith('src/b.ts');
});

it("'/' focuses the search box only once no overlay holds the keyboard", async () => {
  render(
    <CodebaseSearch
      projectId="p1"
      revision={null}
      onRevisionChange={vi.fn()}
      metric="code"
      onMetricChange={vi.fn()}
      shading
      onShadingChange={vi.fn()}
      onOpen={vi.fn()}
    >
      <div>tree</div>
    </CodebaseSearch>,
  );
  const box = screen.getByPlaceholderText(/Search/);

  const overlay = overlayUp();
  // Synchronous dispatch, asserted before any microtask: without the guard the
  // handler focuses the box at once, and the overlay's focusout handler only
  // moves it back a microtask later. The scrim should never lose the focus in
  // the first place.
  fireEvent.keyDown(document.activeElement ?? document.body, { key: '/' });
  expect(document.activeElement).not.toBe(box);

  overlay.unmount();
  await userEvent.keyboard('/');
  await waitFor(() => expect(document.activeElement).toBe(box));
});
