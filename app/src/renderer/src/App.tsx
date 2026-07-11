import React, { useEffect, useState } from 'react';
import type { Task, TokenStatus, Config } from './env';
import TokenSettings from './TokenSettings';
import TaskDetail from './TaskDetail';
import { LIFECYCLE_COLORS } from './lifecycle';

const NEW = '__new__';

// Gmail-inbox-style timestamp: time if today, "Mon D" if this year, else date.
function fmtWhen(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  return d.toLocaleDateString([], { year: '2-digit', month: 'numeric', day: 'numeric' });
}

function stateLabel(t: Task): string {
  if (t.run_state === 'running') return 'working…';
  if (t.run_state === 'blocked') return 'rate-limited';
  if (t.waiting_for === 'human') return 'needs you';
  return t.lifecycle.replace(/_/g, ' ').toLowerCase();
}

export default function App(): React.ReactElement {
  const [tasks, setTasks] = useState<Record<string, Task>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [token, setToken] = useState<TokenStatus | null>(null);
  const [sidebarW, setSidebarW] = useState<number>(() => {
    const v = Number(localStorage.getItem('sidebarW'));
    return v >= 220 && v <= 600 ? v : 300;
  });

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const onMove = (ev: MouseEvent) => {
      const w = Math.min(600, Math.max(220, ev.clientX));
      setSidebarW(w);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      setSidebarW((w) => {
        localStorage.setItem('sidebarW', String(w));
        return w;
      });
    };
    document.body.style.cursor = 'col-resize';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // new-request form
  const [title, setTitle] = useState('');
  const [requestText, setRequestText] = useState('');
  const [baseBranch, setBaseBranch] = useState('origin/master');
  const [hostGitDir, setHostGitDir] = useState('');
  const [contextDirs, setContextDirs] = useState<string[]>([]);
  const [ctxDraft, setCtxDraft] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [docker, setDocker] = useState(true);
  const [config, setConfig] = useState<Config | null>(null);

  const upsert = (t: Task) => setTasks((prev) => ({ ...prev, [t.id]: t }));

  useEffect(() => {
    window.api.listTasks().then((list) => {
      const map: Record<string, Task> = {};
      for (const t of list) map[t.id] = t;
      setTasks(map);
    });
    window.api.tokenStatus().then(setToken);
    window.api.getConfig().then(setConfig);
    const off = window.api.onEvent(({ name, data }) => {
      if (name === 'task:updated') upsert(data as Task);
      else if (name === 'token:updated') setToken(data as TokenStatus);
      else if (name === 'task:deleted') {
        setTasks((prev) => {
          const n = { ...prev };
          delete n[data.taskId];
          return n;
        });
        setSelected((cur) => (cur === data.taskId ? null : cur));
      }
    });
    return off;
  }, []);

  const create = async () => {
    if (!requestText.trim() || !hostGitDir.trim()) return;
    const id = await window.api.createTask({
      title: title || 'Untitled',
      requestText,
      baseBranch,
      hostGitDir,
      contextDirs,
      model: model || undefined,
      effort: effort || undefined,
      docker,
    });
    setTitle('');
    setRequestText('');
    setContextDirs([]);
    setCtxDraft('');
    setDocker(true);
    setSelected(id);
  };

  const addCtx = () => {
    const d = ctxDraft.trim();
    if (d && !contextDirs.includes(d)) setContextDirs((c) => [...c, d]);
    setCtxDraft('');
  };

  const list = Object.values(tasks).sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0));
  const tokenOk = token?.present && token.validPrefix;
  const current = selected && selected !== NEW ? tasks[selected] : null;

  return (
    <div className="layout">
      <aside className="sidebar" style={{ width: sidebarW, flexBasis: sidebarW }}>
        <div className="side-head">
          <span className="brand">Adoption Agent</span>
          <button className="token-btn" onClick={() => setShowToken(true)}>
            {tokenOk ? '🔑' : '⚠'}
          </button>
        </div>

        <button className="new-btn" onClick={() => setSelected(NEW)}>
          + New request
        </button>

        <ul className="task-list">
          {list.length === 0 && <li className="empty">No tasks yet.</li>}
          {list.map((t) => (
            <li
              key={t.id}
              className={`task-item ${selected === t.id ? 'active' : ''}`}
              onClick={() => setSelected(t.id)}
            >
              <div className="ti-row1">
                <span className="dot" style={{ background: LIFECYCLE_COLORS[t.lifecycle] ?? '#888' }} />
                <span className="ti-title">{t.title}</span>
                <span className="ti-date">{fmtWhen(t.updated_at)}</span>
              </div>
              <div className="ti-row2">
                <span className="ti-state">
                  {t.run_state === 'running' && <span className="spinner">●</span>} {stateLabel(t)}
                </span>
                {t.progress && <span className="ti-progress">{t.progress}</span>}
              </div>
            </li>
          ))}
        </ul>
      </aside>

      <div className="resizer" onMouseDown={startResize} title="Drag to resize" />

      <main className="detail">
        {!tokenOk && (
          <div className="banner" onClick={() => setShowToken(true)}>
            No valid Claude token — tasks can’t run. Click to set one.
          </div>
        )}

        {selected === NEW && (
          <div className="new-request">
            <h2>New request</h2>
            <div className="grid">
              <input placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
              <input
                placeholder="Base branch"
                value={baseBranch}
                onChange={(e) => setBaseBranch(e.target.value)}
              />
            </div>
            <input
              placeholder="Host repo path (e.g. /home/you/proj or /home/you/proj/.git)"
              value={hostGitDir}
              onChange={(e) => setHostGitDir(e.target.value)}
            />
            <textarea
              placeholder="Describe the feature to implement…"
              value={requestText}
              rows={4}
              onChange={(e) => setRequestText(e.target.value)}
            />

            <label className="field-label">Extra context directories (read-only)</label>
            {contextDirs.map((d) => (
              <div className="ctx-row" key={d}>
                <code>{d}</code>
                <button onClick={() => setContextDirs((c) => c.filter((x) => x !== d))}>✕</button>
              </div>
            ))}
            <div className="ctx-add">
              <input
                placeholder="/path/to/reference/dir"
                value={ctxDraft}
                onChange={(e) => setCtxDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addCtx()}
              />
              <button onClick={addCtx} disabled={!ctxDraft.trim()}>
                Add
              </button>
            </div>

            <div className="grid">
              <label className="field">
                <span>Model</span>
                <select value={model} onChange={(e) => setModel(e.target.value)}>
                  <option value="">default{config?.defaultModel ? ` (${config.defaultModel})` : ''}</option>
                  {config?.models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Effort</span>
                <select value={effort} onChange={(e) => setEffort(e.target.value)}>
                  <option value="">default</option>
                  {config?.efforts.map((e2) => (
                    <option key={e2} value={e2}>
                      {e2}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="checkbox">
              <input type="checkbox" checked={docker} onChange={(e) => setDocker(e.target.checked)} />
              <span>Enable Docker (for projects that build/run via docker or docker compose)</span>
            </label>

            <button className="primary" onClick={create}>
              Create task
            </button>
          </div>
        )}

        {current && <TaskDetail task={current} />}

        {!selected && <div className="placeholder">Select a task, or create a new request.</div>}
      </main>

      {showToken && <TokenSettings onClose={() => setShowToken(false)} />}
    </div>
  );
}
