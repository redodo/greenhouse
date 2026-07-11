import React, { useEffect, useRef, useState } from 'react';
import type { ActivityItem } from './env';
import { Markdown } from './markdown';

const ICON: Record<string, string> = { text: '💬', tool: '🔧', result: '↳', done: '✓' };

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
export function useActivity(taskId: string): ActivityItem[] {
  const [items, setItems] = useState<ActivityItem[]>([]);
  useEffect(() => {
    let alive = true;
    setItems([]);
    window.api.getActivity(taskId).then((r) => alive && setItems(r.items));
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
  return items;
}

function ActItem({ it }: { it: ActivityItem }): React.ReactElement {
  return (
    <div className={`act ${it.kind} ${it.error ? 'error' : ''}`}>
      <span className="act-icon">{ICON[it.kind] ?? '·'}</span>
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

// A clickable box that peeks at the most recent activity; opens the full sheet.
export function ActivityPeek({
  items,
  status,
  spin,
  onOpen,
}: {
  items: ActivityItem[];
  status: string;
  spin: boolean;
  onOpen: () => void;
}): React.ReactElement {
  const tail = items.slice(-4);
  return (
    <button className="activity-peek" onClick={onOpen} title="Open activity">
      <div className="peek-head">
        <span>
          {spin && <span className="spinner">●</span>} {status}
        </span>
        <span className="peek-open">{items.length} events ›</span>
      </div>
      <div className="peek-body">
        {tail.length === 0 ? (
          <span className="empty">No activity yet.</span>
        ) : (
          tail.map((it, i) => <ActItem key={i} it={it} />)
        )}
      </div>
    </button>
  );
}

// Full-height overlay side sheet (on top of the main content, with a backdrop),
// scrolled to the bottom.
export function ActivitySheet({
  items,
  onClose,
}: {
  items: ActivityItem[];
  onClose: () => void;
}): React.ReactElement {
  const bottomRef = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);

  // Play the exit animation, then unmount.
  const requestClose = () => {
    if (closing) return;
    setClosing(true);
    setTimeout(onClose, 140);
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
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
        <div className="activity-feed">
          {items.length === 0 && <p className="empty">No activity yet.</p>}
          {items.map((it, i) => (
            <ActItem key={i} it={it} />
          ))}
          <div ref={bottomRef} />
        </div>
      </aside>
    </div>
  );
}
