import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TitleBar from './TitleBar';
import { useSetTitleBarAction } from './titlebar-action';
import { usePublishStatusControls } from './titlebar-status';

function installApi() {
  const api = {
    // What the Usage and Containers buttons ask for once App has published its
    // controls.
    usageStatus: vi.fn().mockResolvedValue([]),
    listContainers: vi.fn().mockResolvedValue([]),
    onEvent: vi.fn().mockReturnValue(() => {}),
    setTitleBarColors: vi.fn(),
    onFullScreen: vi.fn((cb: (on: boolean) => void) => {
      fullScreenListeners.push(cb);
      return () => {
        fullScreenListeners = fullScreenListeners.filter((l) => l !== cb);
      };
    }),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

let fullScreenListeners: ((on: boolean) => void)[] = [];

afterEach(() => {
  fullScreenListeners = [];
  document.documentElement.removeAttribute('data-fullscreen');
});

describe('TitleBar', () => {
  it('shows the window title, and follows it when the route changes it', async () => {
    installApi();
    document.title = 'Greenhouse';
    render(<TitleBar />);
    expect(screen.getByText('Greenhouse')).toBeTruthy();

    act(() => {
      document.title = 'Live Revision';
    });
    await waitFor(() => expect(screen.getByText('Live Revision')).toBeTruthy());
  });

  it('reports the theme colors so the window controls match the strip', () => {
    const api = installApi();
    render(<TitleBar />);
    expect(api.setTitleBarColors).toHaveBeenCalled();
    const reported = api.setTitleBarColors.mock.calls[0][0] as { color: string; symbolColor: string };
    expect(reported).toHaveProperty('color');
    expect(reported).toHaveProperty('symbolColor');
  });

  // jsdom resolves no custom properties, so the colour the strip reads is
  // given here: what a change of palette or mode does to --nav-rail.
  const stubRailColour = (initial: string) => {
    let colour = initial;
    const real = window.getComputedStyle;
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (el: Element) => ({ ...real(el), backgroundColor: colour }) as CSSStyleDeclaration,
    );
    return { set: (next: string) => (colour = next), restore: () => spy.mockRestore() };
  };

  it('reports again when the palette or the light/dark mode changes the colours', async () => {
    const api = installApi();
    const rail = stubRailColour('rgb(1, 2, 3)');
    render(<TitleBar />);
    const before = api.setTitleBarColors.mock.calls.length;
    act(() => {
      rail.set('rgb(4, 5, 6)');
      document.documentElement.style.setProperty('--nav-rail', '#040506');
    });
    await waitFor(() => expect(api.setTitleBarColors.mock.calls.length).toBeGreaterThan(before));
    rail.restore();
    document.documentElement.style.removeProperty('--nav-rail');
  });

  // A colour drag rewrites <html>'s style every frame, and each report has the
  // main process redraw the window controls.
  it('does not report colours it has already sent', async () => {
    const api = installApi();
    const rail = stubRailColour('rgb(1, 2, 3)');
    render(<TitleBar />);
    const before = api.setTitleBarColors.mock.calls.length;
    act(() => {
      document.documentElement.style.setProperty('--font-sans', 'serif');
    });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(api.setTitleBarColors.mock.calls.length).toBe(before);
    rail.restore();
    document.documentElement.style.removeProperty('--font-sans');
  });

  // Fullscreen draws no window controls, so the strip reserves no room for them.
  // The attribute is what styles.css keys --titlebar-h off.
  it('marks the document fullscreen while the window is', () => {
    installApi();
    render(<TitleBar />);
    expect(document.documentElement.hasAttribute('data-fullscreen')).toBe(false);

    act(() => fullScreenListeners.forEach((l) => l(true)));
    expect(document.documentElement.hasAttribute('data-fullscreen')).toBe(true);

    act(() => fullScreenListeners.forEach((l) => l(false)));
    expect(document.documentElement.hasAttribute('data-fullscreen')).toBe(false);
  });

  // A route can ask the strip for one button of its own (titlebar-action.ts):
  // the Live Revision window's "Open in browser", which has no header bar left
  // to sit in. The strip is a sibling of the route rather than its parent, so
  // this goes through a module-level store and has to be given up again when the
  // route offering it goes.
  it('draws the button the route offers, and gives it up with the route', async () => {
    installApi();
    const onClick = vi.fn();
    function Route({ offer }: { offer: boolean }): null {
      useSetTitleBarAction(
        React.useMemo(
          () =>
            offer
              ? { label: 'Open in browser', tip: 'Open it', icon: <svg />, onClick }
              : null,
          [offer],
        ),
      );
      return null;
    }
    const { rerender } = render(
      <>
        <TitleBar />
        <Route offer />
      </>,
    );

    const button = await screen.findByRole('button', { name: 'Open in browser' });
    // The title reserves room for the band, so the strip has to say it is there.
    expect(document.querySelector('.titlebar.has-action')).toBeTruthy();
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalled();

    rerender(
      <>
        <TitleBar />
        <Route offer={false} />
      </>,
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open in browser' })).toBeNull());
    expect(document.querySelector('.titlebar.has-action')).toBeNull();
  });

  // Usage and Containers are App's, drawn in the strip's right-hand corner from
  // what App publishes (titlebar-status.ts), and only for as long as App is
  // there to answer them.
  it('draws Usage and Containers from what App publishes', async () => {
    installApi();
    const openConfig = vi.fn();
    function App(): null {
      usePublishStatusControls(React.useMemo(() => ({ projects: {}, openConfig, tokenOk: true }), []));
      return null;
    }
    const { rerender } = render(
      <>
        <TitleBar nav />
        <App />
      </>,
    );

    const usage = await screen.findByLabelText('Usage limits');
    expect(usage.closest('.titlebar-tools')).toBeTruthy();
    expect(screen.getByLabelText('Containers').closest('.titlebar-tools')).toBeTruthy();

    rerender(<TitleBar nav />);
    await waitFor(() => expect(screen.queryByLabelText('Usage limits')).toBeNull());
  });
});
