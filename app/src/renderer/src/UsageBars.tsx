import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { UsageBucket, UsageStatus } from './env';
import { isTypingTarget } from './typing-target';
import { useHoverBridge } from './hover-bridge';
import { agoText } from './time-ago';

// Sidebar usage widget: two thin progress bars (5h session / weekly) in the
// nav rail, with a detail popover on hover or while `u` is held — mirrors claude.ai's
// own "Usage limits" settings page. Data comes from the same undocumented
// account-usage endpoint that page and the Claude Code CLI itself read from
// (orchestrator/src/claude-usage.js); a bucket is `null` whenever that data isn't
// available (no account configured, fetch failed, or the response didn't have
// a matching field) rather than showing a fabricated number.

// Mirrors the literal string orchestrator/src/claude-usage.js throws for a 403 (setup-tokens
// permanently lack the scope the usage endpoint requires) — matched here to render a
// clean message instead of falling through to the generic "unavailable (...)" case.
const SCOPE_ERROR = 'Usage limits require a full account login (not available with a setup-token)';

function levelColor(utilization: number | null | undefined): string {
  if (utilization == null) return 'var(--border)';
  if (utilization >= 90) return 'var(--status-error)';
  if (utilization >= 70) return 'var(--status-warning)';
  return 'var(--status-info)';
}

function formatResets(resetsAt: number | null, nowMs: number): string {
  if (!resetsAt) return '';
  const diff = resetsAt - nowMs;
  if (diff <= 0) return 'resets shortly';
  if (diff < 24 * 60 * 60 * 1000) {
    const mins = Math.round(diff / 60000);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0 ? `resets in ${h} hr ${m} min` : `resets in ${m} min`;
  }
  const d = new Date(resetsAt);
  const weekday = d.toLocaleDateString(undefined, { weekday: 'short' });
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `resets ${weekday} ${time}`;
}

function UsageRow({ title, bucket }: { title: string; bucket: UsageBucket | null }): React.ReactElement {
  const pct = bucket?.utilization ?? null;
  return (
    <div className="usage-row">
      <div className="usage-row-labels">
        <span className="usage-row-title">{title}</span>
        <span className="usage-row-reset">{bucket ? formatResets(bucket.resetsAt, Date.now()) : 'no data'}</span>
      </div>
      <div className="usage-row-bar-wrap">
        <span className="usage-row-track">
          <span
            className="usage-row-fill"
            style={{ width: `${Math.max(0, Math.min(100, pct ?? 0))}%`, background: levelColor(pct) }}
          />
        </span>
        <span className="usage-row-pct">{pct != null ? `${Math.round(pct)}%` : '—'}</span>
      </div>
    </div>
  );
}

export default function UsageBars({ onOpenLogin }: { onOpenLogin?: () => void }): React.ReactElement {
  const [usage, setUsage] = useState<UsageStatus | null>(null);
  const [hover, setHover] = useState(false);
  // Held-key disclosure, tracked separately from `hover` so releasing `u` can't
  // close a popover the pointer is still over, and vice versa.
  const [held, setHeld] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const open = hover || held;
  // Crossing the 8px gap to the popover — and then reaching its refresh
  // button — has to not count as leaving.
  const bridge = useHoverBridge(ref, popRef, () => setHover(false));

  useEffect(() => {
    window.api.usageStatus().then(setUsage);
    return window.api.onEvent(({ name, data }) => {
      if (name === 'usage:updated') setUsage(data as UsageStatus);
    });
  }, []);

  const placePopover = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return false;
    const estHeight = 220;
    setPos({ top: Math.max(8, Math.min(r.top, window.innerHeight - estHeight - 12)), left: r.right + 8 });
    return true;
  };
  const showPopover = () => {
    bridge.cancel();
    if (placePopover()) setHover(true);
  };
  const hidePopover = (e: React.MouseEvent) => bridge.arm(e);

  // Hold `u` to peek at the details, release to dismiss — the keyboard analog of
  // hovering the rail item. A window blur is treated as a release, since the
  // keyup would otherwise be delivered to whatever took focus and leave the
  // popover stuck open.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'u' && e.key !== 'U') return;
      if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e)) return;
      if (e.repeat) return;
      if (placePopover()) setHeld(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'u' || e.key === 'U') setHeld(false);
    };
    const release = () => setHeld(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', release);
    };
  }, []);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await window.api.refreshUsage();
    } finally {
      setRefreshing(false);
    }
  };

  const rows: { label: string; bucket: UsageBucket | null }[] = [
    { label: '5h', bucket: usage?.session ?? null },
    { label: 'weekly', bucket: usage?.week ?? null },
  ];

  return (
    <div
      className={`rail-item rail-usage${open ? ' active' : ''}`}
      ref={ref}
      title="Usage limits (hold U for details)"
      onMouseEnter={showPopover}
      onMouseLeave={hidePopover}
    >
      <span className="rail-icon usage-mini">
        {rows.map((r) => (
          <span className="usage-mini-track" key={r.label}>
            <span
              className="usage-mini-fill"
              style={{
                width: `${Math.max(0, Math.min(100, r.bucket?.utilization ?? 0))}%`,
                background: levelColor(r.bucket?.utilization),
              }}
            />
          </span>
        ))}
      </span>
      <span className="rail-label">Usage</span>

      {open &&
        pos &&
        createPortal(
          <div
            className="usage-popover"
            ref={popRef}
            style={{ top: pos.top, left: pos.left }}
            onMouseEnter={() => {
              bridge.cancel();
              setHover(true);
            }}
            onMouseLeave={hidePopover}
          >
            <div className="usage-popover-head">Your usage limits</div>

            <UsageRow title="Current session" bucket={usage?.session ?? null} />

            <UsageRow title="Weekly" bucket={usage?.week ?? null} />

            {usage?.error && (
              <div className="usage-popover-error">
                {usage.error === 'no Claude account configured' ? (
                  <>
                    No Claude account configured.{' '}
                    {onOpenLogin && (
                      <a onClick={onOpenLogin} role="button">
                        Add one
                      </a>
                    )}
                  </>
                ) : usage.error === SCOPE_ERROR ? (
                  <>{SCOPE_ERROR}.</>
                ) : (
                  `Usage data unavailable (${usage.error})`
                )}
              </div>
            )}

            <div className="usage-popover-foot">
              <span>
                {usage?.fetchedAt ? `Last updated: ${agoText(usage.fetchedAt, Date.now())}` : 'Not yet fetched'}
              </span>
              <button
                className="usage-refresh-btn"
                title="Refresh now"
                onClick={refresh}
                disabled={refreshing}
              >
                {refreshing ? '…' : '⟳'}
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
