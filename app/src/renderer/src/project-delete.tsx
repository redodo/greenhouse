import React from 'react';
import type { Project } from './env';
import ConfirmDialog from './confirm-dialog';

// "Delete <project>?", asked the same way wherever it is asked: from the Danger
// zone in ProjectSettingsModal, and from right-clicking the project in the nav
// rail. The sentence *is* the question — which of Greenhouse's own records go,
// and the promise that the repository on disk is left alone — so it lives in one
// place rather than in two copies free to drift into promising different things.
//
// The state around it stays with each caller: the settings modal reports a
// failed delete in its own body and animates this out by hand, while the rail's
// menu has no surface behind it and so shows the error in here.
export default function ProjectDeleteConfirm({
  project,
  requestCount,
  busy = false,
  closing = false,
  error,
  onConfirm,
  onCancel,
}: {
  project: Project;
  /** How many requests go with it — named outright, so the cost is on screen. */
  requestCount: number;
  busy?: boolean;
  closing?: boolean;
  /** Shown inside the dialog, for a caller with nothing behind it to say so. */
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}): React.ReactElement {
  return (
    <ConfirmDialog
      closing={closing}
      title={`Delete “${project.name}”?`}
      confirmLabel="Delete project"
      busy={busy}
      busyLabel="Deleting…"
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p>
        This permanently removes this project from Greenhouse
        {requestCount > 0 &&
          (requestCount === 1
            ? ', including its 1 request, container, workspace clone, and review comments'
            : `, including all ${requestCount} of its requests, their containers, workspace clones, and review comments`)}
        . The repository at <code>{project.host_gitdir}</code> and every file in it are not
        touched. This cannot be undone.
      </p>
      {error && <p className="repo-check bad">✕ {error}</p>}
    </ConfirmDialog>
  );
}
