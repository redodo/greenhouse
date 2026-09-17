import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AccountUsage, UsageBucket } from './env';
import { isTypingTarget } from './typing-target';
import { overlayHoldsKeyboard } from './overlay-escape';
import { useHoverBridge } from './hover-bridge';
import { isLoginExpired } from './accounts';
import { agoText } from './time-ago';

// Usage widget: two or three thin progress bars (5h session / weekly /
// the weekly limit scoped to one model, when the plan has one) in the status bar,
// with a detail popover on hover or while `u` is held — mirrors claude.ai's
// own "Usage limits" settings page. Data comes from the same undocumented
// account-usage endpoint that page and the Claude Code CLI itself read from
// (orchestrator/src/claude-usage.ts); a bucket is `null` whenever that data isn't
// available (no account configured, fetch failed, or the response didn't have
// a matching field) rather than showing a fabricated number.
//
// The orchestrator answers with one entry per usage account, so a human with
// more than one full-login subscription gets *all* of them, side by side: a
// column of bars per account in the status-bar icon, a labelled column per account in
// the popover. One account renders exactly as it always did — no label, no
// column rules — since there's nothing to tell apart.

// Mirrors the literal string orchestrator/src/claude-usage.ts throws for a 403 (setup-tokens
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

// One account's slice of the popover: its label (only worth showing when
// there's another column to tell it apart from), its buckets, and its own
// error — a failed fetch or a setup-token's missing scope is per-account, not
// per-install. An error that says the login expired gets a link to
// Configuration → Accounts, where that account's row can be signed in again:
// nothing else in the app can repair the credential, and the message asking for
// it is read here.
//
// `showScoped` is decided for the popover as a whole rather than per account,
// so several accounts keep the same number of rows and their bars stay on the
// same lines; the account without a scoped limit shows an empty row rather
// than a shorter column. The plain weekly row is called "All models" only
// while a scoped one sits under it, which is what makes the two read as a
// whole and a part of it instead of as two unrelated weeks.
function AccountColumn({
  usage,
  showLabel,
  showScoped,
  onOpenLogin,
}: {
  usage: AccountUsage;
  showLabel: boolean;
  showScoped: boolean;
  onOpenLogin?: () => void;
}): React.ReactElement {
  return (
    <div className="usage-account">
      {showLabel && <div className="usage-account-label">{usage.label}</div>}

      <UsageRow title="Current session" bucket={usage.session} />

      <UsageRow title={showScoped ? 'All models' : 'Weekly'} bucket={usage.week} />

      {showScoped && <UsageRow title={usage.weekScoped?.label || 'Weekly (per model)'} bucket={usage.weekScoped} />}

      {usage.error && (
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
            <>
              Usage data unavailable ({usage.error}).
              {isLoginExpired(usage.error) && onOpenLogin && (
                <>
                  {' '}
                  <a onClick={onOpenLogin} role="button">
                    Open Accounts
                  </a>
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default function UsageBars({ onOpenLogin }: { onOpenLogin?: () => void }): React.ReactElement {
  const [usage, setUsage] = useState<AccountUsage[] | null>(null);
  const [hover, setHover] = useState(false);
  // Held-key disclosure, tracked separately from `hover` so releasing `u` can't
  // close a popover the pointer is still over, and vice versa.
  const [held, setHeld] = useState(false);
  // Anchored by its own bottom edge, since it opens upwards out of the status
  // bar at the foot of the window. See the placement below.
  const [pos, setPos] = useState<{ bottom: number; left: number } | null>(null);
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
      if (name === 'usage:updated') setUsage(data as AccountUsage[]);
    });
  }, []);

  // Every column the popover will draw, and never fewer than one: before the
  // first fetch answers there's nothing to say per account, but the frame (and
  // the rail's empty tracks) still has to be there.
  const empty: AccountUsage = {
    accountId: null,
    label: '',
    fetchedAt: null,
    session: null,
    week: null,
    weekScoped: null,
    error: null,
  };
  const accounts: AccountUsage[] = usage && usage.length ? usage : [empty];
  // A third bar only where there is a third limit to draw: a plan without a
  // per-model weekly window keeps exactly the widget it always had.
  const showScoped = accounts.some((a) => a.weekScoped);
  // The keydown listener below is registered once, so it would otherwise place
  // the popover using the first render's (empty) account list; a ref keeps the
  // width estimate current without re-registering.
  const countRef = useRef(1);
  countRef.current = accounts.length;
  const placePopover = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return false;
    // Widths mirror .usage-popover / .usage-account in styles.css: a 252px
    // column each, 33px between them (16px gutter + the rule and its padding),
    // 30px of padding and border. A popover this wide can run off the right
    // edge of a narrow window, so it is slid back inside.
    const n = countRef.current;
    const estWidth = n > 1 ? 30 + n * 252 + (n - 1) * 33 : 280;
    // Upwards out of the status bar, pinned to the item's top edge: anchoring
    // the popover's bottom rather than its top means its height (a row taller
    // with a scoped bar, taller again with an error in it) needs no estimate.
    setPos({
      bottom: window.innerHeight - r.top + 8,
      left: Math.max(8, Math.min(r.left, window.innerWidth - estWidth - 8)),
    });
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
      // Not while an overlay holds the keyboard: the popover sits below the
      // modal scrims (z-index 50 vs 60), so it would open into the dim.
      if (overlayHoldsKeyboard()) return;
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

  // One footer for the whole popover, so it reports the *oldest* of the
  // accounts' fetches: "everything here is at least this fresh" — they're
  // fetched in parallel by one refresh, so in practice they agree anyway.
  const stamps = accounts.map((a) => a.fetchedAt).filter((t): t is number => t != null);
  const fetchedAt = stamps.length ? Math.min(...stamps) : null;

  const refresh = async () => {
    setRefreshing(true);
    try {
      await window.api.refreshUsage();
    } finally {
      setRefreshing(false);
    }
  };


  return (
    <div
      className={`rail-item rail-usage${open ? ' active' : ''}`}
      ref={ref}
      title="Usage limits (hold U for details)"
      onMouseEnter={showPopover}
      onMouseLeave={hidePopover}
    >
      <span className="rail-icon usage-mini">
        {accounts.map((a, i) => (
          <span className="usage-mini-col" key={a.accountId ?? i}>
            {(showScoped ? [a.session, a.week, a.weekScoped] : [a.session, a.week]).map((bucket, j) => (
              <span className="usage-mini-track" key={j}>
                <span
                  className="usage-mini-fill"
                  style={{
                    width: `${Math.max(0, Math.min(100, bucket?.utilization ?? 0))}%`,
                    background: levelColor(bucket?.utilization),
                  }}
                />
              </span>
            ))}
          </span>
        ))}
      </span>
      <span className="rail-label">Usage</span>

      {open &&
        pos &&
        createPortal(
          <div
            className={`usage-popover${accounts.length > 1 ? ' usage-popover-multi' : ''}`}
            ref={popRef}
            style={{ bottom: pos.bottom, left: pos.left }}
            onMouseEnter={() => {
              bridge.cancel();
              setHover(true);
            }}
            onMouseLeave={hidePopover}
          >
            <div className="usage-popover-head">Your usage limits</div>

            <div className="usage-accounts">
              {accounts.map((a, i) => (
                <AccountColumn
                  key={a.accountId ?? i}
                  usage={a}
                  showLabel={accounts.length > 1}
                  showScoped={showScoped}
                  onOpenLogin={onOpenLogin}
                />
              ))}
            </div>

            <div className="usage-popover-foot">
              <button
                className="usage-refresh-btn"
                title="Refresh now"
                onClick={refresh}
                disabled={refreshing}
              >
                {refreshing ? '…' : '⟳'}
              </button>
              <span>{fetchedAt ? `Last updated: ${agoText(fetchedAt, Date.now())}` : 'Not yet fetched'}</span>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
