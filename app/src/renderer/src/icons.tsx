import React from 'react';

// Custom line icons for the nav rail. Stroke uses currentColor so each icon
// inherits its rail-item's state color (muted → text on hover/active).

// App mark: a greenhouse pane (rounded glass panel) with a sprout growing
// inside — replaces the old plain 🌱 emoji with a bespoke vector logo in the
// same line-icon language as the rest of the rail.
export function LogoIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* glasshouse pane */}
      <path d="M12 2.5 21 8v13H3V8Z" />
      {/* roof ridge / center mullion */}
      <path d="M12 2.5V9" />
      {/* sprout: stem + two curling leaves */}
      <path d="M12 21v-8" />
      <path d="M12 15c0-2.2 1.8-4 4-4-0.4 2.4-2 4-4 4Z" />
      <path d="M12 17c0-2.2-1.8-4-4-4 0.4 2.4 2 4 4 4Z" />
    </svg>
  );
}

// Configuration nav-rail icon: a gear.
export function GearIcon(): React.ReactElement {
  return (
    <svg
      className="rail-svg"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  );
}

// Token nav-rail icon: a key, for when a valid Claude token is present.
export function TokenIcon(): React.ReactElement {
  return (
    <svg
      className="rail-svg"
      viewBox="0 0 24 24"
      width="19"
      height="19"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="15" r="3.5" />
      <path d="M10.5 12.5 19 4" />
      <path d="M16 7l2.5 2.5" />
      <path d="M19 4l2 2" />
    </svg>
  );
}

// Token nav-rail icon: a triangular alert, for when no valid Claude token is
// set — same key silhouette would read as "fine", so this swaps to a
// distinct warning mark instead of just recoloring one glyph.
export function TokenMissingIcon(): React.ReactElement {
  return (
    <svg
      className="rail-svg"
      viewBox="0 0 24 24"
      width="19"
      height="19"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3.5 21.5 20h-19Z" />
      <path d="M12 9.5v5" />
      <circle cx="12" cy="17.2" r="0.15" fill="currentColor" />
    </svg>
  );
}

// Add-project nav-rail icon: a plain plus, Discord-style "add a server".
export function PlusIcon(): React.ReactElement {
  return (
    <svg
      className="rail-svg"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  );
}

// Project-tab icon: angle brackets, for the "Codebase" page.
export function CodeIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 6 3 12l6 6" />
      <path d="M15 6l6 6-6 6" />
    </svg>
  );
}

// Project-tab icon: an inbox tray, for the "Requests" page.
export function InboxIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 12h4l2 3h4l2-3h4" />
      <path d="M4 12 5.5 5h13L20 12v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1Z" />
    </svg>
  );
}

// Project-tab icon: a heartbeat/pulse line, for the "Insights" page.
export function PulseIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 12h4l2-6 4 12 2-6h6" />
    </svg>
  );
}

// Codebase-search field icon: a magnifying glass.
export function SearchIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

// Folder-picker button icon, used next to path inputs to open the OS directory
// chooser. Also the Codebase tree's collapsed-directory glyph.
export function FolderIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6a1 1 0 0 1 1-1h4l2 2h8a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6Z" />
    </svg>
  );
}

// Codebase tree's expanded-directory glyph — same folder silhouette, drawn
// with the front flap swung open so an expanded row reads differently from a
// collapsed one at a glance (not just via the chevron).
export function FolderOpenIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6a1 1 0 0 1 1-1h4l2 2h7a1 1 0 0 1 1 1v1H7l-2.5 8H3V6Z" />
      <path d="M4.5 9h16l-2 8H2.5Z" />
    </svg>
  );
}

// Codebase tree's expand/collapse toggle — a plain right-pointing chevron,
// rotated 90° via the `.open` CSS class instead of swapping icons.
export function ChevronIcon(props: { className?: string }): React.ReactElement {
  return (
    <svg
      className={props.className}
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 5l7 7-7 7" />
    </svg>
  );
}

// Codebase tree's generic file glyph — a dog-eared page, for any file whose
// extension doesn't map to a more specific icon below.
export function FileIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 2.5h8l4 4V21a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z" />
      <path d="M14 2.5V7h4" />
    </svg>
  );
}

// Codebase tree file glyph for images (png/jpg/svg/…): a framed landscape.
export function FileImageIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 2.5h8l4 4V21a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z" />
      <path d="M14 2.5V7h4" />
      <circle cx="10" cy="12" r="1.2" />
      <path d="M6.5 18.5 10 14l2.5 2.8L15 14l3.5 4.5" />
    </svg>
  );
}

// Codebase tree file glyph for prose/docs (md/txt/…): a page with text rules.
export function FileTextIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 2.5h8l4 4V21a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z" />
      <path d="M14 2.5V7h4" />
      <path d="M8 13h8M8 16.5h8M8 9.5h4" />
    </svg>
  );
}

// Activity feed icon for a 'text' step (the agent's own prose) — a speech
// bubble with a typing ellipsis, replacing the old 💬 emoji. Kept visually
// distinct (a filled tail + dots) from the other three activity icons since
// it's meant to read with more contrast — see ActItem's `.act-icon-strong`.
export function ThoughtIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="4.5" width="17" height="11" rx="2.5" />
      <path d="M9 15.5v3.3l4.2-3.3" />
      <circle cx="9" cy="10" r="0.6" fill="currentColor" stroke="none" />
      <circle cx="12" cy="10" r="0.6" fill="currentColor" stroke="none" />
      <circle cx="15" cy="10" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

// Activity feed icon for a 'tool' step: a wrench, replacing the old 🔧 emoji.
export function ToolActivityIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.02-3.02a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94Z" />
    </svg>
  );
}

// Activity feed icon for a 'result' step (tool output folding back into the
// conversation): a corner-down-right arrow, replacing the old ↳ glyph.
export function ResultActivityIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 4v7a4 4 0 0 0 4 4h12" />
      <path d="M15 10l5 5-5 5" />
    </svg>
  );
}

// Activity feed icon for a 'done' step (turn finished): a checkmark,
// replacing the old ✓ glyph.
export function DoneActivityIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}
