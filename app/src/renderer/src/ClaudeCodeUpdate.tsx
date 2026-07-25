import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UpdateIcon } from './icons';
import type { ClaudeUpdateStatus } from './env';

// Sidebar nav-rail widget, sitting directly above UsageBars: shows whether the
// sandbox image's baked-in Claude Code CLI is behind npm's published `latest`
// (orchestrator/src/claude-version.js) and, when it is, a button to rebuild
// the image. Same hover-popover shape as UsageBars — a quiet rail icon at
// rest, detail on hover — so the two widgets read as one family.
export default function ClaudeCodeUpdate(): React.ReactElement {
  const [status, setStatus] = useState<ClaudeUpdateStatus | null>(null);
  const [hover, setHover] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [updating, setUpdating] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    window.api.claudeUpdateStatus().then(setStatus);
    return window.api.onEvent(({ name, data }) => {
      if (name === 'claude:updated') setStatus(data as ClaudeUpdateStatus);
    });
  }, []);

  const showPopover = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const estHeight = 160;
    setPos({ top: Math.max(8, Math.min(r.top, window.innerHeight - estHeight - 12)), left: r.right + 8 });
    setHover(true);
  };
  const hidePopover = () => setHover(false);

  const update = async () => {
    setUpdating(true);
    try {
      setStatus(await window.api.updateClaudeCode());
    } finally {
      setUpdating(false);
    }
  };

  const updateAvailable = status?.updateAvailable ?? false;

  return (
    <div
      className={`rail-item rail-claude-update ${updateAvailable ? 'has-update' : ''}`}
      ref={ref}
      title="Claude Code version"
      onMouseEnter={showPopover}
      onMouseLeave={hidePopover}
    >
      <span className="rail-icon">
        <UpdateIcon />
      </span>
      <span className="rail-label">Claude</span>

      {hover &&
        pos &&
        createPortal(
          <div
            className="usage-popover"
            style={{ top: pos.top, left: pos.left }}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={hidePopover}
          >
            <div className="usage-popover-head">Claude Code</div>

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
                {updating ? 'Rebuilding image…' : 'Update available — rebuild image'}
              </button>
            ) : (
              !status?.error && (
                <div className="usage-popover-foot">
                  {/* installed stays null until the sandbox image has been built at
                      least once — distinct from a confirmed "you're current", which
                      needs a real version to compare against. */}
                  {!status ? 'Checking…' : status.installed == null ? 'Image not built yet' : 'Up to date'}
                </div>
              )
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
