import React, { useCallback, useEffect, useState } from 'react';
import { AlertIcon, IntegratedIcon, LogoIcon, MissingIcon, PlusIcon } from './icons';
import type { Prerequisite } from './env';

// What a fresh install opens on, in place of the requests sidebar and the empty
// detail pane. Before this, a machine with no projects still got the whole
// two-pane frame: a sidebar headed "Requests" listing nothing (requests belong
// to a project, and there was none), its tab strip, and a one-line "Create a
// project to get started." in the pane beside it.
//
// Three things instead, in the order someone new needs them: the app says what
// it is, then whether this machine can actually run it (orchestrator/src/
// prerequisites.ts probes the host tools), then the one action there is to take.
// Deliberately light — the intent is to add to it as there is something worth
// adding, not to build a setup wizard.

// The sign-in row is the app's own state rather than a host tool, so it is
// assembled here from the token status App already holds and appended to what
// the orchestrator probed.
function tokenRow(tokenOk: boolean): Prerequisite {
  return {
    id: 'token',
    label: 'Agent sign-in',
    required: true,
    state: tokenOk ? 'ok' : 'unconfigured',
    detail: tokenOk ? 'signed in' : 'no account',
    hint: tokenOk
      ? 'The account requests run under.'
      : 'Requests can’t run yet: add a Claude or Codex account under Configuration → Accounts.',
  };
}

function StateIcon({ state, required }: { state: Prerequisite['state']; required: boolean }): React.ReactElement {
  if (state === 'ok') return <IntegratedIcon className="prereq-icon ok" />;
  if (state === 'unconfigured') return <AlertIcon className="prereq-icon warn" />;
  // A missing optional tool costs one feature, so it reads as neutral rather
  // than as something broken; a missing required one is why nothing will work.
  return <MissingIcon className={`prereq-icon ${required ? 'bad' : 'off'}`} />;
}

function PrereqRow({ item, onClick }: { item: Prerequisite; onClick?: () => void }): React.ReactElement {
  // The hint is what to do about it, so it only earns its line when there is
  // something to do; a row that is fine shows its version and nothing else.
  const body = (
    <>
      <StateIcon state={item.state} required={item.required} />
      <span className="prereq-label">{item.label}</span>
      <span className="prereq-detail">{item.detail}</span>
      {item.state !== 'ok' && <span className="prereq-hint">{item.hint}</span>}
    </>
  );
  return onClick ? (
    <li className={`prereq-row prereq-${item.state}`}>
      <button className="prereq-action" onClick={onClick}>
        {body}
      </button>
    </li>
  ) : (
    <li className={`prereq-row prereq-${item.state}`} title={item.hint}>
      {body}
    </li>
  );
}

export default function WelcomeScreen({
  tokenOk,
  onAddProject,
  onOpenConfig,
}: {
  tokenOk: boolean;
  onAddProject: () => void;
  onOpenConfig: () => void;
}): React.ReactElement {
  const [tools, setTools] = useState<Prerequisite[] | null>(null);
  const [checking, setChecking] = useState(true);

  const check = useCallback(() => {
    setChecking(true);
    // `gh auth status` validates its token against the API, so this is a probe
    // that can take a moment rather than one that answers instantly.
    window.api
      .prerequisites()
      .then((list) => setTools(list ?? []))
      .catch(() => setTools([]))
      .finally(() => setChecking(false));
  }, []);

  useEffect(check, [check]);

  const rows = [...(tools ?? []), tokenRow(tokenOk)];

  return (
    <div className="welcome">
      <div className="welcome-inner">
        <div className="welcome-mark">
          <LogoIcon />
        </div>
        <h1 className="welcome-title">Welcome to Greenhouse</h1>
        <p className="welcome-sub">
          File a request, a sandboxed agent works on it in its own clone of your repository, and you
          review what comes back.
        </p>

        <div className="prereq-head">
          <span>On this machine</span>
          <button className="prereq-recheck" onClick={check} disabled={checking}>
            {checking ? 'Checking…' : 'Re-check'}
          </button>
        </div>
        <ul className="prereq-list">
          {tools === null ? (
            <li className="prereq-row prereq-pending">Checking what’s installed…</li>
          ) : (
            rows.map((item) => (
              <PrereqRow
                key={item.id}
                item={item}
                onClick={item.id === 'token' && !tokenOk ? onOpenConfig : undefined}
              />
            ))
          )}
        </ul>

        <button className="welcome-add" onClick={onAddProject}>
          <PlusIcon size={16} />
          Add your first project
        </button>
      </div>
    </div>
  );
}
