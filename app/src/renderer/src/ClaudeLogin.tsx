import React, { useEffect, useState } from 'react';
import type { Account, AccountUsage } from './env';
import { isLoginExpired } from './accounts';

// Configuration → Accounts: one Claude login for requests and usage, plus
// Codex subscriptions. Every row can be signed in again, which re-authenticates
// that account rather than adding a second one beside it. That is the only
// repair for a refresh token the provider has stopped honouring, and it is what
// both the usage popover and a failed request tell the human to do. Legacy setup
// tokens are listed so they can be removed, or signed in again as a full login.

// One sign-in attempt. `accountId` names the account being re-authenticated, or
// is null for the form that adds a new one, so the progress, the fallback link
// and the outcome are rendered where the human started it. The orchestrator
// runs at most one login process per vendor, so one of these per vendor is all
// the state there is.
type Flow = { phase: string; url: string; note: string; accountId: string | null };
const IDLE: Flow = { phase: 'idle', url: '', note: '', accountId: null };
const inFlight = (f: Flow) => f.phase === 'started' || f.phase === 'url';

export default function ClaudeLogin(): React.ReactElement {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [usage, setUsage] = useState<AccountUsage[]>([]);
  const [claude, setClaude] = useState<Flow>(IDLE);
  const [codex, setCodex] = useState<Flow>(IDLE);
  const [claudeLabel, setClaudeLabel] = useState<string>('');
  const [codexLabel, setCodexLabel] = useState<string>('');

  useEffect(() => {
    window.api.listAccounts().then(setAccounts);
    // Usage polling is the only thing that exercises a stored refresh token, so
    // its per-account error is how this panel learns a login has expired.
    window.api.usageStatus().then((u) => setUsage(u || []));
    return window.api.onEvent(({ name, data }) => {
      if (name === 'login:setup') {
        advance(setClaude, data, 'Signed in.');
        if (data.phase === 'done') setClaudeLabel('');
      } else if (name === 'codex-login:setup') {
        advance(setCodex, data, 'Signed in to Codex.');
        if (data.phase === 'done') setCodexLabel('');
      } else if (name === 'accounts:updated') {
        setAccounts(data as Account[]);
      } else if (name === 'usage:updated') {
        setUsage(data as AccountUsage[]);
      }
    });
  }, []);

  // Start a sign-in and follow it: `accountId` re-authenticates that account,
  // null adds a new one under the label typed into the section's own field.
  const start = async (
    set: React.Dispatch<React.SetStateAction<Flow>>,
    begin: (label?: string) => Promise<{ started: boolean; reason?: string }>,
    label: string,
    accountId: string | null,
  ) => {
    set({ ...IDLE, phase: 'started', accountId });
    try {
      // A row keeps the label it already has; a typed one names a new account.
      const r = await begin(accountId ? undefined : label.trim() || undefined);
      if (!r.started) set((f) => ({ ...f, phase: 'failed', note: r.reason || 'could not start' }));
    } catch (e) {
      set((f) => ({ ...f, phase: 'failed', note: e instanceof Error ? e.message : String(e) }));
    }
  };

  const signIn = (accountId: string | null) =>
    start(setClaude, (l) => window.api.beginLogin(l, accountId ?? undefined), claudeLabel, accountId);

  const signInCodex = (accountId: string | null) =>
    start(setCodex, (l) => window.api.beginCodexLogin(l, accountId ?? undefined), codexLabel, accountId);

  const remove = async (id: string) => {
    await window.api.removeAccount(id);
  };

  const expired = new Set(
    usage.filter((u) => u.accountId && isLoginExpired(u.error)).map((u) => u.accountId),
  );

  return (
    <>
      <label className="field-label">Accounts</label>
      <div className="account-list">
        {accounts.length === 0 ? (
          <span className="warn">⚠ no accounts configured, add one below</span>
        ) : (
          accounts.map((a) => {
            const flow = a.type === 'codex' ? codex : claude;
            return (
              <AccountRow
                key={a.id}
                account={a}
                expired={expired.has(a.id)}
                flow={flow.accountId === a.id ? flow : null}
                busy={inFlight(flow)}
                onSignIn={() => (a.type === 'codex' ? signInCodex(a.id) : signIn(a.id))}
                onRemove={() => remove(a.id)}
              />
            );
          })
        )}
      </div>

      <h3 className="account-add-head">Add a Claude account</h3>
      <p className="hint">
        Use one Claude subscription login to run requests and view usage limits.
        Give it a name, then sign in through your browser. To replace the
        credentials of an account that is already listed, use its own{' '}
        <b>Sign in again</b> instead.
      </p>

      <input
        className="account-label"
        placeholder="Account name (e.g. Work, Personal)"
        value={claudeLabel}
        onChange={(e) => setClaudeLabel(e.target.value)}
      />

      <button className="primary" onClick={() => signIn(null)} disabled={inFlight(claude)}>
        {inFlight(claude) ? 'Waiting for browser login…' : 'Sign in'}
      </button>

      <FlowNote flow={claude} />

      <h3 className="account-add-head">Add a Codex account</h3>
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

      <button className="primary" onClick={() => signInCodex(null)} disabled={inFlight(codex)}>
        {inFlight(codex) ? 'Waiting for browser sign-in…' : 'Sign in to Codex'}
      </button>

      <FlowNote flow={codex} />
    </>
  );
}

