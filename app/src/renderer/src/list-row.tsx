import React from 'react';

// One row of a sidebar list. Extracted from `RequestRow` (App.tsx) when the GitHub
// PRs page arrived needing the identical row — a dot, a title, a right-aligned
// timestamp — rather than forking forty lines of JSX and its CSS.
//
// The one thing to be careful about, and why this stays a plain function with
// primitive props: the request list's rows are memoized *because* `task:updated`
// fires per streamed output chunk (see RequestRow), so every prop here has to be
// referentially stable for that memoization to bail out in the common case. Keep
// this taking strings/bools and callbacks the caller has already `useCallback`ed.

export type ListRowProps = {
  id: string; // DOM id, so the caller can scrollIntoView its selection
  flipKey: string; // FLIP move animation key (see useFlipMove in App.tsx)
  title: React.ReactNode;
  when: string;
  // A spinner in place of the dot, for a row whose work is actively running.
  spinner?: boolean;
  dotColor?: string;
  unread?: boolean;
  muted?: boolean; // finished/abandoned/closed — dimmed, not hidden
  selected: boolean;
  exiting: boolean;
  noAnim: boolean;
  title2?: string; // the row's `title` attribute (hover tooltip)
  onSelect: () => void;
  // Ctrl/⌘-click or middle-click → open in a new window (a request popout, a PR
  // popout). Omitted where there is no window to open.
  onOpenWindow?: () => void;
  // Right-click. Omitted where the row has no per-row actions (the PRs list),
  // leaving the native Electron menu to handle the event as before.
  onContextMenu?: (e: React.MouseEvent) => void;
  // This row is the one a context menu is currently open on. The pointer has
  // left it for the menu by then, so its hover fill is gone — this keeps the
  // row marked for as long as the menu it opened is up (see `.task-item.ctx-target`).
  menuOpen?: boolean;
};

export default function ListRow({
  id,
  flipKey,
  title,
  when,
  spinner,
  dotColor,
  unread,
  muted,
  selected,
  exiting,
  noAnim,
  title2,
  onSelect,
  onOpenWindow,
  onContextMenu,
  menuOpen,
}: ListRowProps): React.ReactElement {
  return (
    <li
      id={id}
      data-flip-key={flipKey}
      className={`task-item ${selected ? 'active' : ''} ${muted ? 'resolved' : ''} ${exiting ? 'exiting' : ''} ${noAnim ? 'no-anim' : ''} ${menuOpen ? 'ctx-target' : ''}`}
      title={title2}
      onClick={(e) => {
        if (onOpenWindow && (e.ctrlKey || e.metaKey)) onOpenWindow();
        else onSelect();
      }}
      onMouseDown={(e) => e.button === 1 && e.preventDefault()} // no middle-click autoscroll
      onAuxClick={(e) => {
        if (e.button === 1) onOpenWindow?.();
      }}
      onContextMenu={onContextMenu}
    >
      <div className="ti-row1">
        {spinner ? (
          <span className="dot dot-spinner" aria-hidden />
        ) : (
          <span className="dot" style={{ background: dotColor ?? '#888' }} />
        )}
        <span className={`ti-title ${unread ? 'unread' : ''}`}>{title}</span>
        <span className="ti-date">{when}</span>
      </div>
    </li>
  );
}
