// React entry for the push-changelog harness (harness-commit-changelog.html /
// screenshot-commit-changelog.sh). Mounts the REAL CommitsAction from
// src/renderer/src/RequestDetail.tsx — the timeline item a submission's commit
// changelog renders as — twice over: once with the listing the orchestrator
// produced before it stopped reaching below base, once with the one it produces
// now. Only the payload differs between the two; the component is the same.
//
// The payloads are not written by hand: scripts/commit-changelog-seed.mjs builds
// a real git repo where base advances under a task branch, rebases the branch
// onto it, and asks orchestrator/src/git.js for both listings; the capture script
// injects that JSON as __CHANGELOG__ at bundle time.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { CommitsAction } from '../src/renderer/src/RequestDetail';
import type { Message } from '../src/renderer/src/env';

declare const __CHANGELOG__: {
  before: { action: string; fromShort: string; toShort: string; commits: unknown[] };
  after: { action: string; fromShort: string; toShort: string; commits: unknown[] };
  live: string[];
};

// The item is self-contained; nothing here reaches the orchestrator.
(window as unknown as { api: Record<string, unknown> }).api = {};

const message = (payload: unknown): Message => ({
  id: 'm1',
  task_id: 't1',
  author: 'agent',
  kind: 'commits',
  body: '',
  payload: JSON.stringify({ event: 'commits', ...(payload as object) }),
  turn_id: null,
  created_at: Date.parse('2026-08-11T18:38:00Z'), // ms, as the DB stores it
});

const liveShas = new Set(__CHANGELOG__.live);

const Column = ({ caption, payload }: { caption: string; payload: unknown }): React.ReactElement => (
  <div className="harness-col">
    <div className="harness-caption">{caption}</div>
    <div className="detail-body">
      <div className="tl-track">
        <CommitsAction
          msg={message(payload)}
          liveShas={liveShas}
          orphansAvailable={true}
          onOpenCommit={() => {}}
        />
      </div>
    </div>
  </div>
);

createRoot(document.getElementById('root')!).render(
  <>
    <Column caption="Before: the rebase's force-push lists what base grew too" payload={__CHANGELOG__.before} />
    <Column caption="After: only the task's own commits" payload={__CHANGELOG__.after} />
  </>,
);
