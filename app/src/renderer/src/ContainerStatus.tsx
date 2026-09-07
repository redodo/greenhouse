import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AgentIcon, ContainersIcon, LiveRevisionIcon, LspIcon } from './icons';
import type { Project, RunningContainer } from './env';
import { ProjectGlyph, tintHue } from './project-icon';
import { useHoverBridge } from './hover-bridge';
import { useHoverTip } from './hover-tip';
import { agoText } from './time-ago';

// Status-bar widget at the right end of the bar: how many containers podman has
// up right now for this install, and, on hover, what each of them is. A row
// states three things left to right: what kind of container it is, which project
// it belongs to, and what it is working on (all three are podman labels the
// container was created with, see orchestrator/src/containers.ts). Same
// hover-popover shape as UsageBars and ClaudeCodeUpdate, so the three read as
// one family.
//
// A request between turns is `podman pause`d rather than stopped, so it is
// counted and listed here with its own "Paused" status: the point of the
// overview is what the machine is holding, and a frozen container still holds
// its memory and its clone.
//
// Polled rather than pushed. Nothing in the orchestrator watches podman's state,
// so there is no event to subscribe to, and a `podman ps` is one short-lived
// child process: POLL_MS while the window is visible, HOVER_POLL_MS while the
// list is actually being read, and nothing at all while the window is hidden.
const POLL_MS = 10_000;
const HOVER_POLL_MS = 3_000;

// Rows are ordered by kind, agents first, since those are the containers doing
// the work the human is waiting on. The icon at the head of each row states the
// kind, so the list needs no headings to be read by kind.
const KIND_ORDER = ['agent', 'lsp', 'live-revision', 'demo'] as const;

// The glyph and the words for each kind. The agent's is the robot head the
// conversation timeline already marks the agent's own steps with, and a live
// demo takes the Live Revision's play button because it is one: an archive of a
// revision, built and served the same way.
const KINDS: Record<RunningContainer['kind'], { icon: React.ComponentType; label: string }> = {
  agent: { icon: AgentIcon, label: 'Agent' },
  lsp: { icon: LspIcon, label: 'Language server' },
  'live-revision': { icon: LiveRevisionIcon, label: 'Live revision' },
  demo: { icon: LiveRevisionIcon, label: 'Live demo' },
};

// How long a container has been up, in the phrasing the neighbouring popovers
// already use for an age, rather than podman's own `Status` string, which is
// worded its way ('Up About a minute ago'). A paused one says so instead: its age
// would be the time since it was started, not since it was frozen. podman's own
// wording is still what the row's `title` holds.
function rowState(c: RunningContainer, nowMs: number): string {
  if (c.state === 'paused') return 'Paused';
  if (!c.startedAt) return c.status || c.state;
  const ago = agoText(c.startedAt * 1000, nowMs);
  // agoText's sub-minute phrasing is 'less than a minute ago', which is wider
  // than this column can spend on a container that just started: it is the row's
  // name that has to fit.
  return `Up ${ago === 'less than a minute ago' ? 'just now' : ago}`;
}

// One container. The two glyphs at the head of the row each name themselves on
// hover, since neither the robot head nor the project's disc says in words what
// it stands for. Both tips are placed to the left: the popover hangs off the
// right end of the status bar, so a tip to the right of a glyph would be pushed
// against the window's edge or over the popover's own rows.
function ContainerRow({
  container: c,
  project,
  nowMs,
}: {
  container: RunningContainer;
  project: Project | undefined;
  nowMs: number;
}): React.ReactElement {
  const kind = KINDS[c.kind];
  const kindTip = useHoverTip<HTMLSpanElement, HTMLSpanElement>(kind.label, { placement: 'left' });
  const projectTip = useHoverTip<HTMLSpanElement, HTMLSpanElement>(project?.name ?? '', {
    placement: 'left',
  });
  return (
    // `title` holds what the row has no width for: the container's own name, the
    // image it was started from and podman's own status line. Which kind of
    // container it is used to be the first of those lines and is now the kind
    // glyph's own tip.
    <div className="container-row" title={`${c.name}\n${c.image}\n${c.status}`}>
      {/* An empty `title` on each glyph, so the row's title above doesn't come
          up a second later underneath the glyph's own tip. */}
      <span className="container-row-kind" title="" {...kindTip.triggerProps}>
        <kind.icon />
        {kindTip.tip}
      </span>
      {/* The same disc the nav rail draws this project with, at row size. A
          container whose project is gone (a deleted one, a launch from an
          earlier run of the app) leaves the slot empty rather than collapsing
          it, so the names stay in one column, and has no tip to show. */}
      <span
        className="container-row-project"
        style={{ '--tint-hue': project ? tintHue(project.name) : 0 } as React.CSSProperties}
        title=""
        {...projectTip.triggerProps}
      >
        {project && <ProjectGlyph name={project.name} icon={project.icon} />}
        {project && projectTip.tip}
      </span>
      <span className="container-row-name">{c.label || c.name}</span>
      <span className={`container-row-state${c.state === 'paused' ? ' paused' : ''}`}>
        {rowState(c, nowMs)}
      </span>
    </div>
  );
}

