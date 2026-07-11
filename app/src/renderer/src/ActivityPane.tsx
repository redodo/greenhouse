import React, { useEffect, useRef, useState } from 'react';
import type { ActivityItem } from './env';

// Right-side drawer showing the live agent activity feed for a task: assistant
// text, tool calls, tool results, final result. Backfills from getActivity on
// open, then appends 'agent:activity' events as the agent works.
const ICON: Record<string, string> = { text: '💬', tool: '🔧', result: '↳', done: '✓' };

export default function ActivityPane({
  taskId,
  onClose,
}: {
  taskId: string;
  onClose: () => void;
}): React.ReactElement {
  const [items, setItems] = useState<ActivityItem[]>([]);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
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

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [items.length]);

  return (
    <aside className="activity-pane">
      <div className="activity-head">
        <span>Agent activity</span>
        <button onClick={onClose}>✕</button>
      </div>
      <div className="activity-feed">
        {items.length === 0 && <p className="empty">No activity yet.</p>}
        {items.map((it, i) => (
          <div key={i} className={`act ${it.kind} ${it.error ? 'error' : ''}`}>
            <span className="act-icon">{ICON[it.kind] ?? '·'}</span>
            <div className="act-body">
              {it.kind === 'tool' && <span className="act-tool">{it.tool}</span>}
              <span className="act-text">{it.text}</span>
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
    </aside>
  );
}
