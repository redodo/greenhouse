// React entry for the commit-list fold harness (harness-commit-collapse.html /
// screenshot-commit-collapse.sh). Mounts the REAL CommitsAction from
// src/renderer/src/RequestDetail.tsx — one per action the orchestrator publishes
// (pushed / force-pushed / auto-rebased) — stacked in the real .tl-track, so a
// capture can fold one box and see both the fold itself and the timeline entries
// below it being carried along by it.
//
// This is the *motion*'s harness; harness-commit-changelog.tsx is the
// *listing*'s (which commits a push reports, derived from a real git repo). The
// payloads here are fixtures — subjects off this repo's own log, so the boxes
// read like the timeline the human is looking at.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { CommitsAction } from '../src/renderer/src/RequestDetail';
import { makeMessage } from '../src/renderer/src/test-fixtures';
import { PointerEcho } from './lib/pointer-echo';

// The item is self-contained; nothing here reaches the orchestrator.
(window as unknown as { api: Record<string, unknown> }).api = {};

const sha = (n: number): string => `${n}`.repeat(7) + '0'.repeat(33);

const commit = (n: number, subject: string): { sha: string; shortSha: string; subject: string } => ({
  sha: sha(n),
  shortSha: sha(n).slice(0, 7),
  subject,
});

const PUSHED = [
  commit(1, 'app: extract the detail pane’s sticky header into a shared hook'),
  commit(2, 'app: stack the GitHub PR review under its own sticky header'),
  commit(3, 'app: open the activity popout without snapping its height'),
];
const FORCE_PUSHED = [
  commit(4, 'app: fold the commit changelog away behind its count'),
  commit(5, 'app: animate the commit list’s fold on the collapse curve'),
];
const REBASED = [commit(6, 'app: let the ceiling cast, and put the shadows on a ladder of their own')];

// Only the live (surviving) shas: FORCE_PUSHED's first commit is superseded, so
// it renders struck through — the case that has to stay visible by default.
const liveShas = new Set([sha(1), sha(2), sha(3), sha(5), sha(6)]);

const message = (id: string, payload: object) =>
  makeMessage({
    id,
    kind: 'commits',
    body: '',
    payload: JSON.stringify({ event: 'commits', ...payload }),
    created_at: Date.parse('2026-08-20T12:16:00Z'), // ms, as the DB stores it
  });

const ENTRIES = [
  message('m1', { action: 'pushed', fromShort: '1648dc1', toShort: '3333333', commits: PUSHED }),
  message('m2', { action: 'force-pushed', fromShort: '3333333', toShort: '5555555', commits: FORCE_PUSHED }),
  message('m3', { action: 'auto-rebased', base: 'main', fromShort: '5555555', toShort: '6666666', commits: REBASED }),
];

createRoot(document.getElementById('root')!).render(
  <>
    <div className="detail-body">
      <div className="tl-track">
        {ENTRIES.map((msg) => (
          <CommitsAction
            key={msg.id}
            msg={msg}
            liveShas={liveShas}
            orphansAvailable={true}
            onOpenCommit={() => {}}
          />
        ))}
      </div>
    </div>
    <PointerEcho />
  </>,
);
