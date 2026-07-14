import React, { useEffect, useState } from 'react';
import type { Account } from './env';

// Claude accounts: manage one or more subscription tokens. Each account is a
// labelled `claude setup-token`. Adding uses the hybrid flow — "Get token"
// spawns `claude setup-token` (auto-opens the browser, scrapes the token); if
// that can't read the token, the paste field is the fallback. A task picks
// which account to run under at creation time (see NewRequestWindow).
export default function TokenSettings({ onClose }: { onClose: () => void }): React.ReactElement {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [phase, setPhase] = useState<string>('idle'); // idle|started|url|done|failed
  const [url, setUrl] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [label, setLabel] = useState<string>('');
  const [paste, setPaste] = useState<string>('');

  const refresh = () => window.api.listAccounts().then(setAccounts);

  useEffect(() => {
    refresh();
    return window.api.onEvent(({ name, data }) => {
      if (name === 'token:setup') {
        setPhase(data.phase);
        if (data.phase === 'url') setUrl(data.url);
        if (data.phase === 'failed') setNote(data.error || 'setup failed');
        if (data.phase === 'done') {
          setNote('Account added.');
          setLabel('');
        }
      } else if (name === 'accounts:updated') {
        setAccounts(data as Account[]);
      }
    });
  }, []);

  const getToken = async () => {
    setNote('');
    setUrl('');
    setPhase('started');
    const r = await window.api.beginTokenSetup(label.trim() || undefined);
    if (!r.started) setNote(r.reason || 'could not start');
  };

  const savePaste = async () => {
    try {
      await window.api.addAccount(label.trim(), paste);
      setPaste('');
      setLabel('');
      setNote('Account added.');
      setPhase('done');
    } catch (e: any) {
      setNote(e?.message || String(e));
    }
  };

  const remove = async (id: string) => {
    await window.api.removeAccount(id);
  };

  const ago = (savedAt?: number) =>
    savedAt ? `${Math.round((Date.now() - savedAt) / 60000)} min ago` : '';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Claude accounts</h2>
          <button onClick={onClose}>✕</button>
        </div>

        <div className="account-list">
          {accounts.length === 0 ? (
            <span className="warn">⚠ no accounts configured — add one below</span>
          ) : (
            accounts.map((a) => (
              <div className="account-row" key={a.id}>
                <span className={a.validPrefix ? 'ok' : 'warn'}>
                  {a.validPrefix ? '✓' : '⚠'} <b>{a.label}</b> ({a.prefix}…, saved {ago(a.savedAt)})
                </span>
                <button title="Remove account" onClick={() => remove(a.id)}>
                  ✕
                </button>
              </div>
            ))
          )}
        </div>

        <h3 className="account-add-head">Add an account</h3>
        <p className="hint">
          Uses a Claude subscription. Give it a name, then click <b>Get token</b> to run
          <code>claude setup-token</code> — it opens your browser to log in (use the
          account you want), then saves the token automatically.
        </p>

        <input
          className="account-label"
          placeholder="Account name (e.g. Work, Personal)"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />

        <button className="primary" onClick={getToken} disabled={phase === 'started'}>
          {phase === 'started' ? 'Waiting for browser login…' : 'Get token'}
        </button>

        {url && (
          <p className="hint">
            If the browser didn’t open:{' '}
            <a href={url} target="_blank" rel="noreferrer">
              open login link
            </a>
          </p>
        )}

        <details className="paste">
          <summary>Paste a token manually</summary>
          <p className="hint">
            Run <code>claude setup-token</code> yourself and paste the
            <code>sk-ant-oat01-…</code> value here (it uses the account name above).
          </p>
          <textarea
            rows={3}
            placeholder="sk-ant-oat01-…"
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <button onClick={savePaste} disabled={!paste.trim()}>
            Save pasted token
          </button>
        </details>

        {note && <p className={phase === 'failed' ? 'note err' : 'note'}>{note}</p>}
      </div>
    </div>
  );
}