export default function ContainerStatus({
  projects,
}: {
  /** Every project this install has, for the disc naming a row's own. */
  projects: Record<string, Project>;
}): React.ReactElement {
  const [containers, setContainers] = useState<RunningContainer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState(false);
  // Anchored by its bottom edge, like the other status-bar popovers: the bar is
  // at the foot of the window, so the popover opens upwards and pinning the
  // bottom keeps it against the item whatever height its list comes out at.
  const [pos, setPos] = useState<{ bottom: number; left: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const bridge = useHoverBridge(ref, popRef, () => setHover(false));

  const refresh = useCallback(async () => {
    try {
      setContainers(await window.api.listContainers());
      setError(null);
    } catch (e) {
      // No podman on this machine, or one that won't answer. The item keeps its
      // last known count rather than blanking, and the popover says why.
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer) clearInterval(timer);
      timer = setInterval(refresh, hover ? HOVER_POLL_MS : POLL_MS);
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (timer) clearInterval(timer);
        timer = null;
      } else {
        refresh();
        start();
      }
    };
    if (!document.hidden) {
      refresh();
      start();
    }
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timer) clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refresh, hover]);

  const showPopover = () => {
    bridge.cancel();
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    // Centred on the item, then held inside the window by 8px at either edge.
    // The clamp is what actually applies here, since the item sits at the right
    // end of the bar and half the popover would otherwise be off screen.
    // POPOVER_W mirrors .container-popover's width.
    const POPOVER_W = 340;
    const centred = r.left + r.width / 2 - POPOVER_W / 2;
    setPos({
      bottom: window.innerHeight - r.top + 8,
      left: Math.max(8, Math.min(centred, window.innerWidth - POPOVER_W - 8)),
    });
    setHover(true);
    refresh();
  };
  const hidePopover = (e: React.MouseEvent) => bridge.arm(e);

  const rows = KIND_ORDER.flatMap((kind) => (containers ?? []).filter((c) => c.kind === kind));
  const count = containers?.length ?? 0;
  // Read once per render, so every row in one popover ages off the same instant.
  const now = Date.now();

  return (
    <div
      className={`rail-item rail-containers${hover ? ' active' : ''}`}
      ref={ref}
      onMouseEnter={showPopover}
      onMouseLeave={hidePopover}
    >
      <span className="rail-icon">
        <ContainersIcon />
        {containers && <span className="container-count">{count}</span>}
      </span>
      <span className="rail-label">Containers</span>

      {hover &&
        pos &&
        createPortal(
          <div
            className="usage-popover container-popover"
            ref={popRef}
            style={{ bottom: pos.bottom, left: pos.left }}
            onMouseEnter={() => {
              bridge.cancel();
              setHover(true);
            }}
            onMouseLeave={hidePopover}
          >
            <div className="usage-popover-head">
              <span>Containers</span>
              <span className="claude-update-checked">
                {/* Not "running": one of these is a frozen request, which is
                    up without running. */}
                {containers ? `${count} container${count === 1 ? '' : 's'}` : 'Asking podman…'}
              </span>
            </div>

            {rows.map((c) => (
              <ContainerRow
                key={c.name}
                container={c}
                project={c.projectId ? projects[c.projectId] : undefined}
                nowMs={now}
              />
            ))}

            {containers && !containers.length && !error && (
              <div className="usage-popover-foot">Nothing is running</div>
            )}
            {error && <div className="usage-popover-error">Could not list containers: {error}</div>}
          </div>,
          document.body,
        )}
    </div>
  );
}
