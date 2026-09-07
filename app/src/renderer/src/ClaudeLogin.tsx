import React, { useEffect, useState } from 'react';
import type { Account } from './env';

// Configuration → Accounts: one Claude login for requests and usage, plus
// Codex subscriptions. Legacy setup tokens remain listed only for removal.
export default function ClaudeLogin(): React.ReactElement {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loginPhase, setLoginPhase] = useState<string>('idle');
  const [loginUrl, setLoginUrl] = useState<string>('');
  const [loginNote, setLoginNote] = useState<string>('');
  const [loginLabel, setLoginLabel] = useState<string>('');

  const [codexPhase, setCodexPhase] = useState<string>('idle');
  const [codexUrl, setCodexUrl] = useState<string>('');
  const [codexNote, setCodexNote] = useState<string>('');
  const [codexLabel, setCodexLabel] = useState<string>('');

  const refresh = () => window.api.listAccounts().then(setAccounts);

  useEffect(() => {
    refresh();
    return window.api.onEvent(({ name, data }) => {
      if (name === 'login:setup') {
        setLoginPhase(data.phase);
        if (data.phase === 'url') setLoginUrl(data.url);
        if (data.phase === 'failed') setLoginNote(data.error || 'login failed');
        if (data.phase === 'done') {
          setLoginNote('Signed in.');
          setLoginLabel('');
        }
      } else if (name === 'codex-login:setup') {
        setCodexPhase(data.phase);
        if (data.phase === 'url') setCodexUrl(data.url);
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

  const signIn = async () => {
    setLoginNote('');
    setLoginUrl('');
    setLoginPhase('started');
    try {
      const r = await window.api.beginLogin(loginLabel.trim() || undefined);
      if (!r.started) {
        setLoginPhase('failed');
        setLoginNote(r.reason || 'could not start');
      }
    } catch (e) {
      setLoginPhase('failed');
      setLoginNote(e instanceof Error ? e.message : String(e));
    }
  };

  const signInCodex = async () => {
    setCodexNote('');
    setCodexUrl('');
    setCodexPhase('started');
    const r = await window.api.beginCodexLogin(codexLabel.trim() || undefined);
    if (!r.started) setCodexNote(r.reason || 'could not start');
  };

  const remove = async (id: string) => {
    await window.api.removeAccount(id);
  };

  return (
    <>
      <label className="field-label">Accounts</label>
      <div className="account-list">
        {accounts.length === 0 ? (
          <span className="warn">⚠ no accounts configured, add one below</span>
        ) : (
          accounts.map((a) => (
            <AccountRow key={a.id} account={a} onRemove={() => remove(a.id)} />
          ))
        )}
      </div>

      <h3 className="account-add-head">Sign in to Claude</h3>
      <p className="hint">
        Use one Claude subscription login to run requests and view usage limits.
        Give it a name, then sign in through your browser.
      </p>

      <input
        className="account-label"
        placeholder="Account name (e.g. Work, Personal)"
        value={loginLabel}
        onChange={(e) => setLoginLabel(e.target.value)}
      />

      <button className="primary" onClick={signIn} disabled={loginPhase === 'started' || loginPhase === 'url'}>
        {loginPhase === 'started' || loginPhase === 'url' ? 'Waiting for browser login…' : 'Sign in'}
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
        <code>codex login</code>, which opens its sign-in page in your browser.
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
          If the browser didn’t open:{' '}
          <a href={codexUrl} target="_blank" rel="noreferrer">
            open login link
          </a>
        </p>
      )}

      {codexNote && <p className={codexPhase === 'failed' ? 'note err' : 'note'}>{codexNote}</p>}
    </>
  );
}

const ago = (savedAt?: number) =>
  savedAt ? `${Math.round((Date.now() - savedAt) / 60000)} min ago` : '';

// Rename or remove an account, or choose the default supported login.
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
          ✓ <b>{a.label}</b> (Claude, saved {ago(a.savedAt)})
        </span>
      ) : a.type === 'codex' ? (
        <span className="ok">
          ✓ <b>{a.label}</b> (Codex{a.planType ? ` ${a.planType}` : ''}, saved {ago(a.savedAt)})
        </span>
      ) : (
        <span className="warn">
          ⚠ <b>{a.label}</b> (setup token unsupported, sign in again)
        </span>
      )}
      <div className="account-row-actions">
        {(a.type === 'login' || a.type === 'codex') &&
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
