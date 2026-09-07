// React entry for the status-bar popover hover-bridge capture
// (harness-hover-bridge.html / screenshot-hover-bridge.sh). Mounts the REAL
// usage widget (UsageBars.tsx) in a real `.status-bar` against a stubbed
// `window.api`, so there is a button in the popover (its refresh) to walk the
// pointer over to, which is the whole point of the capture. Only the usage is a
// fixture; the bar item, the gap, the popover and its hover behaviour are the
// shipped ones.
import React from 'react';
import { createRoot } from 'react-dom/client';
import UsageBars from '../src/renderer/src/UsageBars';
import type { AccountUsage } from '../src/renderer/src/env';

type Listener = (evt: { name: string; data: unknown }) => void;
const listeners = new Set<Listener>();

// Nothing fetched yet, so the popover's foot reads "Not yet fetched" until the
// refresh button is pressed, which is how the capture tells a click that
// landed from one that did not.
const unfetched: AccountUsage = {
  accountId: 'a1',
  label: 'Personal',
  fetchedAt: null,
  session: { utilization: 34, resetsAt: null },
  week: { utilization: 61, resetsAt: null },
  weekScoped: null,
  error: null,
};

(window as unknown as { api: unknown }).api = {
  usageStatus: async () => [unfetched],
  // Instant, so the gif shows the click landing rather than a spinner: the
  // refreshed usage arrives the way the orchestrator's does, as an event.
  refreshUsage: async () => {
    const fetched = [{ ...unfetched, fetchedAt: Date.now() }];
    for (const l of listeners) l({ name: 'usage:updated', data: fetched });
    return fetched;
  },
  onEvent: (cb: Listener) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
};

createRoot(document.getElementById('root')!).render(
  // The widget as the app mounts it: in the status bar at the foot of the
  // window, which is what puts its popover above it (see .status-bar).
  <div className="layout">
    <div className="status-bar" style={{ width: 356 }}>
      <UsageBars />
    </div>
  </div>,
);
