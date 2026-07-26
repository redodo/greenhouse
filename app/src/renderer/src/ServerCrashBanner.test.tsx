import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ServerCrashBanner from './ServerCrashBanner';
import type { ServerExit } from './env';

// The point of the banner is that a server death stops being invisible, so what's
// worth pinning is that each thing a bug report needs survives to the screen: how
// it died, the snapshot's path, and the stderr tail — including the case where the
// snapshot is missing because the setting was off.
function installApi(known: ServerExit | null = null) {
  let handler: ((evt: { name: string; data: unknown }) => void) | null = null;
  const api = {
    onEvent: vi.fn((cb: (evt: { name: string; data: unknown }) => void) => {
      handler = cb;
      return () => {
        handler = null;
      };
    }),
    // What main already knows about a crash, for a window that opened after it.
    serverExitInfo: vi.fn().mockResolvedValue(known),
    showInFolder: vi.fn().mockResolvedValue(true),
  };
  (window as unknown as { api: typeof api }).api = api;
  return {
    api,
    emit: (name: string, data: unknown) => act(() => handler?.({ name, data })),
  };
}

const exited = (patch: Partial<ServerExit> = {}): ServerExit => ({
  code: null,
  signal: 'SIGABRT',
  outOfMemory: true,
  stderr: [
    '[orchestrator-server] mem pressure pid=1234 rss=4200M heapUsed=3900M heapTotal=4000M external=12M limit=4096M (95% of limit)',
    '<--- Last few GCs --->',
    'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
  ],
  report: '/home/h/.greenhouse/diagnostics/report.20260726.184402.630.0.001.json',
  heapSnapshot: '/home/h/.greenhouse/diagnostics/Heap.20260726.184402.630.0.001.heapsnapshot',
  ...patch,
});

describe('ServerCrashBanner', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders nothing while the server is alive', () => {
    installApi();
    const { container } = render(<ServerCrashBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('names the out-of-memory death and points at both artifacts', async () => {
    const { api, emit } = installApi();
    render(<ServerCrashBanner />);
    emit('server:exited', exited());

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The orchestrator server ran out of memory.',
    );
    expect(screen.getByText(/report\.20260726\.184402\.630\.0\.001\.json/)).toBeInTheDocument();
    expect(screen.getByText(/Heap\.20260726\.184402\.630\.0\.001\.heapsnapshot/)).toBeInTheDocument();

    const [reportBtn, snapshotBtn] = screen.getAllByRole('button', { name: 'Show file' });
    await userEvent.click(reportBtn);
    expect(api.showInFolder).toHaveBeenCalledWith(exited().report);
    await userEvent.click(snapshotBtn);
    expect(api.showInFolder).toHaveBeenCalledWith(exited().heapSnapshot);
  });

  // A window opened after the crash, or reloaded with Ctrl+R *because* the app had
  // gone unresponsive, never sees the event — it has to ask.
  it('shows a crash that happened before this window existed', async () => {
    installApi(exited());
    render(<ServerCrashBanner />);

    expect(await screen.findByRole('alert')).toHaveTextContent('ran out of memory');
  });

  it('reports the exit code when the server died some other way', () => {
    const { emit } = installApi();
    render(<ServerCrashBanner />);
    emit('server:exited', exited({ outOfMemory: false, signal: null, code: 1, report: null, heapSnapshot: null }));

    expect(screen.getByRole('alert')).toHaveTextContent('exited (code 1)');
  });

  it('says how to arm the snapshot when an OOM left none', () => {
    const { emit } = installApi();
    render(<ServerCrashBanner />);
    emit('server:exited', exited({ heapSnapshot: null }));

    expect(screen.getByRole('alert')).toHaveTextContent(/Configuration → Development/);
  });

  it('keeps the stderr tail one click away', async () => {
    const { emit } = installApi();
    render(<ServerCrashBanner />);
    emit('server:exited', exited());

    expect(screen.queryByText(/FATAL ERROR/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Show last 3 lines/ }));
    expect(screen.getByText(/FATAL ERROR: Reached heap limit/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Hide last 3 lines/ }));
    expect(screen.queryByText(/FATAL ERROR/)).not.toBeInTheDocument();
  });

  it('ignores unrelated orchestrator events', () => {
    const { emit } = installApi();
    const { container } = render(<ServerCrashBanner />);
    emit('task:updated', { id: 't1' });
    expect(container).toBeEmptyDOMElement();
  });
});
