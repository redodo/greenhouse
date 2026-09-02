// React entry for the usage-widget hold-`u` harness
// (harness-usage-hold.html / screenshot-usage-hold.sh). Mounts the REAL sidebar
// widget (UsageBars.tsx) inside a real `.nav-rail` against a stubbed
// `window.api`, so the rail item, its highlight and the detail popover are the
// shipped ones rather than a mock-up — only the usage numbers are fixtures.
// Two accounts' worth of them, since the widget shows one column per configured
// usage account; `window.__usage(n)` picks how many are live. Both carry a
// per-model weekly limit, so the captures show the widget's third bar.
import React from 'react';
import { createRoot } from 'react-dom/client';
import UsageBars from '../src/renderer/src/UsageBars';
import type { AccountUsage } from '../src/renderer/src/env';

// Fixed offsets from load time (no wall-clock dependency in the frames beyond
// the "less than a minute ago" foot line).
const now = Date.now();
const accounts: AccountUsage[] = [
  {
    accountId: 'a1',
    label: 'Work',
    fetchedAt: now - 30_000,
    session: { utilization: 63, resetsAt: now + 2 * 60 * 60 * 1000 + 12 * 60 * 1000 },
    week: { utilization: 88, resetsAt: now + 3 * 24 * 60 * 60 * 1000 },
    weekScoped: { label: 'Fable', utilization: 31, resetsAt: now + 3 * 24 * 60 * 60 * 1000 },
    error: null,
  },
  {
    accountId: 'a2',
    label: 'Personal',
    fetchedAt: now - 30_000,
    session: { utilization: 21, resetsAt: now + 4 * 60 * 60 * 1000 + 40 * 60 * 1000 },
    week: { utilization: 49, resetsAt: now + 5 * 24 * 60 * 60 * 1000 },
    weekScoped: { label: 'Fable', utilization: 12, resetsAt: now + 5 * 24 * 60 * 60 * 1000 },
    error: null,
  },
];

// How many accounts the stub is currently answering with. `__usage(n)` swaps it
// live through the same 'usage:updated' event the orchestrator emits, so
// screenshot-usage-hold.sh can capture one account and several without a
// reload — see UsageBars.tsx.
let shown = 1;
const listeners = new Set<(e: { name: string; data: unknown }) => void>();

(window as unknown as { api: unknown }).api = {
  usageStatus: async () => accounts.slice(0, shown),
  refreshUsage: async () => accounts.slice(0, shown),
  onEvent: (fn: (e: { name: string; data: unknown }) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

(window as unknown as { __usage: (n: number) => void }).__usage = (n) => {
  shown = n;
  for (const fn of listeners) fn({ name: 'usage:updated', data: accounts.slice(0, shown) });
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
