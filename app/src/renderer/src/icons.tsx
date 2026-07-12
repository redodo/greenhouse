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

// Requests: a request/document arriving into an inbox tray (incoming arrow +
// tray with an open "mouth"). Mirrors the old 📥 semantics, bespoke to the app.
export function RequestsIcon(): React.ReactElement {
  return (
    <svg
      className="rail-svg"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* tray body */}
      <path d="M20 13v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4" />
      {/* tray mouth: flaps dipping to the opening */}
      <path d="M4 13h4l1.5 2.5h5L16 13h4" />
      {/* incoming arrow dropping in */}
      <path d="M12 3v7" />
      <path d="M9 7l3 3 3-3" />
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

// Folder-picker button icon, used next to path inputs to open the OS directory
// chooser.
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
