import React, { useEffect, useState } from 'react';
import PathAutocomplete from './PathAutocomplete';

// In-app modal for adding a project (nav rail's "+" button). Projects are
// deliberately minimal for now — a name and an existing repository; the
// "create a fresh repo" variant Discord's server-add flow has isn't built yet.
export default function NewProjectModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (projectId: string) => void;
}): React.ReactElement {
  const [name, setName] = useState('');
  const [hostGitDir, setHostGitDir] = useState('');
  const [pathTouched, setPathTouched] = useState(false);
  const [repoCheck, setRepoCheck] = useState<{ valid: boolean; error?: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Prefill from the Configuration modal's default base directory, same as the
  // old new-request form did for its (now-removed) host-repo-path field.
  useEffect(() => {
    window.api.getConfig().then((c) => setHostGitDir((v) => v || c.settings.baseDir || ''));
  }, []);

  // Validate the host path resolves to a git repo as the user types (debounced,
  // same as the old new-request form's repo field). Skipped until the user
  // actually edits the field so the config-prefilled default doesn't flash a
  // check the instant the modal opens.
  useEffect(() => {
    if (!pathTouched) return;
    if (!hostGitDir.trim()) {
      setRepoCheck(null);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      window.api.checkHostRepo(hostGitDir).then((r) => {
        if (!cancelled) setRepoCheck(r);
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [hostGitDir, pathTouched]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const canCreate = name.trim() && hostGitDir.trim() && repoCheck?.valid !== false;

  const create = async () => {
    if (!canCreate || creating) return;
    setCreating(true);
    setError(null);
    try {
      // Always re-validate right before creating, even if the user never
      // touched the field or an earlier check is stale.
      const check = await window.api.checkHostRepo(hostGitDir);
      setRepoCheck(check);
      if (!check.valid) return;
      const project = await window.api.createProject({ name: name.trim(), hostGitDir });
      onCreated(project.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>New project</h2>
          <button onClick={onClose}>✕</button>
        </div>

        <label className="field-label">Name</label>
        <input
          autoFocus
          placeholder="e.g. Orchard"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />

        <label className="field-label">Host repo path</label>
        <PathAutocomplete
          value={hostGitDir}
          onChange={(v) => {
            setPathTouched(true);
            setHostGitDir(v);
          }}
          placeholder="Host repo path (e.g. /home/you/proj)"
        />
        {repoCheck && (
          <div className={`repo-check ${repoCheck.valid ? 'ok' : 'bad'}`}>
            {repoCheck.valid ? '✓ git repository' : `✕ ${repoCheck.error || 'not a git repository'}`}
          </div>
        )}
        {error && <div className="repo-check bad">✕ {error}</div>}

        <div className="compose-actions">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={create} disabled={creating || !canCreate}>
            {creating ? 'Creating…' : 'Create project'}
          </button>
        </div>
      </div>
    </div>
  );
}
