import React from 'react';

// Custom line icons for the nav rail. Stroke uses currentColor so each icon
// inherits its rail-item's state color (muted → text on hover/active).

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
