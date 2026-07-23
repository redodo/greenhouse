import React, { useEffect, useState } from 'react';
import type { Account } from './env';

// Claude accounts: manage one or more subscription credentials, of two kinds.
// A 'setup-token' account (the default) is a labelled `claude setup-token` —
// inference-only, but the only kind a task can actually run under (see
// orchestrator's tokenForTask). Adding one uses the hybrid flow — "Get token"
// spawns `claude setup-token` (auto-opens the browser, scrapes the token); if
// that can't read the token, the paste field is the fallback. A task picks
// which setup-token account to run under at creation time (see
// NewRequestWindow). A 'login' account (from "Sign in for real usage data"
// below) is a full `claude auth login` — carries `user:profile`, so the usage
// widget (UsageBars.tsx) can show real numbers instead of usage.js's
// SCOPE_ERROR message, but is never offered to a task (its broader-than-
// inference scope has no business inside a sandboxed container).
export default function TokenSettings({ onClose }: { onClose: () => void }): React.ReactElement {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [phase, setPhase] = useState<string>('idle'); // idle|started|url|done|failed
  const [url, setUrl] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [label, setLabel] = useState<string>('');
  const [paste, setPaste] = useState<string>('');

  const [loginPhase, setLoginPhase] = useState<string>('idle');
  const [loginUrl, setLoginUrl] = useState<string>('');
  const [loginNote, setLoginNote] = useState<string>('');
  const [loginLabel, setLoginLabel] = useState<string>('');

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
      } else if (name === 'login:setup') {
        setLoginPhase(data.phase);
        if (data.phase === 'url') setLoginUrl(data.url);
        if (data.phase === 'failed') setLoginNote(data.error || 'login failed');
        if (data.phase === 'done') {
          setLoginNote('Signed in.');
          setLoginLabel('');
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

  const signIn = async () => {
    setLoginNote('');
    setLoginUrl('');
    setLoginPhase('started');
    const r = await window.api.beginLogin(loginLabel.trim() || undefined);
    if (!r.started) setLoginNote(r.reason || 'could not start');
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
                {a.type === 'login' ? (
                  <span className="ok">
                    ✓ <b>{a.label}</b> (full login, saved {ago(a.savedAt)})
                  </span>
                ) : (
                  <span className={a.validPrefix ? 'ok' : 'warn'}>
                    {a.validPrefix ? '✓' : '⚠'} <b>{a.label}</b> ({a.prefix}…, saved {ago(a.savedAt)})
                  </span>
                )}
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

        <h3 className="account-add-head">Sign in for real usage data</h3>
        <p className="hint">
          A setup-token can&apos;t show real usage numbers (it lacks the scope the usage
          endpoint requires). Signing in with <code>claude auth login</code> adds a second
          kind of account just for that — it&apos;s never used to run tasks, only to fetch
          your usage limits.
        </p>

        <input
          className="account-label"
          placeholder="Account name (e.g. Work, Personal)"
          value={loginLabel}
          onChange={(e) => setLoginLabel(e.target.value)}
        />

        <button className="primary" onClick={signIn} disabled={loginPhase === 'started'}>
          {loginPhase === 'started' ? 'Waiting for browser login…' : 'Sign in'}
        </button>

        {loginUrl && (
          <p className="hint">
            If the browser didn’t open:{' '}
            <a href={loginUrl} target="_blank" rel="noreferrer">
              open login link
            </a>
          </p>
        )}

        {loginNote && <p className={loginPhase === 'failed' ? 'note err' : 'note'}>{loginNote}</p>}
      </div>
    </div>
  );
}
