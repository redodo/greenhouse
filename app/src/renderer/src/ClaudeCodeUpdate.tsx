import React, { useEffect, useState } from 'react';
import { UpdateIcon, VersionCurrentIcon, VersionUnknownIcon } from './icons';
import type { ClaudeUpdateStatus } from './env';
import { agoText, exactText } from './time-ago';

// Configuration → Claude Code's version card: whether the sandbox image's
// baked-in Claude Code CLI is behind npm's published `latest`
// (orchestrator/src/claude-version.ts) and, when it is, a button to rebuild
// the image onto it. The automatic update beside it in ConfigSettings.tsx
// does the same rebuild from the orchestrator's periodic check, and this card
// shows that one running too: `updating` in the status is the orchestrator's,
// not a click's, so the two paths read the same here.
export default function ClaudeCodeUpdate(): React.ReactElement {
  const [status, setStatus] = useState<ClaudeUpdateStatus | null>(null);

  useEffect(() => {
    window.api.claudeUpdateStatus().then(setStatus);
    return window.api.onEvent(({ name, data }) => {
      if (name === 'claude:updated') setStatus(data as ClaudeUpdateStatus);
    });
  }, []);

  // The reply is the status taken after the rebuild; the `updating` states in
  // between arrive as claude:updated events.
  const update = async () => setStatus(await window.api.updateClaudeCode());

  const updateAvailable = status?.updateAvailable ?? false;
  const updating = status?.updating ?? false;
  // Three states on the same circle glyph: an up arrow when there is something
  // to install, a check once we've actually compared two versions, and a
  // question mark while we haven't: the check in flight, the check failed, or
  // the sandbox image never built. The line beside it reads off the same state
  // so the icon can't disagree with the words next to it.
  const state = updateAvailable
    ? 'update'
    : status && !status.error && status.installed != null
      ? 'current'
      : 'unknown';
  const StateIcon = state === 'update' ? UpdateIcon : state === 'current' ? VersionCurrentIcon : VersionUnknownIcon;
  const stateText =
    state === 'update'
      ? updating
        ? 'Rebuilding the sandbox image…'
        : 'Update available'
      : state === 'current'
        ? 'Up to date'
        : !status
          ? 'Checking…'
          : // installed stays null until the sandbox image has been built at
            // least once, distinct from a confirmed "you're current", which
            // needs a real version to compare against.
            'Image not built yet';

  return (
    <div className={`claude-update state-${state}`}>
      <div className="claude-update-row">
        <span>Installed</span>
        <span>{status?.installed ?? '—'}</span>
      </div>
      <div className="claude-update-row">
        <span>Latest</span>
        <span>{status?.latest ?? '—'}</span>
      </div>
      <div className="claude-update-row">
        <span>Checked</span>
        {/* When the last check succeeded: `fetchedAt` only moves on a
            successful compare, so alongside an error below this is the age of
            the last good answer, not of the failed attempt. */}
        <span title={exactText(status?.fetchedAt ?? null)}>{agoText(status?.fetchedAt ?? null, Date.now())}</span>
      </div>

      <div className="claude-update-state">
        <StateIcon />
        <span>{stateText}</span>
      </div>

      {/* A failed check or a failed rebuild, in the orchestrator's own words:
          each names what failed. */}
      {status?.error && <div className="claude-update-error">{status.error}</div>}

      {updateAvailable && (
        <button className="claude-update-btn" onClick={update} disabled={updating}>
          {updating ? 'Rebuilding image…' : 'Update and rebuild image'}
        </button>
      )}
    </div>
  );
}
