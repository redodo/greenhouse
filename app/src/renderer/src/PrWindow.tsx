import React, { useEffect, useState } from 'react';
import type { Project } from './env';
import PrDetail from './PrDetail';
import ServerCrashBanner from './ServerCrashBanner';
import ErrorBoundary from './ErrorBoundary';

// Standalone popout window showing a single GitHub pull request (no sidebar) —
// opened via ctrl/⌘-click or middle-click on a row of the PRs list, the same
// gesture a request row has (RequestWindow.tsx). Read-only like the page it comes
// from, so unlike a request there is nothing to subscribe to: the PR's own data is
// fetched by ReviewView underneath, and the project row is only needed for its id
// and GitHub remote.
export default function PrWindow({ projectId, number }: { projectId: string; number: number }): React.ReactElement {
  const [project, setProject] = useState<Project | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    window.api
      .getProject(projectId)
      .then((p) => (p ? setProject(p) : setMissing(true)))
      .catch(() => setMissing(true));
  }, [projectId]);

  useEffect(() => {
    document.title = `#${number}${project ? ` · ${project.name}` : ''}`;
  }, [number, project?.name]);

  // Ctrl/⌘-W closes this popout window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'w') {
        e.preventDefault();
        window.close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <main className="detail popout-window">
      <ServerCrashBanner />
      {/* A popout has no sidebar to fall back on, but the boundary still beats a
          blank window: it names what threw and offers the reload. */}
      <ErrorBoundary label="pull request" resetKey={`${projectId}:${number}`}>
        {project ? (
          <PrDetail project={project} number={number} standalone />
        ) : (
          <div className="placeholder">{missing ? 'That project no longer exists.' : 'Loading…'}</div>
        )}
      </ErrorBoundary>
    </main>
  );
}
