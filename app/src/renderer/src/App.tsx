import React, {
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Config, Project, Task, TaskUpdate, TaskUsage, TokenStatus } from './env';
import UsageBars from './UsageBars';
import ContainerStatus from './ContainerStatus';
import ServerCrashBanner from './ServerCrashBanner';
import Chalkboard from './Chalkboard';
import WelcomeScreen from './WelcomeScreen';
import ErrorBoundary from './ErrorBoundary';
import { isAbandoned, isResolved, LIFECYCLE_COLORS } from './lifecycle';
import { withUsage } from './task-usage';
import { mergeTaskUpdate } from './task-merge';
import { isDraft, isEmptyDraft, openDraftWindow } from './drafts';
import { DEFAULT_METRIC, type MetricId } from './codebase-metrics';
import { isTypingTarget } from './typing-target';
import { overlayHoldsKeyboard } from './overlay-escape';
import { useScrollFade, useScrollShadow } from './scroll-shadow';
import { useNavHistory } from './nav-history';
import { usePublishSearchControls } from './title-search';
import { fmtWhen } from './time-ago';
import { useProjectDrag } from './project-drag';
import { ProjectGlyph, tintHue } from './project-icon';
import { useHoverTip } from './hover-tip';
import { playActionSound } from './sounds';
import { applyNarrationSettings, narrate, narrationEnabled, type NarrationKind } from './narration';
import {
  AbandonIcon,
  ChevronIcon,
  CodeIcon,
  FolderIcon,
  GearIcon,
  InboxIcon,
  LiveRevisionIcon,
  LogoIcon,
  MarkReadIcon,
  MarkUnreadIcon,
  NewWindowIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  PullRequestIcon,
  RenameIcon,
  TerminalIcon,
  TrashIcon,
  UnabandonIcon,
} from './icons';
import ListRow from './list-row';
import { NewRequestButton } from './NewRequestButton';
import { ContextMenu, type ContextMenuItem } from './context-menu';
import ConfirmDialog from './confirm-dialog';
import ProjectDeleteConfirm from './project-delete';
import { useActionError } from './action-error';
import { useCollapsedSections } from './collapsed-sections';

// Everything the window doesn't show *as it opens* is its own chunk, so what the
// inbox waits for on launch is the shell (rail + sidebar) and not the app: the
// request/draft panes, the Codebase page and the modals are all loaded on first
// use instead. The request pane is the expensive one — through the review view it
// pulls highlight.js's full grammar set, two thirds of the bundle — and the
// sidebar it was delaying is the part the human is looking at.
const RequestDetail = React.lazy(() => import('./RequestDetail'));
const DraftDetail = React.lazy(() => import('./DraftDetail'));
const CodebaseTree = React.lazy(() => import('./CodebaseTree'));
const CodebaseFileView = React.lazy(() => import('./CodebaseFileView'));
const CodebaseSearch = React.lazy(() => import('./CodebaseSearch'));
const ConfigSettings = React.lazy(() => import('./ConfigSettings'));
const NewProjectModal = React.lazy(() => import('./NewProjectModal'));
const ProjectSettingsModal = React.lazy(() => import('./ProjectSettingsModal'));
const PrList = React.lazy(() => import('./PrList'));
const PrDetail = React.lazy(() => import('./PrDetail'));

// Deferring those chunks off the launch path only pays if nobody then waits for
// them either: with nothing selected at boot there's no pane mounting to pull
// them in, and the first click on a request would be the thing that reads them
// off disk. So warm them once the window has gone idle — after the paint that
// was being blocked, before the click that would otherwise wait. `lazy` caches
// the import promise, so a pane that mounts meanwhile just joins this one.
function prefetchPanes(): void {
  if (typeof requestIdleCallback !== 'function') return; // jsdom (tests) has no idle callback
  requestIdleCallback(() => {
    import('./RequestDetail');
    import('./DraftDetail');
  });
}

// The detail pane's own "still loading" state, reused as the Suspense fallback
// for a pane whose chunk hasn't landed yet — same spinner the pane switch shows,
// so a cold first open reads as the switch it already is rather than as a blank.
const PaneLoading = (): React.ReactElement => (
  <div className="detail-loading" aria-hidden>
    <span className="spinner" /> Loading…
  </div>
);

// The project's pages, navigable via a tab strip under the project title. This
// array is the single source of their order: the Ctrl/⌘+h/l stepping walks it by
// index, so the GitHub PRs page going in the *middle* is all that was needed for
// Codebase to keep its place at the end. `boundary` names the pane in an
// ErrorBoundary, which used to be a two-way ternary at the call site.
const PROJECT_PAGES = [
  { key: 'requests', label: 'Requests', icon: InboxIcon, boundary: 'request' },
  { key: 'prs', label: 'GitHub PRs', icon: PullRequestIcon, boundary: 'pull request' },
  { key: 'codebase', label: 'Codebase', icon: CodeIcon, boundary: 'file view' },
] as const;
type ProjectPage = (typeof PROJECT_PAGES)[number]['key'];

// Where the window is, as back and forward see it: the project, its page, and
// what that page has open. Nothing else App holds belongs here — the sidebar
// width and the Codebase tab's revision are how the window is set up rather than
// where it is, and going back to a request should not also undo them.
type NavLocation = {
  projectId: string | null;
  page: ProjectPage;
  taskId: string | null;
  prNumber: number | null;
  codebaseFile: string | null;
};
// Two locations are the same place when every field matches. Joined on NUL,
// which no id, page key or file path can contain, so no pair of different
// locations can spell the same key.
const navKey = (l: NavLocation): string =>
  [l.projectId, l.page, l.taskId, l.prNumber, l.codebaseFile].join('\0');

// A project's GitHub PRs page exists only if its repo is on GitHub *and* the
// per-project toggle is on — the two are
// ANDed, so the default being on costs a non-GitHub project nothing.
function hasPrPage(p: Project | undefined): boolean {
  return !!(p?.github && p.github_prs_enabled);
}

// A project's remembered page (project.last_selected_page), for restoring it on
// switch/relaunch: Requests for a project never visited, and for a stored key
// this build no longer has.
function rememberedPage(p: Project | undefined): ProjectPage {
  const key = p?.last_selected_page;
  return PROJECT_PAGES.some((page) => page.key === key) ? (key as ProjectPage) : 'requests';
}

// Parses a project's persisted codebase_expanded_dirs column (JSON array of
// dir paths, or null before the first toggle) into the Set CodebaseTree wants.
function parseExpandedDirs(raw: string | null | undefined): Set<string> {
  if (!raw) return new Set();
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr) : new Set();
  } catch {
    return new Set();
  }
}

function taskDomId(id: string): string {
  return `task:${id}`;
}

// What a project's running-request badge reads. Capped so the badge stays a
// badge: three glyphs is the most that fits inside a 44px rail item, and the
// difference between 100 and 400 running requests isn't a difference anyone
// acts on.
function runningBadge(n: number): string {
  return n > 99 ? '99+' : String(n);
}

// One project in the nav rail: icon-only, a 30px disc on the project's tint
// holding its icon, or its initials while it has none (project-icon.tsx's
// ProjectGlyph, shared with the picker in Project settings)
// (the compact icon strip: the name is deliberately not drawn,
// so the strip holds half again as many projects per screen than the old
// labelled layout did). That makes the hover tip the one place the rail
// states the full name: instant, anchored on the disc like Add project's,
// and hidden on any press so it does not sit over a drag, the context menu,
// or whatever a click opens. A component of its own for that hook.
// Selection is the item's fill plus the accent stripe on its left edge
// (styles.css's .project-item.active::before). A project holding an unread
// request draws a dot on the left edge of its icon (.rail-unread), the selected
// project included: the two marks are drawn side by side, the stripe out in the
// rail's gutter and the dot on the icon.
function RailProject({
  project,
  active,
  dragging,
  ctxTarget,
  running,
  unread,
  onMouseDown,
  onClick,
  onAuxClick,
  onContextMenu,
}: {
  project: Project;
  active: boolean;
  dragging: boolean;
  ctxTarget: boolean;
  running: number;
  unread: boolean;
  onMouseDown: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onAuxClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => void;
}): React.ReactElement {
  const tip = useHoverTip(project.name);
  return (
    <button
      {...tip.triggerProps}
      data-flip-key={project.id}
      // The accessible name: the button's only text is two initials (or an
      // icon that is no text at all), and the tests and capture scripts address
      // a project by this rather than by a label that no longer exists.
      aria-label={project.name}
      style={{ '--tint-hue': tintHue(project.name) } as React.CSSProperties}
      className={`rail-item project-item ${active ? 'active' : ''}${dragging ? ' dragging' : ''}${
        ctxTarget ? ' ctx-target' : ''
      }`}
      onMouseDown={(e) => {
        tip.hide();
        onMouseDown(e);
      }}
      onClick={(e) => {
        tip.hide();
        onClick(e);
      }}
      onAuxClick={(e) => {
        tip.hide();
        onAuxClick(e);
      }}
      onContextMenu={(e) => {
        tip.hide();
        onContextMenu(e);
      }}
    >
      {/* Drawn on the selected project too. Its unread requests are bolded in
          the request list beside the rail, but that list scrolls and filters,
          so the bold title can be off screen while the project's own icon is
          always in view. */}
      {unread && <span className="rail-unread" title="Unread requests" />}
      <span className={`rail-avatar ${running > 0 ? 'working' : ''}`} ref={tip.anchorRef}>
        <ProjectGlyph name={project.name} icon={project.icon} />
      </span>
      {running > 1 && (
        <span className="rail-badge" title={`${running} requests running`}>
          {runningBadge(running)}
        </span>
      )}
      {tip.tip}
    </button>
  );
}

// Active requests first, adopted/merged ones below them, given-up ones last of
// all; each group stays newest-first by updated_at. isResolved/isAbandoned are
// lifecycle.ts's, shared with the title bar's search box; abandoned is checked
// *before* needsAttention everywhere below, since a request abandoned while it
// was waiting on the human keeps `is_waiting_on_user` and "needs you" is exactly what
// it no longer does.
function inboxRank(t: Task): number {
  return isAbandoned(t) ? 2 : isResolved(t) ? 1 : 0;
}

function byInboxOrder(a: Task, b: Task): number {
  const r = inboxRank(a) - inboxRank(b);
  if (r !== 0) return r;
  return (b.updated_at ?? 0) - (a.updated_at ?? 0);
}

// The only cases worth spending contrast on: everything else relies on the
// (already-present) muted dot/text, so color stays scarce and meaningful.
function needsAttention(t: Task): boolean {
  return t.is_waiting_on_user === 1 || t.lifecycle === 'FAILED' || t.run_state === 'blocked';
}

const GROUPS: { key: string; label: string; filter: (t: Task) => boolean }[] = [
  { key: 'draft', label: 'Draft', filter: isDraft },
  { key: 'attn', label: 'Needs you', filter: (t) => !isDraft(t) && !isAbandoned(t) && needsAttention(t) },
  {
    key: 'active',
    label: 'In progress',
    filter: (t) => !isDraft(t) && !isAbandoned(t) && !needsAttention(t) && !isResolved(t),
  },
  {
    key: 'done',
    label: 'Done',
    filter: (t) => !isDraft(t) && !isAbandoned(t) && !needsAttention(t) && isResolved(t),
  },
  { key: 'abandoned', label: 'Abandoned', filter: (t) => !isDraft(t) && isAbandoned(t) },
];

// A request, named in a sentence: its title, or what the sidebar itself shows
// for a draft that hasn't got one yet.
function RequestName({ task }: { task: Task }): React.ReactElement {
  return task.title.trim() ? <strong>{task.title}</strong> : <em>untitled draft</em>;
}

