import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import FontField from './FontField';

// jsdom ships no canvas text metrics, so fonts.ts's fixed-pitch measurement has
// nothing to measure with. Stub one in whose glyph widths depend on the family
// currently assigned to `ctx.font`: these fixture faces measure fixed-pitch,
// every other name proportional. Installed at module load, before any render,
// because fonts.ts keeps the context it first obtains.
const FIXED_PITCH = ['Iosevka', 'JetBrains Mono', 'Fira Code', 'Fira Mono', 'Courier New'];
const stubCanvas = (() => {
  const ctx = {
    font: '',
    measureText(text: string) {
      const fixed = FIXED_PITCH.some((f) => ctx.font.includes(f));
      return { width: text.length * (fixed ? 8 : /W/.test(text) ? 12 : 5) };
    },
  };
  return () => ctx;
})();
HTMLCanvasElement.prototype.getContext =
  stubCanvas as unknown as typeof HTMLCanvasElement.prototype.getContext;

// One FontData per (family, style), the shape queryLocalFonts() really answers
// with. The picker is expected to collapse those to families.
const face = (family: string, style = 'Regular') => ({
  family,
  fullName: `${family} ${style}`,
  postscriptName: `${family.replace(/\s/g, '')}-${style}`,
  style,
});

function installFonts(families: string[]) {
  const fonts = families.flatMap((f) => [face(f), face(f, 'Bold')]);
  const query = vi.fn().mockResolvedValue(fonts);
  (window as unknown as { queryLocalFonts: unknown }).queryLocalFonts = query;
  return query;
}

beforeEach(() => {
  // jsdom leaves layout (and so scrolling) out; the list keeps itself in view.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { queryLocalFonts?: unknown }).queryLocalFonts;
});

async function openPicker(label: string) {
  fireEvent.mouseDown(screen.getByLabelText(`Choose ${label.toLowerCase()} from installed fonts`));
  await act(async () => {});
}

describe('FontField', () => {
  it('stores whatever font-family list is typed, on Enter', () => {
    const onChange = vi.fn();
    render(<FontField value="" onChange={onChange} mono label="Monospace font" />);

    const input = screen.getByLabelText('Monospace font');
    fireEvent.change(input, { target: { value: "'Berkeley Mono', 'Symbols Nerd Font', monospace" } });
    // Nothing is saved mid-word: the whole interface would flicker through every
    // half-typed name.
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith("'Berkeley Mono', 'Symbols Nerd Font', monospace");
  });

  it('saves an edit on blur too', () => {
    const onChange = vi.fn();
    render(<FontField value="" onChange={onChange} mono={false} label="Main font" />);

    const input = screen.getByLabelText('Main font');
    fireEvent.change(input, { target: { value: '  Inter  ' } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith('Inter');
  });

  it('lists the families installed on the machine, once each', async () => {
    installFonts(['Iosevka', 'Helvetica Neue', 'JetBrains Mono']);
    render(<FontField value="" onChange={vi.fn()} mono={false} label="Main font" />);

    await openPicker('Main font');

    expect(screen.getByText('Helvetica Neue')).toBeInTheDocument();
    expect(screen.getAllByText('Iosevka')).toHaveLength(1);
    // The one font that isn't the machine's: what the app itself ships.
    expect(screen.getByText('IBM Plex Sans')).toBeInTheDocument();
  });

  it('picking a family stores it quoted, with a generic fallback behind it', async () => {
    installFonts(['JetBrains Mono']);
    const onChange = vi.fn();
    render(<FontField value="" onChange={onChange} mono label="Monospace font" />);

    await openPicker('Monospace font');
    fireEvent.mouseDown(screen.getByText('JetBrains Mono'));

    expect(onChange).toHaveBeenCalledWith("'JetBrains Mono', monospace");
  });

  it('picking the bundled default clears the setting', async () => {
    installFonts(['Iosevka']);
    const onChange = vi.fn();
    render(<FontField value="Iosevka, monospace" onChange={onChange} mono label="Monospace font" />);

    await openPicker('Monospace font');
    fireEvent.mouseDown(screen.getByText('IBM Plex Mono'));

    expect(onChange).toHaveBeenCalledWith('');
  });

  it('offers only fixed-pitch families to the monospace setting, until asked for the rest', async () => {
    installFonts(['Helvetica Neue', 'Iosevka Term Mono', 'Georgia', 'Courier New']);
    render(<FontField value="" onChange={vi.fn()} mono label="Monospace font" />);

    await openPicker('Monospace font');
    expect(screen.getByText('Iosevka Term Mono')).toBeInTheDocument();
    expect(screen.getByText('Courier New')).toBeInTheDocument();
    expect(screen.queryByText('Helvetica Neue')).not.toBeInTheDocument();

    fireEvent.mouseDown(screen.getByText('Show every font (2 more)'));
    expect(screen.getByText('Helvetica Neue')).toBeInTheDocument();
    expect(screen.getByText('Georgia')).toBeInTheDocument();
  });

  it('narrows the list to what has been typed', async () => {
    installFonts(['Fira Code', 'Fira Mono', 'Iosevka']);
    render(<FontField value="" onChange={vi.fn()} mono label="Monospace font" />);

    await openPicker('Monospace font');
    expect(screen.getByText('Iosevka')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Monospace font'), { target: { value: 'fira' } });
    expect(screen.getByText('Fira Code')).toBeInTheDocument();
    expect(screen.getByText('Fira Mono')).toBeInTheDocument();
    expect(screen.queryByText('Iosevka')).not.toBeInTheDocument();
  });

  it('walks the list with the arrow keys and takes the highlighted row on Enter', async () => {
    installFonts(['Fira Code', 'Iosevka']);
    const onChange = vi.fn();
    render(<FontField value="" onChange={onChange} mono label="Monospace font" />);

    await openPicker('Monospace font');
    const input = screen.getByLabelText('Monospace font');
    // Down three: the bundled default, then Fira Code, then Iosevka.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith("'Fira Code', monospace");
  });

  it('takes the typed text on Enter while no row is highlighted', async () => {
    installFonts(['Fira Code']);
    const onChange = vi.fn();
    render(<FontField value="" onChange={onChange} mono label="Monospace font" />);

    await openPicker('Monospace font');
    const input = screen.getByLabelText('Monospace font');
    fireEvent.change(input, { target: { value: 'Berkeley Mono, monospace' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith('Berkeley Mono, monospace');
  });

  it('says so when nothing installed matches, rather than looking broken', async () => {
    installFonts(['Iosevka']);
    render(<FontField value="" onChange={vi.fn()} mono label="Monospace font" />);

    await openPicker('Monospace font');
    fireEvent.change(screen.getByLabelText('Monospace font'), { target: { value: 'Berkeley' } });

    expect(screen.getByText(/No installed font matches/)).toBeInTheDocument();
  });

  it('opens the list on a font already set without filtering down to it', async () => {
    installFonts(['Fira Code', 'Iosevka']);
    render(
      <FontField value="'Fira Code', monospace" onChange={vi.fn()} mono label="Monospace font" />,
    );

    await openPicker('Monospace font');
    expect(screen.getByText('Iosevka')).toBeInTheDocument();
  });

  it('stays a plain text field where installed fonts cannot be enumerated', () => {
    const onChange = vi.fn();
    render(<FontField value="" onChange={onChange} mono label="Monospace font" />);

    expect(
      screen.queryByLabelText('Choose monospace font from installed fonts'),
    ).not.toBeInTheDocument();

    const input = screen.getByLabelText('Monospace font');
    fireEvent.change(input, { target: { value: 'Iosevka, monospace' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('Iosevka, monospace');
  });
});
