// React entry for the Claude-Code-update rail harness
// (harness-claude-update.html / screenshot-claude-update.sh). Mounts the REAL
// sidebar widget (ClaudeCodeUpdate.tsx) inside a real `.nav-rail`, against a
// stubbed `window.api`, so the glyph and the popover under it are the shipped
// ones rather than a mock-up.
//
// One state per load, chosen with `?state=`:
//   update   — installed is behind npm's `latest`: the up-arrow + blue dot.
//   current  — installed matches latest: the checkmark.
//   unknown  — no comparison to show (image never built / check failed): the
//              question mark.
//
// Only the IPC is fixture data; the component and the stylesheet are shipped.
import React from 'react';
import { createRoot } from 'react-dom/client';
import ClaudeCodeUpdate from '../src/renderer/src/ClaudeCodeUpdate';
import type { ClaudeUpdateStatus } from '../src/renderer/src/env';

// fetchedAt is deliberately in the past, and a different age per state, so the
// popover's "Checked" row shows real relative phrasing rather than every frame
// reading "less than a minute ago".
const MIN = 60_000;
const STATES: Record<string, ClaudeUpdateStatus> = {
  update: { installed: '2.1.200', latest: '2.1.220', updateAvailable: true, error: null, fetchedAt: Date.now() - 8 * MIN },
  current: { installed: '2.1.220', latest: '2.1.220', updateAvailable: false, error: null, fetchedAt: Date.now() - 95 * MIN },
  unknown: { installed: null, latest: '2.1.220', updateAvailable: false, error: null, fetchedAt: Date.now() - 40 * MIN },
};

const state = new URLSearchParams(location.search).get('state') ?? 'current';
const status = STATES[state] ?? STATES.current;

(window as unknown as { api: unknown }).api = {
  claudeUpdateStatus: async () => status,
  updateClaudeCode: async () => status,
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
