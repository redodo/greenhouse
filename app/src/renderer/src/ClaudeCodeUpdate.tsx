import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UpdateIcon, VersionCurrentIcon, VersionUnknownIcon } from './icons';
import type { ClaudeUpdateStatus } from './env';
import { useHoverBridge } from './hover-bridge';
import { agoText, exactText } from './time-ago';

// Status-bar widget, sitting directly left of UsageBars: shows whether the
// sandbox image's baked-in Claude Code CLI is behind npm's published `latest`
// (orchestrator/src/claude-version.ts) and, when it is, a button to rebuild
// the image. Same hover-popover shape as UsageBars (a quiet icon at
// rest, detail on hover), so the two widgets read as one family. No `title`
// alongside it: the popover already names and explains this control on the
// same hover, and a browser tooltip stacked on top of it would just be a
// second, slower-appearing one saying less.
export default function ClaudeCodeUpdate(): React.ReactElement {
  const [status, setStatus] = useState<ClaudeUpdateStatus | null>(null);
  const [hover, setHover] = useState(false);
  // The popover opens upwards, so it is anchored by its own bottom edge rather
  // than its top: the status bar is at the foot of the window, and pinning the
  // bottom keeps the popover against the item whatever height its contents come
  // out at, with no estimate to keep in step.
  const [pos, setPos] = useState<{ bottom: number; left: number } | null>(null);
  const [updating, setUpdating] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  // The pointer has to be able to cross the gap to the popover to reach its
  // "Update and rebuild image" button — see hover-bridge.ts.
  const bridge = useHoverBridge(ref, popRef, () => setHover(false));

  useEffect(() => {
    window.api.claudeUpdateStatus().then(setStatus);
    return window.api.onEvent(({ name, data }) => {
      if (name === 'claude:updated') setStatus(data as ClaudeUpdateStatus);
    });
  }, []);

  const showPopover = () => {
    bridge.cancel();
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    // Left-aligned with the item and slid back inside the window if that would
    // hang it off the right edge; POPOVER_W mirrors .usage-popover's width.
    const POPOVER_W = 280;
    setPos({
      bottom: window.innerHeight - r.top + 8,
      left: Math.max(8, Math.min(r.left, window.innerWidth - POPOVER_W - 8)),
    });
    setHover(true);
  };
  const hidePopover = (e: React.MouseEvent) => bridge.arm(e);

  const update = async () => {
    setUpdating(true);
    try {
      setStatus(await window.api.updateClaudeCode());
    } finally {
      setUpdating(false);
    }
  };

  const updateAvailable = status?.updateAvailable ?? false;
  // Three rail states on the same circle glyph: an up arrow when there is
  // something to install, a check once we've actually compared two versions,
  // and a question mark while we haven't — the check in flight, the check
  // failed, or the sandbox image never built. The popover's foot line reads off
  // the same state so the icon can't disagree with the words under it.
  const railState = updateAvailable
    ? 'update'
    : status && !status.error && status.installed != null
      ? 'current'
      : 'unknown';
  const StateIcon =
    railState === 'update' ? UpdateIcon : railState === 'current' ? VersionCurrentIcon : VersionUnknownIcon;

  return (
    <div
      className={`rail-item rail-claude-update state-${railState}${hover ? ' active' : ''}`}
      ref={ref}
      onMouseEnter={showPopover}
      onMouseLeave={hidePopover}
    >
      <span className="rail-icon">
        <StateIcon />
      </span>
      <span className="rail-label">Claude</span>

      {hover &&
        pos &&
        createPortal(
          <div
            className="usage-popover"
            ref={popRef}
            style={{ bottom: pos.bottom, left: pos.left }}
            onMouseEnter={() => {
              bridge.cancel();
              setHover(true);
            }}
            onMouseLeave={hidePopover}
          >
            <div className="usage-popover-head">
              <span>Claude Code</span>
              {/* When the last check succeeded — `fetchedAt` only moves on a
                  successful compare, so alongside an error below this is the age
                  of the last good answer, not of the failed attempt. */}
              <span className="claude-update-checked" title={exactText(status?.fetchedAt ?? null)}>
                Checked {agoText(status?.fetchedAt ?? null, Date.now())}
              </span>
            </div>

            <div className="claude-update-row">
              <span>Installed</span>
              <span>{status?.installed ?? '—'}</span>
            </div>
            <div className="claude-update-row">
              <span>Latest</span>
              <span>{status?.latest ?? '—'}</span>
            </div>

            {status?.error && <div className="usage-popover-error">Check failed: {status.error}</div>}

            {updateAvailable ? (
              <button className="claude-update-btn" onClick={update} disabled={updating}>
                {updating ? 'Rebuilding image…' : 'Update and rebuild image'}
              </button>
            ) : (
              !status?.error && (
                <div className="usage-popover-foot">
                  {/* installed stays null until the sandbox image has been built at
                      least once — distinct from a confirmed "you're current", which
                      needs a real version to compare against. */}
                  {railState === 'current' ? 'Up to date' : !status ? 'Checking…' : 'Image not built yet'}
                </div>
              )
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
