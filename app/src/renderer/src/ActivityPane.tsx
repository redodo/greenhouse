import React, { useEffect, useRef, useState } from 'react';
import type { ActivityItem } from './env';
import { Markdown } from './markdown';
import { ThoughtIcon, ToolActivityIcon, ResultActivityIcon, DoneActivityIcon } from './icons';

// Custom line icons (see icons.tsx), replacing the old unicode-emoji map.
// 'text' (the agent's own prose) gets its own strong-contrast treatment in
// CSS (`.act-icon.strong`) so it reads first against the other three, which
// share a quieter orange tone.
const ICON: Record<string, React.ComponentType> = {
  text: ThoughtIcon,
  tool: ToolActivityIcon,
  result: ResultActivityIcon,
  done: DoneActivityIcon,
};

// Compact token count for the activity header (e.g. 936 · 12.3k · 4.1M).
const fmtTokens = (n: number): string => {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
};

// Cost in USD: sub-cent costs get an extra digit so they don't read as $0.00.
const fmtCost = (n: number): string => `$${n.toFixed(n > 0 && n < 0.1 ? 3 : 2)}`;

const fmtTime = (ts?: number): string =>
  ts
    ? new Date(ts).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    : '';

// Shared activity feed for a task: backfills from getActivity, then appends
// 'agent:activity' events. Used by both the peek box and the side sheet.
// `ready` flips true only once the initial backfill has painted, so the peek
// box can suppress its resize animation on open (see ActivityPeek).
export function useActivity(taskId: string): { items: ActivityItem[]; ready: boolean } {
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    setItems([]);
    setReady(false);
    window.api.getActivity(taskId).then((r) => {
      if (!alive) return;
      setItems(r.items);
      // Enable the peek box's max-height transition only after this initial
      // backfill has committed and painted (two frames), so opening a task
      // that already has steps shows the box at its natural height instead of
      // animating up from zero. Steps that arrive afterwards (live
      // 'agent:activity' events) then animate the box growing.
      requestAnimationFrame(() => requestAnimationFrame(() => alive && setReady(true)));
    });
    const off = window.api.onEvent(({ name, data }) => {
      if (name === 'agent:activity' && data.taskId === taskId) {
        setItems((prev) => [...prev, data.item as ActivityItem]);
      }
    });
    return () => {
      alive = false;
      off();
    };
  }, [taskId]);
  return { items, ready };
}

export function ActItem({ it }: { it: ActivityItem }): React.ReactElement {
  const Icon = ICON[it.kind];
  return (
    <div className={`act ${it.kind} ${it.error ? 'error' : ''}`}>
      <span className={`act-icon ${it.kind === 'text' ? 'strong' : ''}`}>{Icon ? <Icon /> : '·'}</span>
      <div className="act-body">
        {it.kind === 'tool' && <span className="act-tool">{it.tool}</span>}
        {/* agent prose (text) is Markdown; tool names + raw tool output stay literal */}
        {it.kind === 'text' ? (
          <div className="act-text act-md">
            <Markdown source={it.text} />
          </div>
        ) : (
          <span className="act-text">{it.text}</span>
        )}
      </div>
      {it.ts ? <span className="act-time">{fmtTime(it.ts)}</span> : null}
    </div>
  );
}

// Activity box for a completed turn: same chrome as the live ActivityPeek
// below, minus the peek body — a finished turn has no "latest steps" to
// preview, just the summary header. Clicking opens the activity side sheet.
export function TurnActivity({
  items,
  tokens = 0,
  cost = 0,
  onOpen,
}: {
  items: ActivityItem[];
  tokens?: number;
  cost?: number;
  onOpen?: () => void;
}): React.ReactElement | null {
  if (items.length === 0) return null;
  return (
    <button className="activity-peek" onClick={onOpen} title="Open activity">
      <div className="peek-head">
        <span>Agent has worked</span>
        <span className="peek-open">
          {tokens > 0 && (
            <span className="peek-stat" title="Tokens used (excludes cache reads)">
              {fmtTokens(tokens)} tokens
            </span>
          )}
          {cost > 0 && (
            <span className="peek-stat" title="Cost">
              {fmtCost(cost)}
            </span>
          )}
          {items.length} step{items.length === 1 ? '' : 's'} ›
        </span>
      </div>
    </button>
  );
}

// A clickable box that peeks at the most recent activity; opens the full sheet.
export function ActivityPeek({
  items,
  status,
  spin,
  tokens = 0,
  cost = 0,
  settled = true,
  onOpen,
}: {
  items: ActivityItem[];
  status: string;
  spin: boolean;
  tokens?: number;
  cost?: number;
  // false until the initial backfill has painted; while false the peek box's
  // resize is not animated, so opening a task doesn't animate the box height.
  settled?: boolean;
  onOpen: () => void;
}): React.ReactElement {
  const tail = items.slice(-4);
  const tailStart = items.length - tail.length;
  return (
    <button className="activity-peek" onClick={onOpen} title="Open activity">
      <div className="peek-head">
        <span>
          {spin && <span className="spinner" />} {status}
        </span>
        <span className="peek-open">
          {tokens > 0 && (
            <span className="peek-stat" title="Tokens used (excludes cache reads)">
              {fmtTokens(tokens)} tokens
            </span>
          )}
          {cost > 0 && (
            <span className="peek-stat" title="Cost">
              {fmtCost(cost)}
            </span>
          )}
          {items.length > 0 && `${items.length} step${items.length === 1 ? '' : 's'} ›`}
        </span>
      </div>
      {/* Always mounted (even when empty) so the max-height transition below
          animates the peek box's resize as the first/next step arrives,
          rather than the body popping in at full height. Keyed by absolute
          position in `items` (not the slice index) so an already-shown item
          keeps its key as the tail window slides — only a genuinely new item
          mounts fresh and plays the entrance animation. */}
      <div className={`peek-body ${tail.length === 0 ? 'empty' : ''} ${settled ? '' : 'no-anim'}`}>
        {tail.map((it, i) => (
          <ActItem key={tailStart + i} it={it} />
        ))}
      </div>
    </button>
  );
}

// Full-height overlay side sheet (on top of the main content, with a backdrop).
// Follows new steps down to the bottom unless the user has scrolled away from it.
export function ActivitySheet({
  items,
  onClose,
}: {
  items: ActivityItem[];
  onClose: () => void;
}): React.ReactElement {
  const feedRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const [closing, setClosing] = useState(false);

  // Play the exit animation, then unmount.
  const requestClose = () => {
    if (closing) return;
    setClosing(true);
    setTimeout(onClose, 140);
  };

  const handleScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
  };

  // Only follow new steps down if the user hasn't scrolled away from the
  // bottom; scrolling back to the bottom resumes auto-follow. Set scrollTop
  // directly (rather than scrollIntoView on a sentinel) so it always lands
  // exactly at scrollHeight — no gap for the next scroll event to read as
  // "not at bottom" and prematurely stop following.
  useEffect(() => {
    const el = feedRef.current;
    if (el && atBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [items.length]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && requestClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className={`sheet-backdrop ${closing ? 'closing' : ''}`} onClick={requestClose}>
      <aside className={`activity-sheet ${closing ? 'closing' : ''}`} onClick={(e) => e.stopPropagation()}>
        <div className="activity-head">
          <span>Agent activity</span>
          <button onClick={requestClose}>✕</button>
        </div>
        <div className="activity-feed" ref={feedRef} onScroll={handleScroll}>
          {items.map((it, i) => (
            <ActItem key={i} it={it} />
          ))}
        </div>
      </aside>
    </div>
  );
}
