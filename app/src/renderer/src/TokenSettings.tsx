import React, { useEffect, useState } from 'react';
import type { TokenStatus } from './env';

// Token settings: the hybrid flow. "Get token" spawns `claude setup-token`
// (auto-opens the browser, scrapes the token); if that can't read the token,
// the paste field is the fallback.
export default function TokenSettings({ onClose }: { onClose: () => void }): React.ReactElement {
  const [status, setStatus] = useState<TokenStatus | null>(null);
  const [phase, setPhase] = useState<string>('idle'); // idle|started|url|done|failed
  const [url, setUrl] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [paste, setPaste] = useState<string>('');

  const refresh = () => window.api.tokenStatus().then(setStatus);

  useEffect(() => {
    refresh();
    return window.api.onEvent(({ name, data }) => {
      if (name === 'token:setup') {
        setPhase(data.phase);
        if (data.phase === 'url') setUrl(data.url);
        if (data.phase === 'failed') setNote(data.error || 'setup failed');
        if (data.phase === 'done') {
          setNote('Token saved.');
          setStatus(data.status);
        }
      } else if (name === 'token:updated') {
        setStatus(data);
      }
    });
  }, []);

  const getToken = async () => {
    setNote('');
    setUrl('');
    setPhase('started');
    const r = await window.api.beginTokenSetup();
    if (!r.started) setNote(r.reason || 'could not start');
  };

  const savePaste = async () => {
    try {
      const s = await window.api.saveToken(paste);
      setStatus(s);
      setPaste('');
      setNote('Token saved.');
      setPhase('done');
    } catch (e: any) {
      setNote(e?.message || String(e));
    }
  };

  const savedAgo = status?.savedAt
    ? `${Math.round((Date.now() - status.savedAt) / 60000)} min ago`
    : '';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Claude token</h2>
          <button onClick={onClose}>✕</button>
        </div>

        <div className="token-status">
          {status?.present ? (
            <span className={status.validPrefix ? 'ok' : 'warn'}>
              {status.validPrefix ? '✓' : '⚠'} token present ({status.prefix}…, saved {savedAgo})
            </span>
          ) : (
            <span className="warn">⚠ no token configured</span>
          )}
        </div>

        <p className="hint">
          Uses your Claude subscription. Click <b>Get token</b> to run
          <code>claude setup-token</code> — it opens your browser to log in
          (use your migrated account), then saves the token automatically.
        </p>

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
            <code>sk-ant-oat01-…</code> value here.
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
