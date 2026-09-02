// React entry for the rail-popover hover-bridge capture
// (harness-hover-bridge.html / screenshot-hover-bridge.sh). Mounts the REAL rail
// version widget (ClaudeCodeUpdate.tsx) inside a real `.nav-rail` against a
// stubbed `window.api` reporting an available update — so there is a button in
// the popover to walk the pointer over to, which is the whole point of the
// capture. Only the versions are fixtures; the rail item, the gap, the popover
// and its hover behaviour are the shipped ones.
import React from 'react';
import { createRoot } from 'react-dom/client';
import ClaudeCodeUpdate from '../src/renderer/src/ClaudeCodeUpdate';
import type { ClaudeUpdateStatus } from '../src/renderer/src/env';

const behind: ClaudeUpdateStatus = {
  installed: '2.1.200',
  latest: '2.1.220',
  updateAvailable: true,
  error: null,
  fetchedAt: Date.now() - 90_000,
};
const current: ClaudeUpdateStatus = {
  installed: '2.1.220',
  latest: '2.1.220',
  updateAvailable: false,
  error: null,
  fetchedAt: Date.now(),
};

(window as unknown as { api: unknown }).api = {
  claudeUpdateStatus: async () => behind,
  // Instant, so the gif shows the click landing rather than a spinner.
  updateClaudeCode: async () => current,
  onEvent: () => () => {},
};

createRoot(document.getElementById('root')!).render(
  // The widget as the app mounts it: in the status bar at the foot of the
  // window, which is what puts its popover above it (see .status-bar).
  <div className="layout">
    <div className="status-bar" style={{ width: 356 }}>
      <ClaudeCodeUpdate />
    </div>
  </div>,
);
