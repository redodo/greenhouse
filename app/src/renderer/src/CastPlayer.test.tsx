// Terminal recordings (design/mcp-contract.md §7 "Terminal recordings"): the
// player a message mounts, and the part only the pair can get wrong, which is
// that a `.cast` reference renders as a player rather than as an image or an
// inert file chip.
//
// Reading the file is asciinema-player's job (both asciicast versions, the
// per-event timings, the idle limit), so what is asserted here is the wiring
// around it: the bytes are read from the attachment store and handed over, a
// file it refuses says so, and a message's `.cast` reference becomes a player.
// What the recording *looks like* replayed is asserted against a real browser
// instead, by scripts/screenshot-cast.sh, which reads the drawn screen back,
// selects text out of it and drives the transport.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { beforeAll } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import * as AsciinemaPlayer from 'asciinema-player';
import CastPlayer from './CastPlayer';
import { Markdown, mdToHtml } from './markdown';

// The player itself is stood in for: it is a real terminal emulator compiled to
// WebAssembly, and what these cases are about is what it gets handed. It really
// runs in scripts/screenshot-cast.sh, against a real browser.
vi.mock('asciinema-player', () => ({
  create: vi.fn(() => ({ dispose: vi.fn() })),
}));
const created = vi.mocked(AsciinemaPlayer.create);

// What `asciinema rec` writes: a header line, then one array per event.
const CAST = [
  JSON.stringify({ version: 3, term: { cols: 20, rows: 4 }, idle_time_limit: 2 }),
  JSON.stringify([0.1, 'o', 'hello']),
  JSON.stringify([0.4, 'o', ' world\r\n']),
].join('\n');

// The rule styles.css puts on the player's host element, which is where the
// font stack handed to the player comes from (jsdom loads no stylesheet of its
// own).
beforeAll(() => {
  const style = document.createElement('style');
  style.textContent = '.md-cast-screen { font-family: ui-monospace, monospace; }';
  document.head.appendChild(style);
});

// The player reads the store over `window.api`; the one test below that goes
// through a whole message installs its own, so put the global back afterwards.
afterEach(() => {
  delete (window as unknown as { api?: unknown }).api;
  created.mockClear();
});

describe('the player', () => {
  it('hands the recording it read to asciinema-player, with the app\'s look', async () => {
    const readText = vi.fn().mockResolvedValue(CAST);
    render(<CastPlayer url="attachment://cast/x.cast" label="the run" readText={readText} />);

    await waitFor(() => expect(created).toHaveBeenCalled());
    expect(readText).toHaveBeenCalledWith('attachment://cast/x.cast');
    const [src, , opts] = created.mock.calls[0];
    // The file's own bytes, rather than a URL the player would fetch itself.
    expect(src).toEqual({ data: CAST });
    expect(opts).toMatchObject({ fit: 'width', preload: true, controls: true, theme: 'greenhouse' });
    // The idle frame is the END of the recording, so the message shows the
    // result before anyone presses play.
    expect(String(opts?.poster)).toMatch(/^npt:/);
    // The app's mono, read off the element it is created into (styles.css).
    expect(String(opts?.terminalFontFamily)).toContain('monospace');
    // jsdom lays nothing out, so the font's line height cannot be measured here
    // and the player is left to its own default rather than handed a zero.
    expect(opts?.terminalLineHeight).toBeUndefined();
    expect(screen.getByText('the run')).toBeInTheDocument();
  });

  it('sizes the rows to the mono font\'s own line height', async () => {
    // What `line-height: normal` measures for the font: 132px at 100px, the
    // ascent plus descent of a typical monospace face. A row exactly that tall
    // neither clips a descender nor opens a gap between two rows of block
    // characters, which is the cell height a terminal gives the same font.
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ height: 132 } as DOMRect);
    try {
      render(<CastPlayer url="attachment://cast/x.cast" readText={vi.fn().mockResolvedValue(CAST)} />);
      await waitFor(() => expect(created).toHaveBeenCalled());
      const [, , opts] = created.mock.calls[0];
      expect(opts?.terminalLineHeight).toBeCloseTo(1.32, 5);
    } finally {
      rect.mockRestore();
    }
  });

  it('says why a file it cannot read is not playing', async () => {
    const readText = vi.fn().mockRejectedValue(new Error('no such attachment'));
    render(<CastPlayer url="attachment://cast/x.cast" readText={readText} />);
    await waitFor(() => expect(screen.getByText(/no such attachment/)).toBeInTheDocument());
  });

  it('says so for an empty recording rather than mounting a player', async () => {
    render(
      <CastPlayer url="attachment://cast/x.cast" readText={vi.fn().mockResolvedValue('   ')} />,
    );
    await waitFor(() => expect(screen.getByText(/empty/)).toBeInTheDocument());
    expect(created).not.toHaveBeenCalled();
  });
});

describe('a recording in a message', () => {
  it('is a player placeholder in both reference forms, and nothing else is', () => {
    const html = mdToHtml(
      '![the run](attachment://cast/a.cast)\n\n[demo.cast](attachment://cast/b.cast)\n\n' +
        '[notes.json](attachment://file/c.json)',
    );
    expect(html).toContain('data-cast="attachment://cast/a.cast"');
    expect(html).toContain('data-cast-label="the run"');
    expect(html).toContain('data-cast-label="demo.cast"');
    expect(html).not.toContain('<img src="attachment://cast/a.cast"');
    expect(html).toContain('md-file-chip'); // the .json is still an inert chip
  });

  it('mounts a real player into each placeholder', async () => {
    const readAttachmentText = vi.fn().mockResolvedValue(CAST);
    (window as unknown as { api: unknown }).api = {
      readAttachmentText,
      resolveRequestRefs: vi.fn().mockResolvedValue({}),
    };
    render(<Markdown source="Here it is: ![the run](attachment://cast/a.cast)" />);
    await waitFor(() => expect(created).toHaveBeenCalled());
    expect(readAttachmentText).toHaveBeenCalledWith('attachment://cast/a.cast');
    expect(screen.getByText('the run')).toBeInTheDocument();
  });
});
