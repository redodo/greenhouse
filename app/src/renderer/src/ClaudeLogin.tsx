import React, { useEffect, useState } from 'react';
import type { Account } from './env';

// The Configuration modal's first section ("Claude login", see
// ConfigSettings.tsx): manage one or more subscription credentials, of two kinds.
// A 'setup-token' account (the default) is a labelled `claude setup-token` —
// inference-only, but the only kind a task can actually run under (see
// orchestrator's tokenForTask). Adding one uses the hybrid flow — "Get token"
// spawns `claude setup-token` (auto-opens the browser, scrapes the token); if
// that can't read the token, the paste field is the fallback. A task picks
// which setup-token account to run under at creation time (see
// NewRequestWindow). A 'login' account (from "Sign in for real usage data"
// below) is a full `claude auth login` — carries `user:profile`, so the usage
// widget (UsageBars.tsx) can show real numbers instead of claude-usage.ts's
// SCOPE_ERROR message, but is never offered to a task (its broader-than-
// inference scope has no business inside a sandboxed container).
// Both kinds can be renamed here, and one setup-token account is the default a
// request runs under when it picks none (accounts.ts's defaultAccountId).
export default function ClaudeLogin(): React.ReactElement {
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

  const [codexPhase, setCodexPhase] = useState<string>('idle');
  const [codexUrl, setCodexUrl] = useState<string>('');
  const [codexCode, setCodexCode] = useState<string>('');
  const [codexNote, setCodexNote] = useState<string>('');
  const [codexLabel, setCodexLabel] = useState<string>('');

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
      } else if (name === 'codex-login:setup') {
        setCodexPhase(data.phase);
        if (data.phase === 'url') {
          setCodexUrl(data.url);
          setCodexCode(data.code);
        }
        if (data.phase === 'failed') setCodexNote(data.error || 'sign-in failed');
        if (data.phase === 'done') {
          setCodexNote('Signed in to Codex.');
          setCodexLabel('');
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

  const signInCodex = async () => {
    setCodexNote('');
    setCodexUrl('');
    setCodexCode('');
    setCodexPhase('started');
    const r = await window.api.beginCodexLogin(codexLabel.trim() || undefined);
    if (!r.started) setCodexNote(r.reason || 'could not start');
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

  return (
    <>
      <label className="field-label">Accounts</label>
      <div className="account-list">
        {accounts.length === 0 ? (
          <span className="warn">⚠ no accounts configured — add one below</span>
        ) : (
          accounts.map((a) => (
            <AccountRow key={a.id} account={a} onRemove={() => remove(a.id)} />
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

      <h3 className="account-add-head">Sign in to Codex</h3>
      <p className="hint">
        Uses an OpenAI Codex (ChatGPT) subscription. A request run under a Codex account is
        worked by the Codex CLI instead of Claude Code. <b>Sign in</b> runs{' '}
        <code>codex login</code> and shows a link and a one-time code to enter in your browser.
      </p>

      <input
        className="account-label"
        placeholder="Account name (e.g. Codex)"
        value={codexLabel}
        onChange={(e) => setCodexLabel(e.target.value)}
      />

      <button className="primary" onClick={signInCodex} disabled={codexPhase === 'started'}>
        {codexPhase === 'started' ? 'Waiting for browser sign-in…' : 'Sign in to Codex'}
      </button>

      {codexUrl && (
        <p className="hint">
          Open{' '}
          <a href={codexUrl} target="_blank" rel="noreferrer">
            {codexUrl}
          </a>{' '}
          and enter the code <code>{codexCode}</code>.
        </p>
      )}

      {codexNote && <p className={codexPhase === 'failed' ? 'note err' : 'note'}>{codexNote}</p>}
    </>
  );
}

const ago = (savedAt?: number) =>
  savedAt ? `${Math.round((Date.now() - savedAt) / 60000)} min ago` : '';

// One configured account: its kind and freshness, and the three things that can
// be done to it — rename (either kind), make it the default requests run under
// (setup-token accounts only, since a 'login' one can't run a task at all), and
// remove. Renaming is inline: the label becomes an input, Enter/blur saves,
// Escape puts it back.
function AccountRow({
  account: a,
  onRemove,
}: {
  account: Account;
  onRemove: () => void;
}): React.ReactElement {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(a.label);

  const startEdit = () => {
    setDraft(a.label);
    setEditing(true);
  };

  const save = async () => {
    if (!editing) return; // blur after Escape, or after Enter already saved
    setEditing(false);
    const next = draft.trim();
    if (next && next !== a.label) await window.api.renameAccount(a.id, next);
  };

  return (
    <div className="account-row">
      {editing ? (
        <input
          className="account-rename"
          autoFocus
          aria-label={`Rename ${a.label}`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') save();
            else if (e.key === 'Escape') setEditing(false);
          }}
        />
      ) : a.type === 'login' ? (
        <span className="ok">
          ✓ <b>{a.label}</b> (full login, saved {ago(a.savedAt)})
        </span>
      ) : a.type === 'codex' ? (
        <span className="ok">
          ✓ <b>{a.label}</b> (Codex{a.planType ? ` ${a.planType}` : ''}, saved {ago(a.savedAt)})
        </span>
      ) : (
        <span className={a.validPrefix ? 'ok' : 'warn'}>
          {a.validPrefix ? '✓' : '⚠'} <b>{a.label}</b> ({a.prefix}…, saved {ago(a.savedAt)})
        </span>
      )}
      <div className="account-row-actions">
        {a.type !== 'login' &&
          (a.isDefault ? (
            <span className="account-default" title="Requests that don’t pick an account use this one">
              default
            </span>
          ) : (
            <button
              className="account-make-default"
              title="Use this account for requests that don’t pick one"
              onClick={() => window.api.setDefaultAccount(a.id)}
            >
              Make default
            </button>
          ))}
        <button title="Rename account" onClick={startEdit}>
          ✎
        </button>
        <button title="Remove account" onClick={onRemove}>
          ✕
        </button>
      </div>
    </div>
  );
}
