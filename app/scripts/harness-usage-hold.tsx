// React entry for the usage-widget hold-`u` harness
// (harness-usage-hold.html / screenshot-usage-hold.sh). Mounts the REAL sidebar
// widget (UsageBars.tsx) inside a real `.nav-rail` against a stubbed
// `window.api`, so the rail item, its highlight and the detail popover are the
// shipped ones rather than a mock-up — only the usage numbers are fixtures.
import React from 'react';
import { createRoot } from 'react-dom/client';
import UsageBars from '../src/renderer/src/UsageBars';
import type { UsageStatus } from '../src/renderer/src/env';

// Fixed offsets from load time (no wall-clock dependency in the frames beyond
// the "less than a minute ago" foot line).
const usage: UsageStatus = {
  fetchedAt: Date.now() - 30_000,
  session: { utilization: 63, resetsAt: Date.now() + 2 * 60 * 60 * 1000 + 12 * 60 * 1000 },
  week: { utilization: 88, resetsAt: Date.now() + 3 * 24 * 60 * 60 * 1000 },
  error: null,
};

(window as unknown as { api: unknown }).api = {
  usageStatus: async () => usage,
  refreshUsage: async () => usage,
  onEvent: () => () => {},
};

createRoot(document.getElementById('root')!).render(
  <nav className="nav-rail">
    <div className="rail-spacer" />
    <UsageBars />
  </nav>,
);