// Fold one `login:setup` / `codex-login:setup` event into the vendor's flow. A
// finished re-sign-in ends its flow rather than reporting itself: the row it
// started from redraws from the updated account, which is the confirmation.
function advance(
  set: React.Dispatch<React.SetStateAction<Flow>>,
  data: { phase: string; url?: string; error?: string },
  done: string,
) {
  set((prev) => {
    if (data.phase === 'done') return prev.accountId ? IDLE : { ...IDLE, phase: 'done', note: done };
    return {
      ...prev,
      phase: data.phase,
      url: data.phase === 'url' ? data.url || '' : prev.url,
      note: data.phase === 'failed' ? data.error || 'sign-in failed' : prev.note,
    };
  });
}

// The browser link and the outcome of the section's own sign-in. A flow started
// from an account row reports itself on that row instead.
function FlowNote({ flow }: { flow: Flow }): React.ReactElement | null {
  if (flow.accountId) return null;
  return (
    <>
      {flow.url && (
        <p className="hint">
          If the browser didn’t open: <LoginLink url={flow.url} />
        </p>
      )}
      {flow.note && <p className={flow.phase === 'failed' ? 'note err' : 'note'}>{flow.note}</p>}
    </>
  );
}

function LoginLink({ url }: { url: string }): React.ReactElement {
  return (
    <a href={url} target="_blank" rel="noreferrer">
      open login link
    </a>
  );
}

const ago = (savedAt?: number) =>
  savedAt ? `${Math.round((Date.now() - savedAt) / 60000)} min ago` : '';

// Rename an account, remove it, sign it in again, or choose the default
// supported login. `flow` is the sign-in this row started, if one is running.
function AccountRow({
  account: a,
  expired,
  flow,
  busy,
  onSignIn,
  onRemove,
}: {
  account: Account;
  expired: boolean;
  flow: Flow | null;
  busy: boolean;
  onSignIn: () => void;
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

  // What the row says about the credential: which subscription it belongs to,
  // and either why it cannot be used or when it was saved.
  const cli = a.type === 'codex' ? 'Codex' : 'Claude';
  const vendor = a.type === 'codex' && a.planType ? `Codex ${a.planType}` : cli;
  const unusable = expired || a.type === 'setup-token';
  const detail =
    a.type === 'setup-token'
      ? 'setup token unsupported'
      : `${vendor}, ${expired ? 'login expired' : `saved ${ago(a.savedAt)}`}`;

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
      ) : flow && inFlight(flow) ? (
        <span className="account-progress">
          Waiting for browser…
          {flow.url && (
            <>
              {' '}
              (<LoginLink url={flow.url} />)
            </>
          )}
        </span>
      ) : flow && flow.phase === 'failed' ? (
        <span className="warn">
          ⚠ <b>{a.label}</b>: {flow.note}
        </span>
      ) : (
        <span className={unusable ? 'warn' : 'ok'}>
          {unusable ? '⚠' : '✓'} <b>{a.label}</b> ({detail})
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
        <button
          className={`account-signin${expired ? ' expired' : ''}`}
          title={`Sign in to ${cli} again and replace this account's credentials, keeping everything else about it`}
          disabled={busy}
          onClick={onSignIn}
        >
          Sign in again
        </button>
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
