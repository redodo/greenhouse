import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Shortkeys from './Shortkeys';
import { SHORTKEY_SECTIONS } from './shortkey-list';

function railItem(): HTMLElement {
  return screen.getByRole('button', { name: 'Shortkeys' });
}

function modal(): HTMLElement | null {
  return document.querySelector('.shortkeys-modal');
}

// Ctrl+/ down/up, at the window level like the real handler listens.
function chord(type: 'keydown' | 'keyup', init: KeyboardEventInit = {}) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent(type, { key: '/', code: 'Slash', ctrlKey: true, ...init }));
  });
}

describe('Shortkeys rail item', () => {
  it('opens the modal on click and closes it again on Escape', async () => {
    render(<Shortkeys />);
    expect(modal()).toBeNull();

    await userEvent.click(railItem());
    expect(modal()).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'Shortkeys', level: 2 })).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    // useClosing keeps it mounted for the exit animation, so assert the class
    // that plays it rather than an immediate unmount.
    expect(modal()?.classList.contains('closing')).toBe(true);
  });

  it('lists every section with its bindings', async () => {
    render(<Shortkeys />);
    await userEvent.click(railItem());

    for (const s of SHORTKEY_SECTIONS) {
      expect(screen.getByRole('heading', { name: new RegExp(`^${s.title}`), level: 3 })).toBeInTheDocument();
    }
    // Spot-check one binding per surface, keys and description together. Each
    // chord is one keycap, `+` and all — not a run of them.
    expect(screen.getByText('New request').parentElement).toHaveTextContent('R');
    expect(screen.getByText('Toggle unified / split diff').parentElement).toHaveTextContent('D');
    const alternatives = screen.getByText('Next project').parentElement!.querySelectorAll('kbd');
    expect([...alternatives].map((k) => k.textContent)).toEqual(['Ctrl+J', 'Ctrl+Shift+↓']);
  });

  it('spells the either-modifier chords with this platform\'s own key', async () => {
    render(<Shortkeys />);
    await userEvent.click(railItem());

    // jsdom is not a Mac, so `Mod` resolves to Ctrl — and the bindings whose
    // handlers reject ⌘ outright say Ctrl on every platform.
    expect(screen.getByText('Send').parentElement).toHaveTextContent('Ctrl+Enter');
    expect(screen.queryByText(/Mod/)).toBeNull();
    expect(screen.queryByText(/⌘/)).toBeNull();
  });

  it('spells every modified chord with ⌘ on a Mac', async () => {
    // The module reads the platform once at import time, so re-import it with
    // navigator.platform faked to a Mac's.
    vi.resetModules();
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    try {
      const { SHORTKEY_SECTIONS: mac, chordLabel } = await import('./shortkey-list');
      expect(chordLabel('Mod+Shift+↓')).toBe('⌘+Shift+↓');

      const labelled = mac.flatMap((s) => s.keys.flatMap((k) => k.chords.map(chordLabel)));
      // One binding reads Ctrl on a Mac, and it is the one whose handler rejects
      // ⌘ because macOS takes ⌘+Space for Spotlight (TitleBarSearch.tsx). Every
      // other modified chord's handler takes either modifier, so a second `Ctrl`
      // showing up here is either a handler that still rejects ⌘ (fix the
      // handler) or a chord that wasn't switched to `Mod` along with its handler.
      expect(labelled.filter((c) => c.includes('Ctrl'))).toEqual(['Ctrl+Space']);
    } finally {
      vi.restoreAllMocks();
      vi.resetModules();
    }
  });

  it('shows the list while Ctrl+/ is held and hides it on release', () => {
    render(<Shortkeys />);

    chord('keydown');
    expect(modal()).not.toBeNull();
    // A held peek can't be clicked through or dismissed — no ✕ to aim at.
    expect(screen.queryByRole('button', { name: '✕' })).toBeNull();

    chord('keyup');
    expect(modal()).toBeNull();
  });

  it('skips the scale-in for a peek but keeps it for the clicked-open modal', async () => {
    render(<Shortkeys />);

    chord('keydown');
    expect(modal()?.classList.contains('instant')).toBe(true);
    expect(document.querySelector('.modal-backdrop')?.classList.contains('instant')).toBe(true);
    chord('keyup');

    await userEvent.click(railItem());
    expect(modal()?.classList.contains('instant')).toBe(false);
  });

  it('treats letting go of Ctrl first as a release too', () => {
    render(<Shortkeys />);

    chord('keydown');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', code: 'ControlLeft' }));
    });
    expect(modal()).toBeNull();
  });

  it('ignores a bare / so it cannot steal the codebase search shortcut', () => {
    render(<Shortkeys />);

    chord('keydown', { ctrlKey: false });
    expect(modal()).toBeNull();
  });

  it('keeps a clicked-open modal open when a peek ends', async () => {
    render(<Shortkeys />);
    await userEvent.click(railItem());

    chord('keydown');
    chord('keyup');

    expect(modal()).not.toBeNull();
    expect(modal()?.classList.contains('closing')).toBe(false);
    expect(screen.getByRole('button', { name: '✕' })).toBeInTheDocument();
  });
});
