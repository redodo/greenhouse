import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import TitleBar from './TitleBar';

function installApi() {
  const api = {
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

  it('reports again when the theme or the light/dark mode changes', async () => {
    const api = installApi();
    render(<TitleBar />);
    const before = api.setTitleBarColors.mock.calls.length;
    act(() => {
      document.documentElement.dataset.theme = 'green';
    });
    await waitFor(() => expect(api.setTitleBarColors.mock.calls.length).toBeGreaterThan(before));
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
});