// What right-clicking a request row offers. Freezing the agent leads, since
// it's the one thing worth having *while* something is happening: the same pair
// the request pane's header carries (RequestDetail.tsx), under the same rules.
// Pause needs a turn to freeze, which is what `run_state === 'running'` means
// and what already gives the row its spinner, and neither half is offered on a
// request that has been integrated or put down, where there is no agent left to
// freeze. Opening the row comes next, the way a browser's own menu opens a link
// first — it's the same popout Ctrl/⌘- or middle-click already does.
//
// Opening the request's Live Revision comes directly after that popout, as the
// second way of opening a window on this request: it builds this request's own
// commit and serves it in a window (LiveRevision.tsx), which is the one item
// here that shows the human the work rather than administering it. It is in the
// menu only when the orchestrator says this revision has a
// `.greenhouse/live-revision/Containerfile` to build — `live` below, which the
// menu waits for before it opens (see openRowMenu) — so on most projects the
// menu reads as it always did.
//
// Then the unread flag, the row's whole state, what bolds the title and lights
// the project up in the rail. Rename comes after
// those and before the last two, as the one item that changes the request
// itself rather than what the app does with it — and the two that give up on
// the request end the menu: Abandon (reversible) then Delete (not), each asking
// first, the same way the request pane's own do. Each carries the letter that
// picks it while the menu is up (context-menu.tsx's `accel`), underlined in the
// word it belongs to, and the glyph that stands for it down the menu's left
// (context-menu.tsx's `icon`).
function rowMenuItems(
  t: Task,
  ask: (kind: 'delete' | 'abandon', taskId: string) => void,
  rename: (taskId: string) => void,
  live: boolean,
): ContextMenuItem[] {
  const hasAgent = !isResolved(t) && !isAbandoned(t);
  const resumable = hasAgent && !!t.paused;
  const items: ContextMenuItem[] = [];
  if (resumable)
    items.push({ title: 'Resume', icon: <PlayIcon />, accel: 'r', onClick: () => window.api.resumeTask(t.id) });
  else if (hasAgent && t.run_state === 'running')
    items.push({ title: 'Pause', icon: <PauseIcon />, accel: 'p', onClick: () => window.api.pauseTask(t.id) });
  items.push({
    title: 'Open in new window',
    icon: <NewWindowIcon />,
    accel: 'w',
    onClick: () => window.api.openTaskWindow(t.id),
  });
  if (live)
    items.push({
      title: 'Open Live Revision',
      icon: <LiveRevisionIcon />,
      accel: 'l',
      onClick: () => window.api.openLiveRevision({ kind: 'task', taskId: t.id }, t.title || t.id),
    });
  items.push(
    // Resume has taken 'r' whenever it's here, so the unread flag falls back to
    // its own first letter rather than underlining a second, dead 'r'. Same
    // rule as Unabandon's 'a' below: within one menu a letter picks one item.
    t.unread
      ? {
          title: 'Mark as read',
          icon: <MarkReadIcon />,
          accel: resumable ? 'm' : 'r',
          onClick: () => window.api.markTaskRead(t.id),
        }
      : {
          title: 'Mark as unread',
          icon: <MarkUnreadIcon />,
          accel: 'u',
          onClick: () => window.api.markTaskUnread(t.id),
        },
  );
  // Rename edits the row's title in place, in the list (see RowRenameInput
  // below), rather than opening the request to reach the pane's own title
  // field. Offered on a draft too, including one that has no title yet: the
  // compose form in the pane (DraftDetail) keeps its own copy of the title in
  // form state, but it reads a title changed underneath it back out of the row
  // rather than saving over it.
  //
  // It takes 'n', because 'r' is Resume's whenever Resume is in the menu and
  // Mark as read's the rest of the time, and neither of those wants to lose it
  // over a third item that has an unclaimed letter of its own. Nothing else
  // here uses 'n', so it is the same key in every version of this menu.
  items.push({
    title: 'Rename…',
    icon: <RenameIcon />,
    accel: 'n',
    onClick: () => rename(t.id),
  });
  // Same rule as the header's AbandonMenu (RequestDetail.tsx): an integrated
  // request has nothing left to abandon, and a draft is discarded, not shelved.
  // Unabandon takes 'a' too — it's the same slot in the menu, never beside
  // Abandon, and 'u' is already the unread flag's above.
  if (isAbandoned(t))
    items.push({
      title: 'Unabandon',
      icon: <UnabandonIcon />,
      accel: 'a',
      onClick: () => window.api.unabandonTask(t.id),
    });
  else if (!isDraft(t) && !isResolved(t))
    items.push({ title: 'Abandon…', icon: <AbandonIcon />, accel: 'a', onClick: () => ask('abandon', t.id) });
  items.push({
    title: isDraft(t) ? 'Delete draft…' : 'Delete request…',
    icon: <TrashIcon />,
    accel: 'd',
    danger: true,
    onClick: () => ask('delete', t.id),
  });
  return items;
}

// Which of a project's requests its rail menu would freeze, and which it would
// thaw — gathered by freezeTargets below, which applies the same two tests
// rowMenuItems applies to a single row.
type FreezeTargets = { pause: string[]; resume: string[] };
const NO_FREEZE_TARGETS: FreezeTargets = { pause: [], resume: [] };

// What the project menu's two items say they'd act on: "3 running requests",
// "1 paused request". Naming the state and not just the count is what keeps the
// pair readable when both are in the menu at once, where a bare "Pause 2" above
// "Resume 1" leaves which two and which one to guess.
function freezeLabel(n: number, state: 'running' | 'paused'): string {
  return `${n} ${state} request${n === 1 ? '' : 's'}`;
}

// And what right-clicking a project in the nav rail offers. Filing a new request
// against it leads, and it's the only item here that's always present: it's what
// this menu gets opened for most, and an item whose position depends on how many
// agents happen to be running is an item the hand can't learn. Then the two that
// reach every agent the project has at once, for the reason the row menu's own
// pair exists: they're what's worth having while something is happening. Pause
// freezes each request the project has a turn running on, Resume thaws each one
// already frozen, each naming how many that is and which state it means (see
// freezeLabel), and each there only when that count is nonzero, so a project
// sitting idle offers neither and a project doing both at once offers both.
// Their two sets are exactly the requests whose own row menu offers that item,
// so a count is something the human can go and check row by row. Then, in the
// same order as before for the same reasons: the popout, since Ctrl/⌘- and
// middle-click already do it; then the repo itself, handed to the OS file
// manager, which is the same "open this somewhere else" move one step further
// out than the popout; then the project's own settings, the same modal the
// sidebar title's dropdown opens; then the one that throws the project away,
// asking first and reading in the error color. Each acts on the project that was
// right-clicked, which needn't be the selected one, so none of them switches to
// it either.
function projectMenuItems(
  p: Project,
  freeze: FreezeTargets,
  openFolder: (projectId: string) => void,
  openTerminal: (projectId: string) => void,
  configure: (projectId: string) => void,
  ask: (projectId: string) => void,
): ContextMenuItem[] {
  const items: ContextMenuItem[] = [
    {
      // A draft in its own window rather than through the sidebar's New request
      // button, which files against the *selected* project: what this menu is
      // for is acting on the project under the pointer, and a popped-out form is
      // the only way to compose for one without switching to it first. The same
      // window Ctrl/⌘-click on that button opens (requestNewTaskWindow).
      title: 'Add new request',
      icon: <PlusIcon size={15} />,
      accel: 'n',
      onClick: () => void openDraftWindow(p.id),
    },
  ];
  if (freeze.pause.length)
    items.push({
      title: `Pause ${freezeLabel(freeze.pause.length, 'running')}`,
      icon: <PauseIcon />,
      accel: 'p',
      onClick: () => freeze.pause.forEach((id) => window.api.pauseTask(id)),
    });
  if (freeze.resume.length)
    items.push({
      title: `Resume ${freezeLabel(freeze.resume.length, 'paused')}`,
      icon: <PlayIcon />,
      accel: 'r',
      onClick: () => freeze.resume.forEach((id) => window.api.resumeTask(id)),
    });
  items.push(
    {
      title: 'Open in new window',
      icon: <NewWindowIcon />,
      accel: 'w',
      onClick: () => window.api.openProjectWindow(p.id, p.name),
    },
    { title: 'Open folder', icon: <FolderIcon />, accel: 'f', onClick: () => openFolder(p.id) },
    {
      title: 'Open in terminal',
      icon: <TerminalIcon />,
      accel: 't',
      onClick: () => openTerminal(p.id),
    },
    { title: 'Configure…', icon: <GearIcon />, accel: 'c', onClick: () => configure(p.id) },
    { title: 'Delete project…', icon: <TrashIcon />, accel: 'd', danger: true, onClick: () => ask(p.id) },
  );
  return items;
}

// The sidebar title's dropdown, opened by clicking the selected project's name
// (see .side-head-menu below). Discord's server dropdown is the model: the name
// at the head of the list is itself the button for the things you do to the
// project it names. It is drawn by context-menu.tsx, so it reads as the same
// menu the nav rail's right-click gives, but anchored under the button rather
// than at the pointer, and it offers three of that menu's items rather than all
// of them: the ones that are about the selected project as a place on disk and
// as a set of settings. Everything else the rail menu has (add a request, pause,
// resume, a popout, deleting the project) acts on a project the human picked by
// pointing at it, which this menu cannot do — it only ever means the project
// already selected. Titles, icons and accelerator letters match the rail menu's,
// so learning one teaches the other.
function headMenuItems(
  projectId: string,
  openFolder: (projectId: string) => void,
  openTerminal: (projectId: string) => void,
  configure: (projectId: string) => void,
): ContextMenuItem[] {
  return [
    { title: 'Configure…', icon: <GearIcon />, accel: 'c', onClick: () => configure(projectId) },
    { title: 'Open folder', icon: <FolderIcon />, accel: 'f', onClick: () => openFolder(projectId) },
    { title: 'Open in terminal', icon: <TerminalIcon />, accel: 't', onClick: () => openTerminal(projectId) },
  ];
}

// --- M3-style enter/move/exit animation for the request list -------------
// A new React key is a genuinely new DOM node, so "appear" is free: a CSS
// mount keyframe (see .task-item/.task-group-header in styles.css) just
// plays automatically on insert. The other two motions need help, since
// React gives nothing left in the DOM to animate once a key disappears:
//  - "disappear" (a task leaves `list`, or a whole grouped section
//    empties out): useAnimatedEntries keeps the departing row/header mounted
//    an extra beat, flagged `exiting`, so it can play the CSS collapse
//    transition instead of just vanishing — and because collapsing its
//    height is a real layout change, the browser reflows every row below
//    it smoothly for free, no JS needed.
//  - "move" (a task bubbles to the top of the inbox order, or hops between
//    grouped sections, with no add/remove involved): useFlipMove does the
//    classic FLIP trick — diff each row's rect against its last known rect
//    and animate away the delta — since a pure reorder gives the browser no
//    layout change to animate on its own.
type ListEntry =
  | { key: string; kind: 'header'; label: string; groupKey: string; count: number; collapsed: boolean }
  | { key: string; kind: 'item'; task: Task };

const LIST_EXIT_MS = 240;
const M3_EMPHASIZED_DECELERATE = 'cubic-bezier(0.05, 0.7, 0.1, 1)';
// Comfortably past the .tgh-pop keyframe's own 120ms delay + 360ms runtime
// (see styles.css) — how long a group's pop nonce stays positive before
// resetting itself back to 0 (see popNonces below).
const TGH_POP_RESET_MS = 600;
// How much hidden content an end of the nav rail's project list needs for its
// edge fade to be at full height (styles.css's .rail-scroll-wrap) — a little
// over one project's slot, so the fade grows in over the last row rather than
// snapping in the moment the list can move at all.
const FADE_RAMP_PX = 64;
// The nav rail's width, and the gap the status bar keeps from the window edge
// on either side. Both restate styles.css (.nav-rail's flex-basis and
// .status-bar's left/bottom), and are needed here because the bar's width
// depends on the sidebar width, which is React state rather than CSS.
const RAIL_W = 56;
const STATUS_BAR_INSET = 6;

function buildListEntries(
  groupedList: Record<string, Task[]>,
  collapsed: ReadonlySet<string>,
): ListEntry[] {
  const out: ListEntry[] = [];
  for (const g of GROUPS) {
    const items = groupedList[g.key];
    if (!items.length) continue;
    const isCollapsed = collapsed.has(g.key);
    out.push({
      key: `section:${g.key}`,
      kind: 'header',
      label: g.label,
      groupKey: g.key,
      count: items.length,
      collapsed: isCollapsed,
    });
    // A collapsed section keeps its header (with a count pill) but hides its
    // rows — the rows leaving `entries` is what lets useAnimatedEntries play
    // their exit collapse, so collapsing folds the rows away in place rather
    // than snapping.
    if (!isCollapsed) for (const t of items) out.push({ key: t.id, kind: 'item', task: t });
  }
  return out;
}

// Keeps departing entries mounted (flagged `exiting`) for LIST_EXIT_MS after
// they drop out of `entries`, inserted back at the position their nearest
// still-present neighbor ends up at, so the row/header collapses in place
// rather than the list just snapping shorter.
function useAnimatedEntries(
  entries: ListEntry[],
  resetKey: string | null,
): (ListEntry & { exiting: boolean; noAnim: boolean })[] {
  const [rendered, setRendered] = useState<(ListEntry & { exiting: boolean; noAnim: boolean })[]>(() =>
    entries.map((e) => ({ ...e, exiting: false, noAnim: false })),
  );
  // Mirrors `rendered`, and is what every update below derives the next list
  // from. React may run a `setState(prev => …)` updater more than once for one
  // update — StrictMode does it on every update in development, and a render
  // that gets interrupted and replayed does it in production — so an updater
  // that also schedules an exit timer schedules two, and the map below only
  // remembers the second. The forgotten one still fires: fold a section and
  // unfold it again within LIST_EXIT_MS (a double-click on its header) and it
  // deletes the rows that just came back, leaving an expanded header with no
  // rows under it. Keeping the state derivation out of the updater is what
  // makes each update's timers cancellable, because it happens exactly once.
  const renderedRef = useRef(rendered);
  const put = useCallback((next: (ListEntry & { exiting: boolean; noAnim: boolean })[]) => {
    renderedRef.current = next;
    setRendered(next);
  }, []);
  const exitTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const lastSignature = useRef<string | null>(null);
  const lastResetKey = useRef(resetKey);

  useEffect(() => {
    const signature = entries.map((e) => e.key).join('');
    const switched = resetKey !== lastResetKey.current;
    lastResetKey.current = resetKey;
    if (switched) {
      // A project switch's list is disjoint from the previous one by
      // construction (every task belongs to exactly one project) — animating
      // that as a wave of exits-then-enters would just be list-wide noise,
      // not a meaningful reorder/add/remove. Swap straight to the new
      // entries with no exit dance, and flag them `noAnim` so their mount
      // skips the entrance keyframe too.
      for (const timer of exitTimers.current.values()) clearTimeout(timer);
      exitTimers.current.clear();
      lastSignature.current = signature;
      put(entries.map((e) => ({ ...e, exiting: false, noAnim: true })));
      return;
    }
    const prev = renderedRef.current;
    if (signature === lastSignature.current) {
      // Same key set/order as last time — just refresh in-place data (e.g. a
      // task's title/state ticked) without touching exit bookkeeping.
      put(
        prev.map((r) => {
          if (r.exiting) return r;
          const next = entries.find((e) => e.key === r.key);
          return next ? { ...next, exiting: false, noAnim: r.noAnim } : r;
        }),
      );
      return;
    }
    lastSignature.current = signature;
    const nextByKey = new Map(entries.map((e) => [e.key, e]));
    const prevByKey = new Map(prev.map((e) => [e.key, e]));
    const prevIndex = new Map(prev.map((e, i) => [e.key, i]));
    for (const e of entries) {
      const timer = exitTimers.current.get(e.key);
      if (timer) {
        clearTimeout(timer);
        exitTimers.current.delete(e.key);
      }
    }
    const result: (ListEntry & { exiting: boolean; noAnim: boolean })[] = entries.map((e) => {
      const prevEntry = prevByKey.get(e.key);
      return { ...e, exiting: false, noAnim: prevEntry ? prevEntry.noAnim : false };
    });
    const departing = prev.filter((e) => !nextByKey.has(e.key));
    for (const dep of departing) {
      const prevIdx = prevIndex.get(dep.key)!;
      let insertAt = 0;
      for (let i = prevIdx - 1; i >= 0; i--) {
        const idx = result.findIndex((r) => r.key === prev[i].key);
        if (idx !== -1) {
          insertAt = idx + 1;
          break;
        }
      }
      result.splice(insertAt, 0, { ...dep, exiting: true });
      const timer = setTimeout(() => {
        exitTimers.current.delete(dep.key);
        put(renderedRef.current.filter((r) => r.key !== dep.key));
      }, LIST_EXIT_MS);
      exitTimers.current.set(dep.key, timer);
    }
    put(result);
  }, [entries, resetKey, put]);

  useEffect(
    () => () => {
      for (const t of exitTimers.current.values()) clearTimeout(t);
    },
    [],
  );

  return rendered;
}

