import React, { useEffect, useState } from 'react';
import type { Task, TokenStatus } from './env';
import TokenSettings from './TokenSettings';
import TaskDetail from './TaskDetail';
import { LIFECYCLE_COLORS } from './lifecycle';

const NEW = '__new__';

export default function App(): React.ReactElement {
  const [tasks, setTasks] = useState<Record<string, Task>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [token, setToken] = useState<TokenStatus | null>(null);

  // new-request form
  const [title, setTitle] = useState('');
  const [requestText, setRequestText] = useState('');
  const [baseBranch, setBaseBranch] = useState('main');
  const [hostGitDir, setHostGitDir] = useState('');

  const upsert = (t: Task) => setTasks((prev) => ({ ...prev, [t.id]: t }));

  useEffect(() => {
    window.api.listTasks().then((list) => {
      const map: Record<string, Task> = {};
      for (const t of list) map[t.id] = t;
      setTasks(map);
    });
    window.api.tokenStatus().then(setToken);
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
    });
    setTitle('');
    setRequestText('');
    setSelected(id);
  };

  const list = Object.values(tasks).sort((a, b) => (a.id < b.id ? 1 : -1));
  const tokenOk = token?.present && token.validPrefix;
  const current = selected && selected !== NEW ? tasks[selected] : null;

  return (
    <div className="layout">
      <aside className="sidebar">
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
              <span className="dot" style={{ background: LIFECYCLE_COLORS[t.lifecycle] ?? '#888' }} />
              <span className="ti-title">{t.title}</span>
              <span className="ti-state">
                {t.run_state === 'running' ? '●' : t.lifecycle.replace('_', ' ').toLowerCase()}
              </span>
            </li>
          ))}
        </ul>
      </aside>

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
              placeholder="Host repo .git path (e.g. /home/you/proj/.git)"
              value={hostGitDir}
              onChange={(e) => setHostGitDir(e.target.value)}
            />
            <textarea
              placeholder="Describe the feature to implement…"
              value={requestText}
              rows={4}
              onChange={(e) => setRequestText(e.target.value)}
            />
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