// Classic FLIP: after every commit, compare each `[data-flip-key]` row's
// position to its last-known one and animate away the delta. No dependency
// array — reordering shows up as a changed position on the very next commit
// (React already moved the DOM nodes by then), so there's no "before" frame
// to capture separately the way a from-scratch FLIP implementation would.
//
// Positions are measured with `offsetTop`/`offsetLeft` — the row's *layout*
// offset within the scroll container — NOT `getBoundingClientRect()`. This is
// the crux of the "list randomly moves as one" bug. A rect is the row's
// *rendered* box, so it folds in every transform currently on the element:
//   1. the `m3-list-in` entrance keyframe (`translateY(-6px)` → 0), and
//   2. FLIP's own in-flight `el.animate` transform from a previous commit.
// Sampling a rect mid-transform records a displaced baseline; the next commit
// (a token-usage tick, a selection change, an in-place title update) samples
// it settled, sees a phantom delta, and fires a fresh transform — which the
// commit after that re-samples, and so on. That feedback loop is self-
// sustaining: every stray re-render nudges the whole list by the same ~6px,
// so it drifts "as one" with nothing actually reordering. `offsetTop`
// excludes transforms *and* is invariant under scroll (it's a layout offset,
// not a viewport position — so `scrollIntoView` on select, the per-project
// scroll restore, or a wheel scroll landing between two re-renders don't shift
// it either), so only a genuine reflow/reorder registers. (`.task-list` is
// `position: relative` in styles.css so each row's `offsetParent` is the list
// itself, keeping `offsetTop` a clean in-content offset.)
//
// `composite: 'add'` below is the other half of coexisting with a *static*
// transform: `.task-list > li` carries its own permanent `scaleX(-1)` (styles.css
// — undoes the list's own mirror, used to put the scrollbar on the left; see
// that rule's comment) as a real, non-animated CSS value. `el.animate()`'s
// default `composite: 'replace'` would fully own the "transform" property for
// the animation's duration, blowing away that base value — the row would
// render un-mirrored (backwards) for every FLIP move. `'add'` composes the
// two instead of one clobbering the other, so the row keeps its permanent
// mirror-undo *and* eases through the translate. `m3-list-in`'s mount
// keyframe has the identical issue and is fixed the same way, with
// `animation-composition: add` (see styles.css).
function useFlipMove(
  containerRef: React.RefObject<HTMLElement | null>,
  resetKey: string | null,
  opts?: {
    // Opt in to scaling the moved pair as they cross (see the big comment at
    // the call site below) instead of just translating them. Left generic —
    // this hook has no business knowing about any particular caller's DOM
    // (e.g. the nav rail) or which element in a moving pair is "the point" of
    // the swap — the caller's targetWidth just returns each element's own
    // target rendered width; scale is derived from that alone (above 1, below
    // 1, whatever the caller decides per element), so there's nothing else
    // for this hook to know.
    scale?: {
      targetWidth: (el: HTMLElement, container: HTMLElement) => number;
    };
    // While set, keep resyncing the baseline but animate nothing — a caller that
    // is positioning the container's children itself (project-drag.ts, whose
    // transforms stand in for the rail's layout mid-drag) saying "the move you
    // are about to see has already been played out on screen".
    hold?: React.MutableRefObject<boolean>;
  },
): void {
  const posRef = useRef<Map<string, { top: number; left: number }>>(new Map());
  const wasExitingRef = useRef(false);
  const wasSwitchedRef = useRef(false);
  const lastResetKey = useRef(resetKey);
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    // A project switch swaps in an entirely different (disjoint) task list —
    // any shared `data-flip-key` between the old and new project's headers
    // (e.g. both have a "section:active" header) is coincidental, not a
    // reorder, so animating the delta between them reads as section titles
    // sliding to a new spot. Resync the baseline with no animation instead,
    // same as useAnimatedEntries' `noAnim` treatment of a switch.
    //
    // `switched` only catches the commit where resetKey itself changes — but
    // that commit still renders the *old* project's DOM, because
    // useAnimatedEntries resyncs its `rendered` state via its own effect,
    // which runs after this one and lands the new project's entries one
    // commit later. Positions sampled below are stashed as the baseline on
    // this switched commit, then compared, on that next commit, against the
    // new project's freshly-laid-out (and coincidentally same-keyed) headers
    // — read as a move if not also suppressed. wasSwitchedRef latches the
    // suppression for that one extra commit, same trick as wasExitingRef
    // does for the exit-collapse reflow below.
    const switched = resetKey !== lastResetKey.current;
    lastResetKey.current = resetKey;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // While any row/header is mid-exit, its height collapse (see the
    // `.exiting` transition in styles.css) is already reflowing every row
    // below it — a real layout change the browser animates for free. FLIP
    // must NOT also animate that reflow: an unrelated re-render (a
    // token-usage tick, a selection change, an in-place title update) landing
    // partway through the ~220ms collapse would sample a transient,
    // half-collapsed position and fire a transform that fights the CSS
    // transition. That's the "animates on random re-render cycles" jank —
    // whether it shows depends purely on whether a stray commit happens to
    // land inside the collapse window. So while an exit is in flight — and
    // for the one extra commit on which the collapsed node is finally
    // unmounted (the rows below have moved relative to the pre-collapse
    // baseline, but the collapse already carried them there) — we still
    // snapshot positions to keep the baseline fresh, but skip animating.
    // Genuine moves/reorders never create an `.exiting` node (they're
    // key-stable — a task bubbling to the top or hopping grouped sections
    // keeps its key), so they still animate normally.
    const exiting = container.querySelector('[data-flip-key].exiting') !== null;
    const suppress = switched || wasSwitchedRef.current || exiting || wasExitingRef.current || !!opts?.hold?.current;
    wasExitingRef.current = exiting;
    wasSwitchedRef.current = switched;
    // If opts.scale is set, the two items trading places also scale as they
    // cross, so the pair reads as one hopping over the other rather than
    // sliding past flat — see opts.scale.targetWidth's call site for how the
    // caller derives the balanced up/down pair of widths.
    const nextPos = new Map<string, { top: number; left: number }>();
    container.querySelectorAll<HTMLElement>('[data-flip-key]').forEach((el) => {
      const key = el.dataset.flipKey!;
      const pos = { top: el.offsetTop, left: el.offsetLeft };
      nextPos.set(key, pos);
      const prev = posRef.current.get(key);
      if (!prev || reduceMotion || suppress) return;
      const dx = prev.left - pos.left;
      const dy = prev.top - pos.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      if (opts?.scale) {
        const peak = opts.scale.targetWidth(el, container) / el.offsetWidth;
        // One M3_EMPHASIZED_DECELERATE easing across all three keyframes, not
        // a per-keyframe split: splitting it (ease into the peak, ease out of
        // it) gives each half its own zero-velocity endpoint at the shared
        // 50% mark, which reads as a jarring stall right at the peak. A
        // single continuous curve has no such seam — it front-loads the rise
        // (matching "decelerate": fast out, slow in) and glides smoothly back
        // down, which is the snappier, un-paused motion this settled on.
        el.animate(
          [
            { transform: `translate(${dx}px, ${dy}px) scale(1)` },
            { transform: `translate(${dx / 2}px, ${dy / 2}px) scale(${peak})`, offset: 0.5 },
            { transform: 'translate(0px, 0px) scale(1)' },
          ],
          { duration: 240, easing: M3_EMPHASIZED_DECELERATE, composite: 'add' },
        );
      } else {
        el.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
          { duration: 240, easing: M3_EMPHASIZED_DECELERATE, composite: 'add' },
        );
      }
    });
    posRef.current = nextPos;
  });
}

// The row title, while the row menu's Rename is editing it: a text field
// standing exactly where the label stood. It is rendered *as* `ListRow`'s
// `title`, so it sits inside the same `.ti-title` box the label does and
// inherits its font, weight and colour — that box is already `flex: 1` between
// the status dot and the timestamp, which is the width the field takes
// (`.ti-title-edit` in styles.css strips the browser's own padding, border and
// background so the text lands on the same pixels).
//
// Enter and a blur both commit; Escape abandons. `done` makes those two exclusive:
// committing on Enter moves focus off the field and so fires the blur as well,
// and Escape unmounts through a blur that would otherwise commit the edit it
// just abandoned.
function RowRenameInput({
  initial,
  placeholder,
  onDone,
}: {
  initial: string;
  // What the row said while it had no title of its own — a draft's "untitled
  // draft". Shown as the field's placeholder so the row doesn't go blank for
  // the length of the edit.
  placeholder?: string;
  // The new title, or null for "left it as it was" — which an empty field
  // counts as, since renameTask rejects an empty title and the row would be
  // left nameless.
  onDone: (title: string | null) => void;
}): React.ReactElement {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (keep: boolean): void => {
    if (done.current) return;
    done.current = true;
    const next = value.trim();
    onDone(keep && next && next !== initial ? next : null);
  };
  return (
    <input
      className="ti-title-edit"
      autoFocus
      placeholder={placeholder}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      // Typing replaces the old title, which is what a rename usually is; the
      // caret is one arrow key away for an edit of it instead.
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') {
          e.stopPropagation(); // Escape belongs to the field, not to anything above it
          finish(false);
        }
      }}
      // The field is inside the row's own click target: without these, clicking
      // into it (or double-clicking to pick a word) would select the request,
      // and a right-click would reopen the menu over the field being typed in.
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    />
  );
}

// One row of the request list. Memoized: `task:updated` events (frequent
// while an agent is running — a token-usage tick fires one per streamed
// output chunk) replace the *whole* `tasks` record in App, but reuse the
// object reference for every task that didn't change. Without this, every
// such event re-renders every row in the sidebar, not just the one that
// changed. Props are kept referentially stable by the caller (useCallback
// above, plus `isSelected` narrowed to a bool) specifically so this bails
// out in the common case. Grouped mode leans on its section header for
// status instead of per-row color, so a row only ever shows title/date.
const RequestRow = React.memo(function RequestRow({
  task: t,
  isSelected,
  exiting,
  noAnim,
  onSelect,
  onOpenWindow,
  onContextMenu,
  menuOpen,
  renaming,
  onRenameDone,
}: {
  task: Task;
  isSelected: boolean;
  exiting: boolean;
  noAnim: boolean;
  onSelect: (id: string) => void;
  onOpenWindow: (id: string) => void;
  onContextMenu: (id: string, e: React.MouseEvent) => void;
  menuOpen: boolean;
  // The row menu's Rename picked this row: its label is a text field until
  // onRenameDone is called with the new title, or with null for unchanged.
  renaming: boolean;
  onRenameDone: (id: string, title: string | null) => void;
}): React.ReactElement {
  // The row itself is `ListRow` (list-row.tsx), shared with the GitHub PRs page —
  // what's here is only what makes a *request* row: its lifecycle dot, the
  // untitled-draft placeholder, and which timestamp it shows. No `title2`: a
  // tooltip on every row that only restates the standard Ctrl/⌘- or middle-click
  // popout gesture is noise hovering over the list you actually want to read.
  return (
    <ListRow
      id={taskDomId(t.id)}
      flipKey={t.id}
      title={
        renaming ? (
          <RowRenameInput
            initial={t.title}
            placeholder={isDraft(t) ? 'untitled draft' : undefined}
            onDone={(title) => onRenameDone(t.id, title)}
          />
        ) : isDraft(t) && !t.title.trim() ? (
          <em className="ti-placeholder">untitled draft</em>
        ) : (
          t.title
        )
      }
      when={fmtWhen(t.updated_at)}
      spinner={t.run_state === 'running' && !t.paused}
      dotColor={LIFECYCLE_COLORS[t.lifecycle]}
      unread={!!t.unread}
      muted={isResolved(t) || isAbandoned(t)}
      selected={isSelected}
      exiting={exiting}
      noAnim={noAnim}
      onSelect={() => onSelect(t.id)}
      onOpenWindow={() => onOpenWindow(t.id)}
      onContextMenu={(e) => onContextMenu(t.id, e)}
      menuOpen={menuOpen}
    />
  );
});


// `projectId` makes this a *project window*: the same app scoped to one project
// (ctrl/middle-click its nav-rail item), showing just the sidebar + content with
// no rail. That project is pinned for the window's life — nothing switches,
// reorders or persists which project is open — so the main window's own
// remembered project is left alone.
export default function App({ projectId }: { projectId?: string }): React.ReactElement {
  const [tasks, setTasks] = useState<Record<string, Task>>({});
  const [selected, setSelected] = useState<string | null>(null);
  // Set only when a draft was just created via "New request" (not when
  // navigating to an existing one), so DraftDetail knows to autofocus its
  // title field only in that case — see requestNewTask below.
  const [freshDraftId, setFreshDraftId] = useState<string | null>(null);
  useEffect(() => {
    if (freshDraftId !== null && selected !== freshDraftId) setFreshDraftId(null);
  }, [selected, freshDraftId]);
  // Which request row is having its title edited in place, from the row menu's
  // Rename (see RowRenameInput above). At most one at a time.
  const [renamingId, setRenamingId] = useState<string | null>(null);
  // Which request row was right-clicked, and where the menu should open.
  const [rowMenu, setRowMenu] = useState<{ taskId: string; x: number; y: number; live: boolean } | null>(
    null,
  );
  // The same, for a project in the nav rail.
  const [projectMenu, setProjectMenu] = useState<{ projectId: string; x: number; y: number } | null>(null);
  // The row menu's destructive pick, waiting to be confirmed: which request,
  // and which of the two it was. The menu itself is gone by then (it closes on
  // any pick), so this outlives it.
  const [rowConfirm, setRowConfirm] = useState<{ kind: 'delete' | 'abandon'; taskId: string } | null>(
    null,
  );
  const [rowConfirmBusy, setRowConfirmBusy] = useState(false);
  const [rowConfirmError, setRowConfirmError] = useState<string | null>(null);
  // The project menu's Delete project, the same way: which project, outliving
  // the menu that asked.
  const [projectConfirm, setProjectConfirm] = useState<string | null>(null);
  const [projectConfirmBusy, setProjectConfirmBusy] = useState(false);
  const [projectConfirmError, setProjectConfirmError] = useState<string | null>(null);
  // Where a rail-menu action that isn't behind a confirmation says it failed:
  // the detail pane, since the menu itself is gone by then and the rail has no
  // room for a sentence (action-error.tsx).
  const failure = useActionError();
  const [showConfig, setShowConfig] = useState(false);
  const [showNewProject, setShowNewProject] = useState(false);
  // Whose settings modal is open — a project id rather than a flag, because the
  // rail's Configure… can open it on a project that isn't the selected one.
  const [projectSettingsFor, setProjectSettingsFor] = useState<string | null>(null);
  // Projects are the nav rail's sections (Discord-server style); the
  // requests sidebar shows whichever project is selected here.
  const [projects, setProjects] = useState<Record<string, Project>>({});
  // Whether the initial listProjects has landed. An empty `projects` means "no
  // projects" only after it has: before, it is just the state this component
  // mounts with, and rendering the welcome screen off it would flash it in front
  // of every install on every launch.
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  // Dev mode's "Toggle welcome screen" (app/src/main/index.ts): show it over an
  // install that has projects, so it can be looked at without deleting them.
  const [devWelcome, setDevWelcome] = useState(false);
  const [selectedProject, setSelectedProject] = useState<string | null>(projectId ?? null);
  const [token, setToken] = useState<TokenStatus | null>(null);
  const [sidebarW, setSidebarW] = useState<number>(() => {
    const v = Number(localStorage.getItem('sidebarW'));
    return v >= 220 && v <= 600 ? v : 300;
  });
  // Which grouped sections are folded up to just their header (with a count
  // pill), per project — see collapsed-sections.ts for where that is stored and
  // why the GitHub PRs page's own sections are scoped separately.
  const [collapsedGroups, toggleCollapsedGroup] = useCollapsedSections(
    `requests:${selectedProject ?? ''}`,
    true,
  );
  // Per-group animation nonce for the collapsed-header "pop" — see the
  // arrival-detection effect further down (needs groupedList) for how it's
  // bumped, and the list render for how it keys the header's inner span. Left
  // nonzero indefinitely, it would replay on plain navigation: the sidebar's
  // request list fully unmounts while the Codebase tab is active (see
  // listScrollMemory above), so a positive nonce still sitting in state from
  // an earlier arrival would remount the header's inner span with `tgh-pop`
  // already applied the next time the Requests tab (re)mounts, even though
  // nothing just arrived. popResetTimers (below) bounds each nonce's positive
  // window to just past the keyframe's own duration so it's back to 0 well
  // before any such remount.
  const [popNonces, setPopNonces] = useState<Record<string, number>>({});
  const popResetTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(
    () => () => {
      for (const t of popResetTimers.current.values()) clearTimeout(t);
    },
    [],
  );
  const clearPopReset = useCallback((key: string) => {
    const timer = popResetTimers.current.get(key);
    if (timer) {
      clearTimeout(timer);
      popResetTimers.current.delete(key);
    }
  }, []);
  const toggleGroup = useCallback(
    (key: string) => {
      toggleCollapsedGroup(key);
      // Drop any pending pop nonce: it keys the header's inner span (see the
      // list render below), so a stale one would replay the pop keyframe the
      // next time this section's header happens to remount.
      clearPopReset(key);
      setPopNonces((p) => (p[key] ? { ...p, [key]: 0 } : p));
    },
    [clearPopReset, toggleCollapsedGroup],
  );
  // Which project page the tab strip under the project title has selected —
  // per project, restored from project.last_selected_page below (like `selected`
  // and `selectedPr` are), so switching projects lands on that project's own
  // page rather than carrying one page across all of them.
  const [selectedPage, setSelectedPage] = useState<ProjectPage>('requests');
  // Which PR the GitHub PRs page has open, per project (restored below like
  // `selected` is for requests).
  const [selectedPr, setSelectedPr] = useState<number | null>(null);
  // Selected file in the Codebase tab's directory tree (main pane shows its
  // contents) — restored per project below, same as `selected`.
  const [codebaseFile, setCodebaseFile] = useState<string | null>(null);
  // Line to scroll to in the Codebase file viewer, set when a search hit is
  // opened (cleared when a file is picked from the tree). Bumped counter so
  // re-clicking the same hit re-triggers the jump even if the line is unchanged.
  const [codebaseTarget, setCodebaseTarget] = useState<{ line: number; nonce: number } | null>(null);
  // Which directories are expanded in the Codebase tab's tree, per project —
  // lifted up from CodebaseTree so it can be restored/persisted the same way.
  const [codebaseExpanded, setCodebaseExpanded] = useState<Set<string>>(new Set());
  // The Codebase tab's selected revision (null = live working tree), per
  // project — drives the tree/search/file-view (and the LSP peek through them).
  const [codebaseRevision, setCodebaseRevision] = useState<string | null>(null);
  // Which statistic the Codebase tree shows on its rows, per project and
  // persisted like the revision beside it (project.codebase_metric).
  const [codebaseMetric, setCodebaseMetric] = useState<MetricId>(DEFAULT_METRIC);
  // Whether that statistic also tints the rows. Unlike the statistic itself this
  // is a view preference rather than something about the project, so it lives in
  // localStorage and applies across projects — same reasoning as sidebarW above.
  const [codebaseShading, setCodebaseShading] = useState<boolean>(
    () => localStorage.getItem('codebaseShading') !== 'off',
  );
  const changeCodebaseShading = useCallback((on: boolean) => {
    setCodebaseShading(on);
    localStorage.setItem('codebaseShading', on ? 'on' : 'off');
  }, []);
  // The sidebar's head row and the project title inside it: how much room the
  // two of them leave the New request button is what picks that button's label
  // (NewRequestButton.tsx), so it measures them both. Held as state rather than
  // in refs so the button hears about them as a prop change: a parent's ref is
  // still null while the child's own layout effect runs, which is where the
  // button starts watching them for resizes. `useState`'s setter is a stable
  // function, so React only calls it when the element itself changes.
  const [sideHead, setSideHead] = useState<HTMLDivElement | null>(null);
  const [sideHeadTitle, setSideHeadTitle] = useState<HTMLElement | null>(null);
  // The sidebar title's dropdown (see headMenuItems): where its top-left corner
  // goes, which is the title button's bottom-left corner, plus the project it
  // was opened for so a project switch behind it doesn't leave it acting on the
  // wrong one.
  const [headMenu, setHeadMenu] = useState<{ projectId: string; x: number; y: number } | null>(null);
  // Whether the dropdown was open when the title button's mousedown arrived.
  // The menu closes itself on a mousedown anywhere outside it, so by the time
  // the click lands it is already gone, and opening it again on that click
  // would make a second click on the button a no-op instead of a close.
  const headMenuWasOpen = useRef(false);
  // Per-project scroll offset of the request list, restored below whenever
  // the Requests tab (re)mounts it — the list fully unmounts while the
  // Codebase tab is active, and is shared across projects, so without this
  // switching projects or back from Codebase always lands at the top.
  const listRef = useRef<HTMLUListElement>(null);
  const listScrollMemory = useRef<Record<string, number>>({});
  // Nav rail project list — flip-animated the same way as the request list
  // (see useFlipMove) so Ctrl+Shift+K/J / Ctrl+PageUp/PageDown reordering
  // slides the two swapped projects past each other instead of snapping.
  const railProjectsRef = useRef<HTMLDivElement>(null);
  // The scroller *around* that list (the projects themselves stay a plain
  // flip-animated column, so useFlipMove's offsetTop keeps reading as an
  // in-content offset that scrolling can't move): it takes whatever height the
  // rail has left over once its logo, "Add project" and the room it reserves for
  // the status bar have had theirs, and scrolls the projects inside it.
  const railScrollRef = useRef<HTMLDivElement>(null);
  // Its two edge fades are painted by the wrapper (styles.css) and sized off the
  // scroll offset: FADE_RAMP_PX of hidden content at an edge is a fade at full
  // height, less than that is proportionally less of one.
  const railFadeRef = useRef<HTMLDivElement>(null);
  useScrollFade(railScrollRef, railFadeRef, FADE_RAMP_PX);
  // Guards the settings-save effect below from firing (and clobbering the
  // persisted lastProjectId with a pre-load default) before
  // the startup config fetch below has applied the restored values.
  const settingsLoaded = useRef(false);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarW;
    const onMove = (ev: MouseEvent) => {
      const w = Math.min(600, Math.max(220, startW + (ev.clientX - startX)));
      setSidebarW(w);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      setSidebarW((w) => {
        localStorage.setItem('sidebarW', String(w));
        return w;
      });
    };
    document.body.style.cursor = 'col-resize';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // A 'task:updated' is a partial row (see TaskUpdate): merge it into the one we
  // hold. mergeTaskUpdate returning null means it can't be merged into what we
  // have (nothing held for that task, or we missed the event that carried a
  // withheld field) — refetch the row rather than show a half-empty one. One
  // fetch in flight per task, and events for it are dropped while it is: the
  // orchestrator writes the reply after everything it emitted before it, so the
  // answer already includes them.
  const resyncing = useRef(new Set<string>());
  const resyncTask = (id: string) => {
    if (resyncing.current.has(id)) return;
    resyncing.current.add(id);
    window.api
      .getTask(id)
      .then((t) => {
        if (t) setTasks((prev) => ({ ...prev, [id]: t }));
      })
      .finally(() => resyncing.current.delete(id));
  };
  const applyTaskUpdate = (patch: TaskUpdate) => {
    if (resyncing.current.has(patch.id)) return;
    setTasks((prev) => {
      const merged = mergeTaskUpdate(prev[patch.id], patch);
      // Guarded by the set above, so a re-invoked updater doesn't refetch twice.
      if (!merged) {
        resyncTask(patch.id);
        return prev;
      }
      return { ...prev, [patch.id]: merged };
    });
  };
  // Narration (narration.ts) says which request a moment was about, so it needs
  // the title — and these events carry only a taskId, into a handler installed
  // once with no view of later state. So ask for the row, the same lookup the
  // main process's desktop notification does for the same reason. A slow answer
  // only pushes the line further past the sound it follows, which is the safe
  // direction, so `soundMs` is left as it was.
  const narrateTask = (kind: NarrationKind, taskId: string, soundMs: number) => {
    if (!narrationEnabled()) return; // don't ask for a title nothing will say
    window.api
      .getTask(taskId)
      .then((t) => narrate(kind, t?.title ?? '', soundMs))
      .catch(() => {});
  };
  // Lifecycle per task as last seen, so a request *becoming* FAILED can be told
  // from any later update to one that already was (marking it read re-emits the
  // row). Unlike the two events above, failure has no event of its own — it's a
  // lifecycle column. A task we have no previous lifecycle for is never
  // narrated, which is the conservative direction.
  const lifecycles = useRef(new Map<string, string>());
  const noteLifecycle = (patch: TaskUpdate) => {
    if (!patch.lifecycle) return;
    const before = lifecycles.current.get(patch.id);
    lifecycles.current.set(patch.id, patch.lifecycle);
    if (before && before !== 'FAILED' && patch.lifecycle === 'FAILED') {
      narrateTask('failed', patch.id, 0);
    }
  };
  // A running turn's counters, patched onto the row we already have (withUsage).
  const mergeUsage = (usage: TaskUsage) =>
    setTasks((prev) =>
      prev[usage.taskId] ? { ...prev, [usage.taskId]: withUsage(prev[usage.taskId], usage) } : prev,
    );

  // How the Codebase tab is set up for a project — which directories are
  // unfolded, which revision it shows, which statistic sits on its rows — as
  // that project's row remembers it. Split out of selectProject below because
  // back/forward has to restore it too when it returns to another project,
  // while taking the page and the open request from the history entry rather
  // than from the project row.
  const restoreCodebaseView = (id: string) => {
    setCodebaseExpanded(parseExpandedDirs(projects[id]?.codebase_expanded_dirs));
    setCodebaseRevision(projects[id]?.codebase_revision ?? null);
    setCodebaseMetric((projects[id]?.codebase_metric as MetricId) ?? DEFAULT_METRIC);
  };

  // Switching projects: the previously-selected task belongs to the old
  // project and would otherwise keep showing in the detail pane even though
  // it's no longer in the (now differently-scoped) sidebar list. Restore
  // whichever request was last open in the target project, if it's still around.
  const selectProject = (id: string) => {
    setSelectedProject(id);
    setSelectedPage(rememberedPage(projects[id]));
    setSelectedPr(projects[id]?.last_selected_pr ?? null);
    const remembered = projects[id]?.last_selected_task_id;
    setSelected(remembered && tasks[remembered]?.project_id === id ? remembered : null);
    setCodebaseFile(projects[id]?.codebase_active_file ?? null);
    restoreCodebaseView(id);
  };

  useEffect(() => {
    // Whether the rows below are in `tasks` yet — a partial 'task:updated' has
    // nothing to merge into until they are (see the handler).
    let tasksLoaded = false;
    // 'dot' switches the spinner back to the old breathing dot; anything else
    // (default 'morph') uses the M3 morphing shape — see styles.css.
    const applyLoadingIndicator = (c: Config) => {
      document.documentElement.dataset.loadingIndicator =
        c.settings.loadingIndicator === 'dot' ? 'dot' : 'morph';
    };
    // 'off' reverts the rail avatar to the plain still disc it had before the
    // working-loader morph existed; anything else (default) keeps it animated.
    const applyProjectIconAnim = (c: Config) => {
      document.documentElement.dataset.projectIconAnim =
        c.settings.animateProjectIcon === false ? 'off' : 'on';
    };
    // Loaded together: restoring the opened project/task needs the task/project
    // maps (to validate the persisted ids still exist, and to read each
    // project's own last_selected_task_id/last_selected_page/list_scroll)
    // alongside the config's lastProjectId — the only part of "the opened page"
    // that isn't any single task/project's own data.
    Promise.all([window.api.listTasks(), window.api.listProjects(), window.api.getConfig()]).then(
      ([taskList, projectList, cfg]) => {
        const tmap: Record<string, Task> = {};
        for (const t of taskList) tmap[t.id] = t;
        setTasks(tmap);
        // Seeded so a request that was already FAILED before we started isn't
        // narrated as one that just failed — see the 'task:updated' handler.
        for (const t of taskList) lifecycles.current.set(t.id, t.lifecycle);
        tasksLoaded = true;
        const pmap: Record<string, Project> = {};
        for (const p of projectList) pmap[p.id] = p;
        setProjects(pmap);
        setProjectsLoaded(true);

        // Same config object the cosmetic settings below come off — one fetch,
        // since a second round trip for it would only ever answer the same thing.
        applyLoadingIndicator(cfg);
        applyProjectIconAnim(cfg);
        applyNarrationSettings(cfg.settings);

        // A project window opens on its own project and no other; the main
        // window restores the one it was left on.
        const { lastProjectId } = cfg.settings;
        const restoredProject = projectId
          ? (pmap[projectId] ? projectId : null)
          : lastProjectId && pmap[lastProjectId]
            ? lastProjectId
            : (projectList[0]?.id ?? null);
        setSelectedProject(restoredProject);
        const remembered = restoredProject ? pmap[restoredProject].last_selected_task_id : null;
        if (restoredProject && remembered && tmap[remembered]?.project_id === restoredProject) {
          setSelected(remembered);
        }
        if (restoredProject && pmap[restoredProject].list_scroll != null) {
          listScrollMemory.current[restoredProject] = pmap[restoredProject].list_scroll!;
        }
        if (restoredProject) {
          setSelectedPage(rememberedPage(pmap[restoredProject]));
          setSelectedPr(pmap[restoredProject].last_selected_pr ?? null);
          setCodebaseFile(pmap[restoredProject].codebase_active_file ?? null);
          setCodebaseExpanded(parseExpandedDirs(pmap[restoredProject].codebase_expanded_dirs));
          setCodebaseRevision(pmap[restoredProject].codebase_revision ?? null);
          setCodebaseMetric((pmap[restoredProject].codebase_metric as MetricId) ?? DEFAULT_METRIC);
        }
        settingsLoaded.current = true;
      },
    );
    window.api.tokenStatus().then(setToken);
    prefetchPanes();
    const off = window.api.onEvent(({ name, data }) => {
      if (name === 'task:updated') {
        // Before the initial listTasks lands there is nothing to merge into, and
        // nothing to lose: its snapshot is newer than any event that can still
        // arrive ahead of it.
        if (tasksLoaded) applyTaskUpdate(data as TaskUpdate);
        noteLifecycle(data as TaskUpdate);
      } else if (name === 'task:ready_for_review') {
        // The main window is the one place this can sound: the event is
        // broadcast to every open window (see the main process's client.on
        // 'event'), and popouts only exist alongside this one — closing it
        // closes them — so playing it here is exactly once per submission,
        // whichever window the human is actually looking at.
        narrateTask('readyForReview', data.taskId, playActionSound('readyForReview'));
      } else if (name === 'task:needs_clarification') {
        // The other way a turn comes back (ask_human). No sound of its own, so
        // the line plays straight away.
        narrateTask('question', data.taskId, 0);
      } else if (name === 'task:usage') mergeUsage(data as TaskUsage);
      else if (name === 'token:updated') setToken(data as TokenStatus);
      // Sent by the main process's dev-mode context menu rather than by the
      // orchestrator, the same way main sends `server:exited` down this
      // channel. It shows the welcome screen on an install that has projects,
      // which is the only state that screen cannot otherwise be reached from.
      else if (name === 'dev:welcome_screen') setDevWelcome((v) => !v);
      else if (name === 'config:updated') {
        applyLoadingIndicator(data as Config);
        applyProjectIconAnim(data as Config);
        applyNarrationSettings((data as Config).settings);
      }
      else if (name === 'task:deleted') {
        setTasks((prev) => {
          const n = { ...prev };
          delete n[data.taskId];
          return n;
        });
        setSelected((cur) => (cur === data.taskId ? null : cur));
        lifecycles.current.delete(data.taskId); // nothing left to narrate a change of
      } else if (name === 'project:created') {
        const p = data as Project;
        setProjects((prev) => ({ ...prev, [p.id]: p }));
        if (!projectId) setSelectedProject((cur) => cur ?? p.id);
      } else if (name === 'project:updated') {
        const p = data as Project;
        setProjects((prev) => ({ ...prev, [p.id]: p }));
      } else if (name === 'project:deleted') {
        const { projectId: gone } = data as { projectId: string };
        // A project window has nothing left to show once its project is gone.
        if (projectId === gone) {
          window.close();
          return;
        }
        setProjects((prev) => {
          const n = { ...prev };
          delete n[gone];
          return n;
        });
        setSelectedProject((cur) => (cur === gone ? null : cur));
        setProjectSettingsFor((cur) => (cur === gone ? null : cur));
      }
    });
    return off;
  }, []);

  // Navigating away from an untouched draft (selecting a different request,
  // switching projects, deselecting it, etc.) is the same as hitting Cancel —
  // there's nothing in it worth keeping around, and it was never shown in the
  // sidebar in the first place (see isEmptyDraft/GROUPS above).
  const prevSelectedRef = useRef<string | null>(null);
  useEffect(() => {
    const prevId = prevSelectedRef.current;
    prevSelectedRef.current = selected;
    if (prevId && prevId !== selected) {
      const prevTask = tasks[prevId];
      if (prevTask && isEmptyDraft(prevTask, projects[prevTask.project_id])) window.api.deleteTask(prevId);
    }
  }, [selected, tasks, projects]);

  const projectList = Object.values(projects).sort((a, b) => a.sort_order - b.sort_order);
  const currentProject = selectedProject ? projects[selectedProject] : undefined;
  // The pages this project actually has: the GitHub PRs one is only there for a
  // GitHub remote with the toggle on (hasPrPage). Computed once, because three
  // things read it and they must agree: the tab strip renders it, the Ctrl/⌘+h/l
  // stepping walks it, and the effect below falls back off a page that isn't in it.
  // Two of them disagreeing is exactly how you get a shortcut that lands on a tab
  // nobody can see.
  const visiblePages = useMemo(
    () => PROJECT_PAGES.filter((p) => p.key !== 'prs' || hasPrPage(currentProject)),
    [currentProject],
  );
  // The page actually shown. Normally just `selectedPage`, but a page can go away
  // under you — turning a project's GitHub PRs toggle off while that page is open —
  // and a page that isn't shown must not stay selected either. Derived rather than
  // corrected in an effect, so the project keeps remembering where it was left and
  // returns there if the toggle comes back on. (Switching projects can't get here:
  // selectProject restores that project's own remembered page.)
  const projectPage: ProjectPage = visiblePages.some((p) => p.key === selectedPage)
    ? selectedPage
    : 'requests';
  // The window's back/forward history (nav-history.ts), which the title bar's
  // two arrows and Alt+←/→ below both step through. `ready` is the initial load
  // having landed: everything before that is the window restoring where it was
  // left, not somewhere anyone navigated to. A place is unreachable once its
  // project or its request is gone — including a draft the app itself deleted
  // for being untouched when it was navigated away from — and stepping skips it.
  //
  // `apply` sets the states a location is made of directly rather than going
  // through selectProject: that one restores the *project's* remembered page and
  // request, which is right for clicking a project in the rail and wrong here,
  // where the entry says where to land. What it does still owe a project it
  // returns to is the Codebase tab's own setup, which is not part of a location.
  const nav = useNavHistory<NavLocation>({
    ready: projectsLoaded,
    location: {
      projectId: selectedProject,
      page: projectPage,
      taskId: selected,
      prNumber: selectedPr,
      codebaseFile,
    },
    key: navKey,
    usable: (l) => (!l.projectId || !!projects[l.projectId]) && (!l.taskId || !!tasks[l.taskId]),
    apply: (l) => {
      if (l.projectId && l.projectId !== selectedProject) restoreCodebaseView(l.projectId);
      setSelectedProject(l.projectId);
      setSelectedPage(l.page);
      setSelected(l.taskId);
      setSelectedPr(l.prNumber);
      setCodebaseFile(l.codebaseFile);
    },
  });
  // Opening a request the title bar's search box found (title-search.ts). The
  // box searches every project, not just the selected one, so this goes to where
  // the request is rather than only selecting it: its project, that project's
  // Requests page, then the row. Switching project also owes that project the
  // rest of what selectProject would have restored, minus the request it
  // remembers, which is the one thing this call overrides.
  //
  // Held in a ref so the published `open` can be the same function for the
  // window's life: what it does is rebuilt from every render's state, while
  // publishing a new one would re-render the box on every task update.
  const openFoundRef = useRef<(taskId: string) => void>(() => {});
  openFoundRef.current = (taskId: string) => {
    const task = tasks[taskId];
    if (!task) return;
    if (task.project_id !== selectedProject) {
      restoreCodebaseView(task.project_id);
      setSelectedProject(task.project_id);
      setSelectedPr(projects[task.project_id]?.last_selected_pr ?? null);
      setCodebaseFile(projects[task.project_id]?.codebase_active_file ?? null);
    }
    setSelectedPage('requests');
    setSelected(taskId);
  };
  const openFound = useCallback((taskId: string) => openFoundRef.current(taskId), []);
  // How many tasks an agent is actively working on right now, per project (same
  // running-and-not-paused test that shows the per-task spinner). Any at all and
  // the project's rail avatar morphs with the selected loader instead of sitting
  // still; two or more and the corner badge says how many, since that is the
  // point where "something is running here" stops telling the whole story.
  const runningCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of Object.values(tasks)) {
      if (t.run_state === 'running' && !t.paused) m.set(t.project_id, (m.get(t.project_id) ?? 0) + 1);
    }
    return m;
  }, [tasks]);
  // Which projects hold an unread request: what draws the dot on a project's
  // rail icon, so a project an agent has handed a turn back in is visible
  // without switching to it, and stays marked once you have. A set rather than
  // a count, because the dot says the same thing whatever the number.
  const unreadProjects = useMemo(() => {
    const s = new Set<string>();
    for (const t of Object.values(tasks)) {
      if (t.unread) s.add(t.project_id);
    }
    return s;
  }, [tasks]);
  // And, per project, which requests its rail menu's Pause and Resume would act
  // on: the same two tests rowMenuItems runs on a single row (an agent still
  // there to freeze, running for Pause and already frozen for Resume), sorted
  // into two lists per project. Across every project rather than the selected
  // one, since the rail's menu opens on whichever was right-clicked.
  const freezeTargets = useMemo(() => {
    const m = new Map<string, FreezeTargets>();
    for (const t of Object.values(tasks)) {
      if (isResolved(t) || isAbandoned(t)) continue;
      const which = t.paused ? 'resume' : t.run_state === 'running' ? 'pause' : null;
      if (!which) continue;
      let lists = m.get(t.project_id);
      if (!lists) m.set(t.project_id, (lists = { pause: [], resume: [] }));
      lists[which].push(t.id);
    }
    return m;
  }, [tasks]);
  // How many requests each project holds, for the sentence its delete
  // confirmation puts the cost in. Same filter as `list` below — an untouched
  // draft was never shown in the sidebar, so it isn't a request the human would
  // count — but across every project rather than the selected one, since both
  // the rail's menu and the settings modal can now be asked about another.
  const requestCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of Object.values(tasks)) {
      if (!isEmptyDraft(t, projects[t.project_id])) {
        m.set(t.project_id, (m.get(t.project_id) ?? 0) + 1);
      }
    }
    return m;
  }, [tasks, projects]);
  // The current project's requests, inbox-ordered — shared by the sidebar
  // list and the keyboard-navigation effect below (kept in sync by construction
  // instead of each re-deriving its own filtered/sorted copy of `tasks`).
  const list = useMemo(
    () =>
      Object.values(tasks)
        .filter((t) => t.project_id === selectedProject && !isEmptyDraft(t, projects[t.project_id]))
        .sort(byInboxOrder),
    [tasks, selectedProject, projects],
  );
  // New requests are now composed in place (a DRAFT task in the Draft section),
  // not in a separate window: create the draft and select it so the detail pane
  // shows its compose form. The task:updated event from createDraft lands in
  // `tasks` before this promise resolves, so the row is present when selected.
  // If the currently-open request is already an untouched draft, there's
  // nothing to gain from creating another one — state [1] of the new-request
  // state machine only ever has room for one at a time.
  const requestNewTask = () => {
    if (!selectedProject) return;
    setSelectedPage('requests');
    const cur = selected ? tasks[selected] : undefined;
    if (cur && isEmptyDraft(cur, projects[cur.project_id])) return;
    window.api.createDraft(selectedProject).then((id) => {
      setFreshDraftId(id);
      setSelected(id);
    });
  };
  // Ctrl/⌘- or middle-click on New request: compose the draft in its own popout
  // window instead of the main pane (mirrors ctrl-clicking an existing row).
  // The draft still lands in the sidebar's Draft section via the broadcast.
  const requestNewTaskWindow = () => {
    if (!selectedProject) return;
    void openDraftWindow(selectedProject);
  };

  // Stable identities so memoized RequestRow children below only re-render for
  // the task they actually apply to (see RequestRow's comment).
  const selectRow = useCallback((id: string) => setSelected((cur) => (cur === id ? null : id)), []);
  const openRowWindow = useCallback((id: string) => window.api.openTaskWindow(id), []);
  const openRowMenu = useCallback((id: string, e: React.MouseEvent) => {
    e.preventDefault(); // and so the main process's native menu stays away
    const at = { taskId: id, x: e.clientX, y: e.clientY };
    // Whether this request has a Live Revision to open decides one of the
    // menu's items, and the answer is one `git cat-file` away in the orchestrator
    // (liveRevisionAvailability), so the menu opens once it is known rather than
    // growing an item under the pointer a moment later: ContextMenu measures
    // itself to stay on screen as it mounts and never again, so an item arriving
    // afterwards would both move every other item down and leave a menu opened
    // near the bottom edge hanging off it. A server that has died rejects at
    // once, and the menu opens as it always did.
    window.api
      .liveRevisionAvailability({ kind: 'task', taskId: id })
      .then((s) => setRowMenu({ ...at, live: !!s?.available }))
      .catch(() => setRowMenu({ ...at, live: false }));
  }, []);
  const closeRowMenu = useCallback(() => setRowMenu(null), []);
  const startRename = useCallback((id: string) => setRenamingId(id), []);
  // The edit is over either way; null means it left the title as it was. A
  // failed write is reported in the detail pane rather than swallowed: the row
  // would otherwise snap back to the old title with no reason given.
  const finishRename = useCallback(
    (id: string, title: string | null) => {
      setRenamingId((cur) => (cur === id ? null : cur));
      if (title !== null) window.api.renameTask(id, title).catch((e) => failure.report('Rename', e));
    },
    [failure.report],
  );
  const closeProjectMenu = useCallback(() => setProjectMenu(null), []);
  const closeHeadMenu = useCallback(() => setHeadMenu(null), []);
  const askRowConfirm = useCallback((kind: 'delete' | 'abandon', taskId: string) => {
    setRowConfirmError(null);
    setRowConfirm({ kind, taskId });
  }, []);
  const askProjectConfirm = useCallback((id: string) => {
    setProjectConfirmError(null);
    setProjectConfirm(id);
  }, []);
  // The rail menu's Open folder. Main asks the orchestrator which directory the
  // project's repo is in and hands that to the OS file manager, so what can go
  // wrong is a repo that has moved since the project was created, or a desktop
  // with nothing registered for a folder. Neither is visible in the rail, so the
  // reason goes in the detail pane below rather than being swallowed.
  const openProjectFolder = useCallback(
    (projectId: string) => {
      window.api.openProjectFolder(projectId).catch((e) => failure.report('Opening the folder', e));
    },
    [failure.report],
  );
  // …and the same directory handed to the human's terminal emulator instead of
  // their file manager, which is the emulator Configuration already holds for
  // opening a shell in a request's container. What can go wrong is the same
  // moved repo, plus a template naming an emulator that isn't installed, and it
  // goes to the same place for the same reason.
  const openProjectTerminal = useCallback(
    (projectId: string) => {
      window.api.openProjectTerminal(projectId).catch((e) => failure.report('Opening the terminal', e));
    },
    [failure.report],
  );
  // The dialog stays up if the call fails, saying why — from the sidebar there
  // is no request pane to carry the error instead.
  const runRowConfirm = async (): Promise<void> => {
    if (!rowConfirm) return;
    const { kind, taskId } = rowConfirm;
    setRowConfirmBusy(true);
    setRowConfirmError(null);
    try {
      if (kind === 'delete') await window.api.deleteTask(taskId);
      else await window.api.abandonTask(taskId);
      setRowConfirm(null);
    } catch (e) {
      setRowConfirmError(e instanceof Error ? e.message : String(e));
    } finally {
      setRowConfirmBusy(false);
    }
  };
  // Likewise for the project: there is no project pane to carry a failure
  // either, and the rail item it was asked from is about to be gone.
  const runProjectConfirm = async (): Promise<void> => {
    if (!projectConfirm) return;
    setProjectConfirmBusy(true);
    setProjectConfirmError(null);
    try {
      await window.api.deleteProject(projectConfirm);
      setProjectConfirm(null); // the project:deleted event drops it from the rail
    } catch (e) {
      setProjectConfirmError(e instanceof Error ? e.message : String(e));
    } finally {
      setProjectConfirmBusy(false);
    }
  };

  // Re-buckets the whole list into GROUPS' sections; memoized so a task
  // update elsewhere doesn't re-filter it (list itself only changes when
  // tasks/selectedProject do — see the `list` useMemo above).
  const groupedList = useMemo(() => {
    const out: Record<string, Task[]> = {};
    for (const g of GROUPS) out[g.key] = list.filter(g.filter);
    return out;
  }, [list]);

  // The screen shows each GROUPS bucket in turn (Needs you, then In progress,
  // then Done) rather than one flat time-sorted list — so navigation has to
  // walk that same bucketed order, or j/k can jump to a task that isn't
  // visually adjacent whenever a later-timestamped task sits in an
  // earlier-rendered bucket. Reuses the memoized groupedList so the per-group
  // filtering isn't repeated here. Collapsed sections' rows aren't rendered,
  // so they're skipped here too — j/k walks what's visible.
  const displayOrder = useMemo(
    () => GROUPS.flatMap((g) => (collapsedGroups.has(g.key) ? [] : groupedList[g.key])),
    [groupedList, collapsedGroups],
  );

  // The playful bit: when a task lands in a *collapsed* section (finishes and
  // hops into a folded-up Done, say), there's no row appearing anywhere to
  // show it arrived — so the section header itself pops in size to "catch"
  // it. Detected by diffing each group's count against the previous commit's;
  // the nonce keys the header's inner span so each increment remounts it and
  // replays the pop keyframe. Reset across project switches, where counts
  // change wholesale without anything having arrived. The bump is undone
  // again after TGH_POP_RESET_MS (see popNonces above) so the nonce doesn't
  // sit positive forever — only long enough to play once.
  const prevGroupCounts = useRef<{ project: string | null; counts: Record<string, number> } | null>(null);
  useEffect(() => {
    const counts: Record<string, number> = {};
    for (const g of GROUPS) counts[g.key] = groupedList[g.key].length;
    const prev = prevGroupCounts.current;
    prevGroupCounts.current = { project: selectedProject, counts };
    if (!prev || prev.project !== selectedProject) return;
    for (const g of GROUPS) {
      if (collapsedGroups.has(g.key) && counts[g.key] > prev.counts[g.key]) {
        setPopNonces((p) => ({ ...p, [g.key]: (p[g.key] ?? 0) + 1 }));
        clearPopReset(g.key);
        popResetTimers.current.set(
          g.key,
          setTimeout(() => {
            popResetTimers.current.delete(g.key);
            setPopNonces((p) => (p[g.key] ? { ...p, [g.key]: 0 } : p));
          }, TGH_POP_RESET_MS),
        );
      }
    }
  }, [groupedList, selectedProject, collapsedGroups, clearPopReset]);

  // Flattened header+row sequence the sidebar actually renders — see
  // useAnimatedEntries/useFlipMove above for why this is flat rather than
  // nested per-group fragments: a task moving between grouped sections is
  // then just a position change of the same React key, so it animates as a
  // move instead of unmounting from one section and remounting in another.
  const listEntries = useMemo(
    () => buildListEntries(groupedList, collapsedGroups),
    [groupedList, collapsedGroups],
  );
  const renderedEntries = useAnimatedEntries(listEntries, selectedProject);
  useFlipMove(listRef, selectedProject);
  useScrollShadow(listRef, projectPage);
  // Drag-and-drop reordering of the rail (project-drag.ts), the mouse
  // counterpart to the Ctrl/⌘+Shift+K/J handler below — it positions the rail's
  // items itself for the length of the gesture, hence the `hold` handed to
  // useFlipMove right after.
  const persistProjectOrder = useCallback((id: string, index: number) => {
    window.api.reorderProject(id, index);
  }, []);
  const projectDrag = useProjectDrag(
    railProjectsRef,
    projectList.map((p) => p.id),
    persistProjectOrder,
  );
  // The rail's own project order is never disjoint the way the per-project
  // task list is (it's the same set of projects regardless of selection), so
  // there's no "switched" case to reset on — a stable resetKey is enough.
  // scale: a *keyboard* reorder swaps exactly one pair of neighbors at a time
  // (see the Ctrl+Shift+K/J handler below), so a subtle jump-over/jump-under
  // scale reads clearly — unlike the request list, where several rows can
  // move in one commit. The selected project (the one actually being moved)
  // scales up to a width capped 2px inside the nav rail's own edge (not just
  // its own container's, since a `scale` transform can bleed past a narrow
  // flex child's box) — and since `.project-item` scales from its left edge
  // (styles.css: the item's left margin stays put and it grows rightwards), the
  // room it has to grow into is measured from that edge, not from half a
  // centered growth on either side. Its swapped neighbor gets the exact inverse
  // factor (1 / scaleUp) instead, so the pair's combined scale stays balanced. A
  // drag can cross several neighbors at once, but it never reaches this hook at
  // all: it plays its own motion and holds FLIP off for the commit that lands it.
  useFlipMove(railProjectsRef, null, {
    hold: projectDrag.holdFlip,
    scale: {
      targetWidth: (el, container) => {
        const rail = (container.closest<HTMLElement>('.nav-rail') ?? container).getBoundingClientRect();
        // The item's left edge via `offsetLeft`, not its rect — a rect folds in
        // whatever transform is on it right now (see this hook's header).
        const room = rail.right - 2 - (container.getBoundingClientRect().left + el.offsetLeft);
        const scaleUp = Math.max(1, room / el.offsetWidth);
        return el.classList.contains('active') ? el.offsetWidth * scaleUp : el.offsetWidth / scaleUp;
      },
    },
  });

  // Move the selection through the (inbox-ordered) request list:
  // Ctrl/⌘+↑/↓ (not Shift — that's the project switcher below), or vim-style
  // j/k (the latter ignored while typing in a field). Scoped to the Requests
  // tab so the Codebase tab's own j/k (file tree / search-result navigation)
  // is the only handler that fires there. This and the three handlers below
  // stand down while an overlay holds the keyboard (overlayHoldsKeyboard):
  // switching the selection or the project would swap out the pane behind the
  // scrim, unmounting an open sheet stack, a lightbox, or a confirm along
  // with it.
  useEffect(() => {
    if (projectPage !== 'requests') return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      let dir = 0;
      if (mod && !e.shiftKey && e.key === 'ArrowDown') dir = 1;
      else if (mod && !e.shiftKey && e.key === 'ArrowUp') dir = -1;
      else if (!mod && !e.altKey && (e.key === 'j' || e.key === 'k')) {
        dir = e.key === 'j' ? 1 : -1;
      } else return;
      if (isTypingTarget(e) || overlayHoldsKeyboard()) return;
      const ids = displayOrder.map((t) => t.id);
      if (ids.length === 0) return;
      e.preventDefault();
      setSelected((cur) => {
        const i = cur ? ids.indexOf(cur) : -1;
        if (dir === 1) return ids[Math.min(ids.length - 1, i + 1)];
        return i <= 0 ? ids[0] : ids[i - 1];
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [displayOrder, projectPage]);

  // Switch the current project with Ctrl/⌘+j / Ctrl/⌘+k, or Ctrl/⌘+Shift+↑/↓
  // (the arrow-key analog, since plain Ctrl/⌘+↑/↓ is already taken by
  // request-level navigation above — Shift bumps it up a level, mirroring how
  // j/k already steps from request- to project-level by adding the modifier),
  // walking the nav rail in its sort_order.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (projectId) return; // a project window is pinned to its own project
      const isVim = !e.shiftKey && (e.key === 'j' || e.key === 'k');
      const isArrow = e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp');
      if (!(e.ctrlKey || e.metaKey) || e.altKey || !(isVim || isArrow)) return;
      if ((isArrow && isTypingTarget(e)) || overlayHoldsKeyboard()) return;
      const ids = projectList.map((p) => p.id);
      if (ids.length === 0) return;
      e.preventDefault();
      const i = selectedProject ? ids.indexOf(selectedProject) : -1;
      const dir = e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1;
      const next = dir === 1 ? ids[Math.min(ids.length - 1, i + 1)] : ids[Math.max(0, i - 1)];
      if (next !== selectedProject) selectProject(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [projectList, selectedProject, projects, tasks, projectId]);

  // Reorder the selected project itself (as opposed to switching selection,
  // above) with Ctrl/⌘+Shift+K/J, or Ctrl/⌘+PageUp/PageDown (the arrow-key
  // analog — Page keys rather than ↑/↓ since Ctrl/⌘+↑/↓ and Ctrl/⌘+Shift+↑/↓
  // are already the project switcher above). Persists via the orchestrator,
  // which swaps sort_order with whichever neighbor is adjacent and no-ops at
  // either end; the resulting project:updated events patch `projects` and
  // projectList re-sorts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (projectId) return; // no rail here to reorder (see the switcher above)
      const k = e.key.toLowerCase();
      const isLetter = e.shiftKey && (k === 'k' || k === 'j');
      const isPage = !e.shiftKey && (e.key === 'PageUp' || e.key === 'PageDown');
      if (!(e.ctrlKey || e.metaKey) || e.altKey || !(isLetter || isPage)) return;
      if (isTypingTarget(e) || overlayHoldsKeyboard()) return;
      if (!selectedProject) return;
      e.preventDefault();
      const dir = k === 'j' || e.key === 'PageDown' ? 1 : -1;
      window.api.moveProject(selectedProject, dir);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedProject, projectId]);

  // Step the main tab strip (Requests/Codebase) with Ctrl/⌘+h / Ctrl/⌘+l,
  // or Ctrl/⌘+Shift+←/→ (the arrow-key analog — plain ←/→ is unclaimed
  // and used unprefixed by the request-tab switcher, and Ctrl/⌘+←/→ is that
  // switcher's own modified form, so this one needs Shift on top to stay
  // distinct one level up, mirroring the j/k → Ctrl/⌘+j/k relationship for
  // project switching). Clamps at the ends rather than wrapping, like the
  // request detail tabs' h/l/←/→ navigation.
  //
  // ⌘+H is macOS's "hide the app", but that is an application-menu accelerator
  // and this app runs without one (Menu.setApplicationMenu(null) in
  // src/main/index.ts) — the same reason ⌘+W is ours to implement below rather
  // than something the OS closes the window with. So nothing is shadowed by
  // taking it, and the whole rail reads ⌘ on a Mac.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const isArrow = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key !== 'h' && e.key !== 'l' && !isArrow) return;
      if (isArrow && !e.shiftKey) return;
      if ((isArrow && isTypingTarget(e)) || overlayHoldsKeyboard()) return;
      e.preventDefault();
      const i = visiblePages.findIndex((p) => p.key === projectPage);
      if (i < 0) return;
      const next = e.key === 'l' || e.key === 'ArrowRight' ? i + 1 : i - 1;
      if (next < 0 || next >= visiblePages.length) return;
      setSelectedPage(visiblePages[next].key);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [projectPage, visiblePages]);

  // Step the window's own history with Alt+←/→, the chord browsers and Discord
  // both use, and the same two moves as the title bar's arrows (nav-history.ts).
  // Alt is otherwise unclaimed here, and every neighbouring handler rejects it,
  // so nothing else answers this. It stands down while typing — Alt+← is
  // word-left in a text field on a Mac — and while an overlay holds the
  // keyboard, for the same reason the handlers above do: navigating would
  // unmount the pane the scrim is covering along with the sheet on top of it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (isTypingTarget(e) || overlayHoldsKeyboard()) return;
      e.preventDefault();
      if (e.key === 'ArrowLeft') nav.back();
      else nav.forward();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nav.back, nav.forward]);

  // Remember which PR is open, for this project and across restarts — same shape
  // as the last-selected-request effect above.
  useEffect(() => {
    if (!selectedProject) return;
    setProjects((prev) => {
      const p = prev[selectedProject];
      if (!p || (p.last_selected_pr ?? null) === selectedPr) return prev;
      return { ...prev, [selectedProject]: { ...p, last_selected_pr: selectedPr } };
    });
    window.api.saveLastSelectedPr(selectedProject, selectedPr);
  }, [selectedPr, selectedProject]);

  // Remember which page this project's tab strip is on, in the project row so an
  // app restart reopens it too — same shape as the two effects around it. Stores
  // `selectedPage`, not the possibly-fallen-back `projectPage`: a page hidden by a
  // toggle is still where the project was left.
  useEffect(() => {
    if (!selectedProject) return;
    setProjects((prev) => {
      const p = prev[selectedProject];
      if (!p || (p.last_selected_page ?? 'requests') === selectedPage) return prev;
      return { ...prev, [selectedProject]: { ...p, last_selected_page: selectedPage } };
    });
    window.api.saveLastSelectedPage(selectedProject, selectedPage);
  }, [selectedPage, selectedProject]);

  // Keep the selected request visible in the sidebar list, e.g. after j/k or
  // Ctrl+↑/↓ moves the selection off-screen. No smooth animation — instant jump.
  useEffect(() => {
    if (!selected) return;
    document.getElementById(taskDomId(selected))?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  // Same for the rail's own list, which scrolls once there are more projects
  // than fit: Ctrl/⌘+j/k can step the selection past either end of what's
  // visible — and that list has no scrollbar (styles.css), so nothing else
  // would say where the selection went.
  useEffect(() => {
    if (!selectedProject) return;
    railProjectsRef.current
      ?.querySelector(`[data-flip-key="${selectedProject}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selectedProject]);

  // Restore/track the request list's scroll offset for the current project.
  // Runs whenever the list (re)mounts (entering the Requests tab) or the
  // project changes — both cases where the scroller would otherwise start at
  // the top instead of where this project's list was left.
  useLayoutEffect(() => {
    if (projectPage !== 'requests' || !selectedProject) return;
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = listScrollMemory.current[selectedProject] ?? 0;
    // Debounced so a scroll tick (well above 60Hz on a touchpad) doesn't
    // hammer the DB with a write per pixel — only needs to be right-ish by
    // the time the app quits.
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const onScroll = () => {
      listScrollMemory.current[selectedProject] = el.scrollTop;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => window.api.saveProjectScroll(selectedProject, el.scrollTop), 500);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (saveTimer) clearTimeout(saveTimer);
    };
  }, [projectPage, selectedProject]);

  // Remember the current request as "last open" for its project — both
  // locally (so switching away and back within the session re-selects it, see
  // `selectProject` above) and on project.last_selected_task_id (so an app
  // restart does too). Living on the project row itself means this arrives
  // with the project the next time it's fetched — no separate state to race
  // against listProjects/getProject.
  useEffect(() => {
    if (!selected || !selectedProject) return;
    setProjects((prev) => {
      const p = prev[selectedProject];
      if (!p || p.last_selected_task_id === selected) return prev;
      return { ...prev, [selectedProject]: { ...p, last_selected_task_id: selected } };
    });
    window.api.saveLastSelectedTask(selectedProject, selected);
  }, [selected, selectedProject]);

  // Same idea for the Codebase tab's active file — remember it on the
  // project row so an app restart reopens the same file, not just the same
  // project/tab.
  useEffect(() => {
    if (!codebaseFile || !selectedProject) return;
    setProjects((prev) => {
      const p = prev[selectedProject];
      if (!p || p.codebase_active_file === codebaseFile) return prev;
      // Mirrors the DB write below, which resets codebase_scroll_top to 0
      // for the newly-active file — keep local state in sync so a stale
      // scroll offset can't leak from the previous file into this one.
      return { ...prev, [selectedProject]: { ...p, codebase_active_file: codebaseFile, codebase_scroll_top: 0 } };
    });
    window.api.saveCodebaseActiveFile(selectedProject, codebaseFile);
  }, [codebaseFile, selectedProject]);

  // Toggle one directory's expanded state in the Codebase tab's tree and
  // persist the whole set immediately — a discrete click, not a
  // high-frequency event, so no debounce is needed (unlike the scroll saves
  // above).
  const toggleCodebaseDir = useCallback(
    (path: string) => {
      if (!selectedProject) return;
      setCodebaseExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        window.api.saveCodebaseExpanded(selectedProject, [...next]);
        return next;
      });
    },
    [selectedProject],
  );

  // Pick a file in the Codebase tab's tree — clears any pending search jump so
  // the viewer restores that file's own scroll instead.
  const selectCodebaseFile = useCallback((path: string) => {
    setCodebaseFile(path);
    setCodebaseTarget(null);
  }, []);

  // Open a search hit: show its file and jump to the matched line.
  const openCodebaseHit = useCallback((path: string, line: number) => {
    setCodebaseFile(path);
    setCodebaseTarget((prev) => ({ line, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  // Switch the Codebase tab's revision and persist it, mirroring the DB write
  // for the project row so a re-open lands on the same revision.
  const changeCodebaseRevision = useCallback(
    (revision: string | null) => {
      setCodebaseRevision(revision);
      if (!selectedProject) return;
      setProjects((prev) => {
        const p = prev[selectedProject];
        if (!p || (p.codebase_revision ?? null) === revision) return prev;
        return { ...prev, [selectedProject]: { ...p, codebase_revision: revision } };
      });
      window.api.saveCodebaseRevision(selectedProject, revision);
    },
    [selectedProject],
  );

  const changeCodebaseMetric = useCallback(
    (metric: MetricId) => {
      setCodebaseMetric(metric);
      if (!selectedProject) return;
      setProjects((prev) => {
        const p = prev[selectedProject];
        if (!p || (p.codebase_metric ?? null) === metric) return prev;
        return { ...prev, [selectedProject]: { ...p, codebase_metric: metric } };
      });
      window.api.saveCodebaseMetric(selectedProject, metric);
    },
    [selectedProject],
  );

  // Persist which project is open — the one part of "the opened page" that
  // isn't any single task/project's own data (see settings.ts; the page within
  // the project is project.last_selected_page) — gated
  // on settingsLoaded so this doesn't overwrite the persisted values with
  // pre-load defaults while the startup fetch above is still in flight.
  useEffect(() => {
    if (!settingsLoaded.current || projectId) return;
    window.api.saveSettings({ lastProjectId: selectedProject ?? '' });
  }, [selectedProject, projectId]);

  // Keyboard: 'r' opens a new request, 'c' opens the Config panel (both
  // ignored while typing, and while an overlay holds the keyboard, since a
  // modal's scrim covers the page these act on). Ctrl/⌘-W closes, overlay or
  // not: closing the window is about the window, not the page behind the
  // scrim.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'w') {
        e.preventDefault();
        window.close();
        return;
      }
      if ((e.key !== 'r' && e.key !== 'c') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingTarget(e) || overlayHoldsKeyboard()) return;
      e.preventDefault();
      if (e.key === 'r') requestNewTask();
      else setShowConfig(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedProject]);

  // A project window is titled with its project (the main window keeps the
  // app's own title) — the name the main process spawned it with is only its
  // placeholder, and a rename should reach the title bar too.
  useEffect(() => {
    const name = projectId && projects[projectId]?.name;
    if (name) document.title = name;
  }, [projectId, projects]);

  const tokenOk = token?.present && token.validPrefix;
  // The welcome screen replaces the sidebar and the detail pane, so it is for
  // the main window only: a project window is opened on a project, which means
  // there is one.
  const showWelcome = !projectId && (devWelcome || (projectsLoaded && projectList.length === 0));
  // What the title bar's search box searches (title-search.ts). Two windows
  // publish nothing and keep their title in the strip instead: a project window,
  // which pins its project and so has nowhere to open a result from another one,
  // and a window showing the welcome screen, where there is not yet a project to
  // search.
  usePublishSearchControls(
    useMemo(
      () =>
        projectId || showWelcome
          ? null
          : { tasks, projects, projectId: selectedProject, open: openFound },
      [projectId, showWelcome, tasks, projects, selectedProject, openFound],
    ),
  );
  // Add project is the one rail item with no label under it (it is deliberately
  // smaller than a project, see .rail-add), so its tip is what names it.
  const addTip = useHoverTip('Add project');
  // Below-and-centered rather than the rail's to-the-right default: the item
  // sits in the status bar now, where a tip to its right would cover the items
  // beside it. There is never room under the bar, so the tip goes above the
  // icon every time (see hover-tip.tsx).
  const configTip = useHoverTip(
    `${tokenOk ? 'Configuration' : 'No agent signed in: open Accounts'} (Ctrl/⌘-click or middle-click to open in a new window)`,
    { placement: 'below', align: 'center' },
  );
  // The sidebar highlight tracks `selected` urgently; the detail pane renders
  // off a deferred copy so the (heavy) RequestDetail re-render doesn't block the
  // highlight paint. While they differ, we're mid-switch → show a loading hint.
  const detailSelected = useDeferredValue(selected);
  const current = detailSelected ? tasks[detailSelected] : null;
  const switching = selected !== detailSelected;

  return (
    <div className="layout">
      {/* A project window is the sidebar + content alone: its project is pinned,
          so the rail would only offer places it can't go. */}
      {!projectId && (
        <nav className="nav-rail">
          <div className="rail-logo">
            <LogoIcon />
          </div>
          <div className="rail-scroll-wrap" ref={railFadeRef}>
            <div className="rail-scroll" ref={railScrollRef}>
              <div className="rail-projects" ref={railProjectsRef}>
                {projectList.map((p) => (
                  <RailProject
                    key={p.id}
                    project={p}
                    active={selectedProject === p.id}
                    dragging={projectDrag.dragging === p.id}
                    ctxTarget={projectMenu?.projectId === p.id}
                    running={runningCounts.get(p.id) ?? 0}
                    unread={unreadProjects.has(p.id)}
                    onMouseDown={(e) => {
                      if (e.button === 1) e.preventDefault(); // no middle-click autoscroll
                      projectDrag.onMouseDown(e, p.id);
                    }}
                    // The click that ends a drag is the human letting go of a project
                    // they were reordering, not asking to switch to it.
                    onClick={(e) => {
                      if (projectDrag.consumeClick()) return;
                      if (e.ctrlKey || e.metaKey) window.api.openProjectWindow(p.id, p.name);
                      else selectProject(p.id);
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) window.api.openProjectWindow(p.id, p.name);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault(); // and so the main process's native menu stays away
                      setProjectMenu({ projectId: p.id, x: e.clientX, y: e.clientY });
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
          {/* Outside the scroller above, so it stays put at the bottom of the
              project list however far that list is scrolled — it is an action on
              the list rather than a member of it (see .rail-add). */}
          <button
            className="rail-item rail-add"
            aria-label="Add project"
            {...addTip.triggerProps}
            onClick={() => {
              addTip.hide();
              setShowNewProject(true);
            }}
          >
            <span className="rail-avatar rail-avatar-add" ref={addTip.anchorRef}>
              <PlusIcon />
            </span>
            {addTip.tip}
          </button>
        </nav>
      )}

      {/* The status bar: one card across the foot of the rail and the sidebar
          both, holding the items that used to be the rail's bottom cluster. It
          is positioned rather than laid out because the two columns it crosses
          are not siblings: the sidebar is inside .workspace. So its width is
          the rail plus the current sidebar width, less the inset it keeps on
          either side. The rail reserves its height as padding and the sidebar's
          lists scroll on under it. A project window has no rail and no cluster,
          hence no bar either. */}
      {!projectId && (
        <div className="status-bar" style={{ width: RAIL_W + sidebarW - 2 * STATUS_BAR_INSET }}>
          {/* The bar's own items, against its left edge, in front of the
              container overview at the far right. */}
          <div className="status-bar-items">
            {/* Claude login is Configuration's first section, so the item that
                opens it shows the missing-token warning the Token item used to:
                a tinted icon with a dot beside it. */}
            <button
              className={`rail-item rail-config${tokenOk ? '' : ' needs-login'}`}
              {...configTip.triggerProps}
              onClick={(e) => {
                configTip.hide();
                if (e.ctrlKey || e.metaKey) window.api.openConfigWindow();
                else setShowConfig(true);
              }}
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onAuxClick={(e) => {
                if (e.button === 1) window.api.openConfigWindow();
              }}
            >
              <span className="rail-icon">
                <GearIcon />
              </span>
              <span className="rail-label">Config</span>
              {configTip.tip}
            </button>
            <UsageBars onOpenLogin={() => setShowConfig(true)} />
          </div>
          {/* Kept out of the group above so it sits at the right end of the bar
              rather than beside that group at the left end. */}
          <ContainerStatus projects={projects} />
        </div>
      )}

      <div className={`workspace${projectId ? ' no-rail' : ''}`}>
        {showWelcome ? (
          /* A fresh install: no projects, so no requests either — the sidebar
             would head an empty list "Requests" and the pane beside it would
             say to create a project. Say that once, properly, instead. */
          <WelcomeScreen
            tokenOk={!!tokenOk}
            onAddProject={() => setShowNewProject(true)}
            onOpenConfig={() => setShowConfig(true)}
          />
        ) : (
          <>
            <aside className="sidebar" style={{ width: sidebarW, flexBasis: sidebarW }}>
              <div className="side-head" ref={setSideHead}>
                {selectedProject && projects[selectedProject] ? (
                  <button
                    className={`side-head-title side-head-menu${headMenu ? ' open' : ''}`}
                    ref={setSideHeadTitle}
                    aria-haspopup="menu"
                    aria-expanded={!!headMenu}
                    onMouseDown={() => {
                      headMenuWasOpen.current = !!headMenu;
                    }}
                    onClick={(e) => {
                      if (headMenuWasOpen.current) {
                        headMenuWasOpen.current = false;
                        return;
                      }
                      // Pinned to the button's own bottom-left corner, so the
                      // menu hangs directly under the name it acts on wherever
                      // the sidebar's width has put that name.
                      const r = e.currentTarget.getBoundingClientRect();
                      setHeadMenu({ projectId: selectedProject, x: r.left, y: r.bottom });
                    }}
                  >
                    <span className="brand">{projects[selectedProject].name}</span>
                    <ChevronIcon className={`side-head-caret${headMenu ? ' open' : ''}`} />
                  </button>
                ) : (
                  /* No project selected: the list is every project's requests,
                     so the head names that instead and has nothing to drop
                     down. */
                  <span className="side-head-title" ref={setSideHeadTitle}>
                    <span className="brand">{selectedProject ? projects[selectedProject]?.name : 'Requests'}</span>
                  </span>
                )}
                <NewRequestButton
                  row={sideHead}
                  title={sideHeadTitle}
                  disabled={!selectedProject}
                  onNew={requestNewTask}
                  onNewWindow={requestNewTaskWindow}
                />
              </div>

              <div className="project-tabs">
                {visiblePages.map((p) => (
                  <button
                    key={p.key}
                    className={`project-tab ${projectPage === p.key ? 'active' : ''}`}
                    title={p.label}
                    onClick={() => setSelectedPage(p.key)}
                  >
                    <p.icon />
                    <span className="project-tab-label">{p.label}</span>
                  </button>
                ))}
              </div>

              {/* Its own boundary, not the detail pane's: the tree suspending must
                  not take the sidebar's own frame down with it (and without a
                  boundary here it would reach the window root and blank it). */}
              {projectPage === 'codebase' && (
                <Suspense fallback={null}>
                  <CodebaseSearch
                    key={selectedProject}
                    projectId={selectedProject}
                    revision={codebaseRevision}
                    onRevisionChange={changeCodebaseRevision}
                    metric={codebaseMetric}
                    onMetricChange={changeCodebaseMetric}
                    shading={codebaseShading}
                    onShadingChange={changeCodebaseShading}
                    onOpen={openCodebaseHit}
                  >
                    <CodebaseTree
                      projectId={selectedProject}
                      revision={codebaseRevision}
                      selectedFile={codebaseFile}
                      onSelectFile={selectCodebaseFile}
                      expanded={codebaseExpanded}
                      onToggle={toggleCodebaseDir}
                      metric={codebaseMetric}
                      shading={codebaseShading}
                    />
                  </CodebaseSearch>
                </Suspense>
              )}

              {/* Its own boundary and Suspense, like the Codebase tree's: `gh` failing
                  (or the chunk still loading) must not take the sidebar's frame with it. */}
              {projectPage === 'prs' && currentProject && (
                <ErrorBoundary label="pull request list" resetKey={currentProject.id}>
                  <Suspense fallback={null}>
                    <PrList
                      key={currentProject.id}
                      project={currentProject}
                      selected={selectedPr}
                      onSelect={setSelectedPr}
                    />
                  </Suspense>
                </ErrorBoundary>
              )}

              {projectPage === 'requests' && (
                <ul className="task-list" ref={listRef}>
                  {list.length === 0 && (
                    <li className="empty">
                      {projectList.length === 0 ? 'Create a project to get started.' : 'No tasks yet.'}
                    </li>
                  )}
                  {renderedEntries.map((e) =>
                    e.kind === 'header' ? (
                      <li
                        key={e.key}
                        data-flip-key={e.key}
                        className={`task-group-header ${e.collapsed ? 'collapsed' : ''} ${e.exiting ? 'exiting' : ''} ${e.noAnim ? 'no-anim' : ''}`}
                        title={e.collapsed ? 'Click to expand' : 'Click to collapse'}
                        onClick={() => toggleGroup(e.groupKey)}
                      >
                        {/* keyed by the pop nonce: an arrival remounts this span, which
                            replays the tgh-pop keyframe; nonce 0 (no arrival yet) skips
                            the class so the initial mount doesn't pop */}
                        <span
                          key={popNonces[e.groupKey] ?? 0}
                          className={`tgh-inner ${(popNonces[e.groupKey] ?? 0) > 0 ? 'tgh-pop' : ''}`}
                        >
                          <ChevronIcon className={`tgh-chevron ${e.collapsed ? '' : 'open'}`} />
                          {e.label}
                          {/* keyed by count so a change while collapsed remounts it
                              and replays its scale-in (see .tgh-count in styles.css) */}
                          {e.collapsed && (
                            <span className="tgh-count" key={e.count}>
                              {e.count}
                            </span>
                          )}
                        </span>
                      </li>
                    ) : (
                      <RequestRow
                        key={e.key}
                        task={e.task}
                        isSelected={selected === e.task.id}
                        exiting={e.exiting}
                        noAnim={e.noAnim}
                        onSelect={selectRow}
                        onOpenWindow={openRowWindow}
                        onContextMenu={openRowMenu}
                        menuOpen={rowMenu?.taskId === e.task.id}
                        renaming={renamingId === e.task.id}
                        onRenameDone={finishRename}
                      />
                    ),
                  )}
                </ul>
              )}
            </aside>

            <div className="resizer" onMouseDown={startResize} title="Drag to resize" />

            <main className={`detail ${switching ? 'switching' : ''}`}>
              <ServerCrashBanner />
              {failure.node}

              {!tokenOk && (
                <div className="banner" onClick={() => setShowConfig(true)}>
                  No agent signed in. Tasks can’t run. Click to add an account.
                </div>
              )}

              {/* Scoped to the detail pane so a request that can't render — a bad
                  diff, a bad migration — leaves the sidebar and the rail usable;
                  picking another request (or page) is a working way out, so that
                  selection is the reset key. */}
              <ErrorBoundary
                label={PROJECT_PAGES.find((p) => p.key === projectPage)?.boundary ?? 'request'}
                resetKey={`${projectPage}:${projectPage === 'prs' ? selectedPr : selected}`}
              >
                <Suspense fallback={<PaneLoading />}>
                  {projectPage === 'prs' &&
                    (currentProject && selectedPr != null ? (
                      <PrDetail key={`${currentProject.id}:${selectedPr}`} project={currentProject} number={selectedPr} />
                    ) : (
                      <div className="placeholder">Select a pull request.</div>
                    ))}

                  {projectPage === 'codebase' && (
                    <CodebaseFileView
                      projectId={selectedProject}
                      filePath={codebaseFile}
                      revision={codebaseRevision}
                      initialScrollTop={selectedProject ? projects[selectedProject]?.codebase_scroll_top : null}
                      targetLine={codebaseTarget?.line ?? null}
                      targetNonce={codebaseTarget?.nonce ?? 0}
                    />
                  )}

                  {projectPage === 'requests' && (
                    <>
                      {switching && <PaneLoading />}

                      {current && isDraft(current) && (
                        <DraftDetail
                          key={current.id}
                          task={current}
                          autoFocusTitle={current.id === freshDraftId}
                        />
                      )}
                      {current && !isDraft(current) && <RequestDetail key={current.id} task={current} />}

                      {/* The pane with nothing in it is a project's chalkboard —
                          it carries the "select a request" guidance itself, and
                          keyed by project so switching loads that project's own
                          slate rather than re-pointing this one at it. */}
                      {!current &&
                        (selectedProject ? (
                          <Chalkboard key={selectedProject} projectId={selectedProject} />
                        ) : (
                          <div className="placeholder">Create a project to get started.</div>
                        ))}
                    </>
                  )}
                </Suspense>
              </ErrorBoundary>
            </main>
          </>
        )}
      </div>

      {/* Right-clicking a request row — see rowMenuItems above. */}
      {rowMenu && tasks[rowMenu.taskId] && (
        <ContextMenu
          x={rowMenu.x}
          y={rowMenu.y}
          onClose={closeRowMenu}
          items={rowMenuItems(tasks[rowMenu.taskId], askRowConfirm, startRename, rowMenu.live)}
        />
      )}

      {/* The sidebar title's dropdown — see headMenuItems above. */}
      {headMenu && projects[headMenu.projectId] && (
        <ContextMenu
          x={headMenu.x}
          y={headMenu.y}
          onClose={closeHeadMenu}
          items={headMenuItems(headMenu.projectId, openProjectFolder, openProjectTerminal, setProjectSettingsFor)}
        />
      )}

      {/* Right-clicking a project in the nav rail — see projectMenuItems above. */}
      {projectMenu && projects[projectMenu.projectId] && (
        <ContextMenu
          x={projectMenu.x}
          y={projectMenu.y}
          onClose={closeProjectMenu}
          items={projectMenuItems(
            projects[projectMenu.projectId],
            freezeTargets.get(projectMenu.projectId) ?? NO_FREEZE_TARGETS,
            openProjectFolder,
            openProjectTerminal,
            setProjectSettingsFor,
            askProjectConfirm,
          )}
        />
      )}

      {/* The row menu's Abandon/Delete, confirmed. The row right-clicked isn't
          necessarily the one on screen, so both name the request they mean. */}
      {rowConfirm && tasks[rowConfirm.taskId] && (
        <ConfirmDialog
          title={
            rowConfirm.kind === 'abandon'
              ? 'Abandon this request?'
              : isDraft(tasks[rowConfirm.taskId])
                ? 'Delete this draft?'
                : 'Delete this request?'
          }
          confirmLabel={rowConfirm.kind === 'abandon' ? 'Abandon' : 'Delete'}
          /* Abandon throws nothing away and the same menu undoes it, so red
             would announce a risk that isn't there. */
          tone={rowConfirm.kind === 'abandon' ? 'primary' : 'danger'}
          busy={rowConfirmBusy}
          busyLabel={rowConfirm.kind === 'abandon' ? 'Abandoning…' : 'Deleting…'}
          onConfirm={runRowConfirm}
          onCancel={() => setRowConfirm(null)}
        >
          <p>
            {rowConfirm.kind === 'abandon' ? (
              <>
                Greenhouse gives up on <RequestName task={tasks[rowConfirm.taskId]} /> and stops
                its container. Nothing is deleted — the workspace, the branch and the whole
                conversation stay, and Unabandon puts it back.
              </>
            ) : isDraft(tasks[rowConfirm.taskId]) ? (
              <>
                The draft <RequestName task={tasks[rowConfirm.taskId]} /> and everything in it will
                be removed.
              </>
            ) : (
              <>
                This permanently removes <RequestName task={tasks[rowConfirm.taskId]} />, its
                container, its workspace clone, and all review comments. The host repo is not
                affected. This cannot be undone.
              </>
            )}
          </p>
          {rowConfirmError && <p className="repo-check bad">✕ {rowConfirmError}</p>}
        </ConfirmDialog>
      )}

      {/* The project menu's Delete project, confirmed — the same question the
          settings modal's Danger zone asks, since it is the same delete. */}
      {projectConfirm && projects[projectConfirm] && (
        <ProjectDeleteConfirm
          project={projects[projectConfirm]}
          requestCount={requestCounts.get(projectConfirm) ?? 0}
          busy={projectConfirmBusy}
          error={projectConfirmError}
          onConfirm={runProjectConfirm}
          onCancel={() => setProjectConfirm(null)}
        />
      )}

      {/* No fallback: a modal appears on a click, and one frame of an empty
          scrim on the way in would read worse than the modal arriving whole. */}
      <Suspense fallback={null}>
        {showConfig && <ConfigSettings onClose={() => setShowConfig(false)} />}
        {showNewProject && (
          <NewProjectModal
            onClose={() => setShowNewProject(false)}
            onCreated={(id) => {
              selectProject(id);
              setShowNewProject(false);
            }}
          />
        )}
        {projectSettingsFor && projects[projectSettingsFor] && (
          <ProjectSettingsModal
            project={projects[projectSettingsFor]}
            requestCount={requestCounts.get(projectSettingsFor) ?? 0}
            onClose={() => setProjectSettingsFor(null)}
          />
        )}
      </Suspense>
    </div>
  );
}
