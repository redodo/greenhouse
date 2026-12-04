import React, { useId } from 'react';

// Custom line icons for the nav rail. Stroke uses currentColor so each icon
// inherits its rail-item's state color (muted → text on hover/active).

// App mark: a greenhouse with a sprout inside, drawn as one uniform stroke to
// match the logo artwork. It keeps SVG's default miter join, unlike the round
// joins of the other icons here, because the leaf tips are pointed; every
// stroke end lies inside another stroke, so the cap style never shows.
// app/resources/icon.svg draws the same paths for the app icon.
export function LogoIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      aria-hidden="true"
    >
      {/* glasshouse */}
      <path d="M12 21.47H4.61A1.74 1.74 0 0 1 2.87 19.73V8.76A1.32 1.32 0 0 1 3.5 7.63L11.55 2.66A0.86 0.86 0 0 1 12.45 2.66L20.5 7.63A1.32 1.32 0 0 1 21.13 8.76V19.73A1.74 1.74 0 0 1 19.39 21.47Z" />
      {/* stem and right leaf in one path, then the left leaf, which meets the stem lower down */}
      <path d="M12 21.47V14.41C12 12.21 13.84 9.34 17.38 9.34C17.38 15.04 12 13.58 12 17.4" />
      <path d="M12 16.26C12 15.43 11.32 10.45 6.31 10.45C6.31 16.69 12 14.33 12 19" />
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

// The kind of a container, in the title bar's overview (ContainerStatus.tsx):
// "LSP" set as a word, which is what a language server is called everywhere else
// in this UI (.greenhouse/lsp.json, the peek's own errors). Heavier than the
// stroke icons beside it because three letters at 15px need the weight to read
// at all. Drawn as <text> rather than as outlines so it takes the interface font
// and the theme's colour like everything else.
export function LspIcon(): React.ReactElement {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
      <text
        x="12"
        y="12.5"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize="10.5"
        fontWeight="800"
        letterSpacing="-0.3"
        fill="currentColor"
      >
        LSP
      </text>
    </svg>
  );
}

// Status-bar icon for the running-container overview (ContainerStatus.tsx): a
// shipping container, drawn as the box every container runtime draws for itself
// a rounded rectangle with its corrugation as two interior verticals. At 18px
// the two lines are what tell it apart from the plain frames NewWindowIcon and
// TerminalIcon use, so they keep the column's stroke weight rather than being
// hairlines.
export function ContainersIcon(): React.ReactElement {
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
      <rect x="3" y="6" width="18" height="12" rx="2" />
      <path d="M9.5 6v12" />
      <path d="M14.5 6v12" />
    </svg>
  );
}

// Claude Code version icon: an up arrow in a circle, for Configuration → Claude
// Code's update-available state (ClaudeCodeUpdate.tsx).
export function UpdateIcon(): React.ReactElement {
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
      <circle cx="12" cy="12" r="9" />
      <path d="M12 16V8" />
      <path d="M8.5 11.5 12 8l3.5 3.5" />
    </svg>
  );
}

// Claude Code version icon for "installed version is current": the same circle
// as UpdateIcon with a checkmark in it, so the card distinguishes up-to-date
// from update-available at a glance (ClaudeCodeUpdate.tsx).
export function VersionCurrentIcon(): React.ReactElement {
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
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12.3l2.7 2.7L16 9.7" />
    </svg>
  );
}

// Claude Code version icon for "we don't know": the check is a claim
// we can't make while the check is in flight, has failed, or the sandbox image
// has never been built — so the circle gets a question mark instead.
export function VersionUnknownIcon(): React.ReactElement {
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
      <circle cx="12" cy="12" r="9" />
      <path d="M9.7 9.4a2.4 2.4 0 1 1 3.4 2.2c-.7.4-1.1 1-1.1 1.7v.4" />
      {/* A hairline circle stroked with the 1.7 width renders the dot as a
          sub-pixel smudge, visibly dimmer than the strokes around it — draw it
          as a filled disc of that same width instead. */}
      <circle cx="12" cy="16.6" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

// Add-project nav-rail icon: a plain plus, Discord-style "add a server". Also
// the New request button's glyph (NewRequestButton.tsx), which draws it smaller
// to sit on a 12px line.
export function PlusIcon({ size = 20 }: { size?: number } = {}): React.ReactElement {
  return (
    <svg
      className="rail-svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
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

// Shortkeys icon: a keyboard, a key row of dots over a spacebar. Drawn at 15px,
// the size the title bar's buttons share (MenuIcon above, .titlebar-btn in
// styles.css), since that strip is where it sits (Shortkeys.tsx).
export function ShortkeysIcon(): React.ReactElement {
  return (
    <svg
      className="rail-svg"
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="5.5" width="20" height="13" rx="2.5" />
      {/* keys: near-zero-length strokes, rendered as dots by strokeLinecap="round"
          (`h.01` rather than a literal `h0` — a truly empty subpath is allowed to
          paint nothing) */}
      <path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01" />
      {/* spacebar */}
      <path d="M7.5 14.5h9" />
    </svg>
  );
}

// Two-toned theme icon: a disc split on its diagonal, one half filled, for the
// title bar button that opens the two-tone picker (TwoTonePicker.tsx). 15px,
// like ShortkeysIcon beside it.
export function TwoToneIcon(): React.ReactElement {
  return (
    <svg
      className="rail-svg"
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M18.36 5.64A9 9 0 0 1 5.64 18.36Z" fill="currentColor" />
    </svg>
  );
}

// Sun and moon for the knob of the theme popover's mode switch (ModeSwitch in
// TwoTonePicker.tsx), which sizes them; each is the mode in effect.
export function SunIcon(): React.ReactElement {
  return (
    <svg
      className="rail-svg"
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
    </svg>
  );
}

export function MoonIcon(): React.ReactElement {
  return (
    <svg
      className="rail-svg"
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />
    </svg>
  );
}

// "No newline at end of file" marker: a circle with a minus, shown at the end
// of the last line of a file that lacks a trailing newline (code + diff views).
export function NoNewlineIcon(): React.ReactElement {
  return (
    <svg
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
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12h8" />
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

// Project-tab icon: a pull request — a branch merging back into a trunk, GitHub's
// own glyph for it, so the "GitHub PRs" page reads as the thing it lists.
export function PullRequestIcon(): React.ReactElement {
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
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <circle cx="18" cy="18" r="2.5" />
      <path d="M6 8.5v7" />
      <path d="M18 15.5V9a3 3 0 0 0-3-3h-3" />
      <path d="M14.5 3.5 12 6l2.5 2.5" />
    </svg>
  );
}

// Selection action: add the selected code to a request. The inbox tray above,
// so it reads as the same "a request" the Requests tab's icon means, with a plus
// feeding into it.
export function AddToRequestIcon(): React.ReactElement {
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
      <path d="M3 14h4l1.5 2.5h7L17 14h4" />
      <path d="M3 14v5a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-5" />
      <path d="M12 3v8" />
      <path d="M8 7h8" />
    </svg>
  );
}

// "Open in editor", on a file header anywhere code is shown (open-in-editor.tsx):
// the arrow leaving the frame, which every desktop reads as "this opens outside
// the app" — here, in the human's own editor rather than in a sheet.
export function OpenExternalIcon(): React.ReactElement {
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
      <path d="M14 4h6v6" />
      <path d="M20 4l-8 8" />
      <path d="M19 14.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h4.5" />
    </svg>
  );
}

// Review affordance for a comment on something coarser than a line — a whole
// file, a whole commit (review-view.md §2). A speech bubble rather than the
// line gutter's bare "+", since it sits among labelled controls (the file
// header, a commit row) where a lone plus would read as "add a file".
export function CommentIcon(): React.ReactElement {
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
      <path d="M20 4H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3v4l4-4h9a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1Z" />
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

// A check mark: the "on" mark of a toggle such as the title bar search's
// "Current project". Drawn in currentColor, so it takes the label's colour.
export function CheckIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 16 16"
      width="11"
      height="11"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 8.5 6.5 12 13 4.5" />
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

// The composer's add-a-context-directory button: FolderIcon's outline with a
// plus centred in the folder's body.
export function FolderPlusIcon(): React.ReactElement {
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
      <path d="M12 10.5v5M9.5 13h5" />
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

// Git-branch glyph for the Codebase tab's revision picker: two nodes on a line
// with a fork between them.
export function BranchIcon(props: { className?: string }): React.ReactElement {
  return (
    <svg
      className={props.className}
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
      <circle cx="6" cy="4" r="2" />
      <circle cx="6" cy="20" r="2" />
      <circle cx="18" cy="7" r="2" />
      <path d="M6 6v12" />
      <path d="M18 9c0 4-6 3-6 7" />
    </svg>
  );
}

// Git-commit glyph (a node on a line) for the timeline's commit changelog row.
export function CommitIcon(props: { className?: string }): React.ReactElement {
  return (
    <svg
      className={props.className}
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
      <circle cx="12" cy="12" r="3.5" />
      <path d="M12 2v6.5" />
      <path d="M12 15.5V22" />
    </svg>
  );
}

// Check-in-a-circle glyph for the timeline's "adopted / merged" integration
// event — the moment the task's work lands back in the human's repo.
export function IntegratedIcon(props: { className?: string }): React.ReactElement {
  return (
    <svg
      className={props.className}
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
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 12.5l2.5 2.5 4.5-5.5" />
    </svg>
  );
}

// The two glyphs the welcome screen's prerequisite list needs beside
// IntegratedIcon's check: a warning triangle for a tool that is installed but
// not set up yet, and a struck-through circle for one that isn't installed at
// all. Both take a className so the row can color them, and both differ in
// shape as well as color — the list has to read the same for someone who can't
// tell the two colors apart.
export function AlertIcon(props: { className?: string }): React.ReactElement {
  return (
    <svg
      className={props.className}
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
      <path d="M12 3.6L21.5 20H2.5z" />
      <path d="M12 9.5v4.5" />
      <circle cx="12" cy="17" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function MissingIcon(props: { className?: string }): React.ReactElement {
  return (
    <svg
      className={props.className}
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
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12h8" />
    </svg>
  );
}

// Compose box's "attach a file" glyph — a paperclip, for picking a file with the
// file dialog instead of dropping or pasting one (comment-box.tsx).
export function AttachIcon({ size = 15 }: { size?: number } = {}): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 11.5l-8.4 8.4a4.6 4.6 0 0 1-6.5-6.5l8.2-8.2a3 3 0 0 1 4.3 4.3l-8.2 8.2a1.5 1.5 0 0 1-2.1-2.1l7.4-7.4" />
    </svg>
  );
}

// A widget card's "Attach screenshot" button (WidgetCard): a camera body with
// its lens.
export function CameraIcon(): React.ReactElement {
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
      <path d="M4 7.5h3l1.6-2.5h6.8L17 7.5h3a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8.5a1 1 0 0 1 1-1Z" />
      <circle cx="12" cy="13.2" r="3.6" />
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

// The three review-bar comment-visibility icons share one speech-bubble body
// so the switch reads as three states of the same thing; only what's inside it
// (or drawn over it) differs, never just the colour.
function bubbleSvg(children: React.ReactNode): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6.5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7l-4 3.5v-3.5H6a2 2 0 0 1-2-2Z" />
      {children}
    </svg>
  );
}

// All comments: a bubble with its text in it.
export function CommentsAllIcon(): React.ReactElement {
  return bubbleSvg(<path d="M7.5 8.5h9M7.5 11.5h5" />);
}

// Unresolved only: a bubble carrying the single unresolved-marker dot.
export function CommentsUnresolvedIcon(): React.ReactElement {
  return bubbleSvg(<circle cx="12" cy="10" r="1.7" fill="currentColor" stroke="none" />);
}

// No comments: the bubble struck through. The stroke stays *inside* the bubble
// rather than crossing the whole box, so the tail (the one thing that says
// "comment" at 15px) survives it.
export function CommentsHiddenIcon(): React.ReactElement {
  return bubbleSvg(<path d="M7.5 12.5 16.5 7.5" />);
}

// Review-bar layout switch icon: unified diff — one column, a few text-line
// strokes, mirroring GitHub's own "Unified" glyph in this app's line-icon
// language.
export function DiffUnifiedIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="4" width="17" height="16" rx="1.5" />
      <path d="M7 8.5h10M7 12h10M7 15.5h6" />
    </svg>
  );
}

// Review-bar layout switch icon: split diff — two side-by-side columns
// (old | new), the same two-panel shape the app's diff rendering itself uses.
export function DiffSplitIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="4" width="8" height="16" rx="1.5" />
      <rect x="12.5" y="4" width="8" height="16" rx="1.5" />
    </svg>
  );
}

// Play button beside each sound picker in Configuration → Sounds: a speaker
// with two waves, so "hear this one" reads without a label. `muted` draws a
// cross in place of the waves, for the agent display player's mute button
// (DisplayPlayer), which shows the state it is in.
export function SpeakerIcon({ muted = false }: { muted?: boolean }): React.ReactElement {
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
      <path d="M11 5 6.5 9H3.5v6h3L11 19V5Z" />
      {muted ? <path d="m15.5 9.5 5 5M20.5 9.5l-5 5" /> : <path d="M15 9.5a3.5 3.5 0 0 1 0 5M17.8 6.8a7 7 0 0 1 0 10.4" />}
    </svg>
  );
}

// --- comment-box format toolbar --------------------------------------------
// The glyphs on the compose box's toolbar (comment-box.tsx). Every button there
// is icon-only, so these carry the whole meaning of the action — the tooltip is
// the only text. Drawn in the same stroked language as the rest of this file,
// via one shared <svg> wrapper since there are a dozen of them at one size.
function ToolIcon({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

// Insert a ```suggestion block (suggestion.ts) — GitHub's own "± in a box".
export function SuggestChangeIcon(): React.ReactElement {
  return (
    <ToolIcon>
      <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
      <path d="M12 7.4v5M9.5 9.9h5M9.5 16.6h5" />
    </ToolIcon>
  );
}

export function HeadingIcon(): React.ReactElement {
  return (
    <ToolIcon>
      <path d="M6.5 5v14M17.5 5v14M6.5 12h11" />
    </ToolIcon>
  );
}

// B, I and S are letterforms rather than pictures — outlined here rather than
// set as SVG <text>, so they inherit the stroke weight of every other glyph in
// the bar instead of the page's font.
export function BoldIcon(): React.ReactElement {
  return (
    <ToolIcon>
      <path d="M8 5h4.6a3.4 3.4 0 0 1 0 6.8H8z" />
      <path d="M8 11.8h5.4a3.6 3.6 0 0 1 0 7.2H8z" />
    </ToolIcon>
  );
}

export function ItalicIcon(): React.ReactElement {
  return (
    <ToolIcon>
      {/* Each serif is centred on its end of the slanted stem. Hung off-centre
          instead — the top one left of the stem, the bottom one right — the three
          strokes read as a zigzag rather than as one letter. */}
      <path d="M11.8 5h6M6.2 19h6M14.8 5 9.2 19" />
    </ToolIcon>
  );
}

export function StrikethroughIcon(): React.ReactElement {
  return (
    <ToolIcon>
      {/* A whole S with the rule through it, not an S broken around the rule:
          two half-bowls that have to meet where the line hides them never quite
          look like they would have met. */}
      <path d="M16 7.5C16 5.6 14.2 4 12 4S8 5.6 8 7.5c0 1.6 1.3 2.6 4 4.5 2.7 1.9 4 2.9 4 4.5 0 1.9-1.8 3.5-4 3.5s-4-1.6-4-3.5" />
      <path d="M4 12h16" />
    </ToolIcon>
  );
}

export function QuoteIcon(): React.ReactElement {
  return (
    <ToolIcon>
      <path d="M5 5.5v13M10 8.5h9M10 12h9M10 15.5h5" />
    </ToolIcon>
  );
}

export function LinkIcon(): React.ReactElement {
  return (
    <ToolIcon>
      <path d="M9.6 14.4 14.4 9.6" />
      <path d="M12.7 7.3 14.6 5.4a3.8 3.8 0 0 1 5.4 5.4l-1.9 1.9" />
      <path d="M11.3 16.7 9.4 18.6a3.8 3.8 0 0 1-5.4-5.4l1.9-1.9" />
    </ToolIcon>
  );
}

export function BulletListIcon(): React.ReactElement {
  return (
    <ToolIcon>
      <path d="M9 6.5h11M9 12h11M9 17.5h11" />
      {/* the bullets: zero-length strokes, rendered as dots by the round cap */}
      <path d="M4.6 6.5h.01M4.6 12h.01M4.6 17.5h.01" />
    </ToolIcon>
  );
}

export function NumberListIcon(): React.ReactElement {
  return (
    <ToolIcon>
      <path d="M10 6.5h10M10 12h10M10 17.5h10" />
      {/* 1 and 2 against the first and last row — a third numeral at this size
          is a smudge, and two of them already say "ordered" */}
      <path d="M3.1 5 4.5 4.1v4.8" />
      <path d="M3 8.9h3" />
      <path d="M2.9 15.4a1.45 1.45 0 0 1 2.6 1c0 1.1-2.6 1.8-2.6 2.8h3" />
    </ToolIcon>
  );
}

export function TaskListIcon(): React.ReactElement {
  return (
    <ToolIcon>
      <path d="m3 7 2 2 4-4" />
      <path d="m3 17 2 2 4-4" />
      <path d="M13 6h8M13 12h8M13 18h8" />
    </ToolIcon>
  );
}

// Activity icons below are filled (not stroked, unlike the rest of this
// file) — at the 14px they render in, a hairline outline all but disappears,
// where a solid shape stays legible. Paths are Heroicons' MIT-licensed solid
// set (https://heroicons.com), used as-is rather than hand-drawn since a
// filled glyph needs to be a real closed silhouette, not just a stroke
// toggled to fill.

// Activity feed icon for a 'text' step (the agent's own prose) — a speech
// bubble with a typing ellipsis, replacing the old 💬 emoji. Its bubble+dots
// silhouette is inherently bigger/busier than the other three icons, and it
// alone gets the un-muted accent color (see ActItem's `.act-icon.strong`),
// so together it reads with more contrast than the quieter tool/result/done
// icons.
export function ThoughtIcon(): React.ReactElement {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M4.804 21.644A6.707 6.707 0 0 0 6 21.75a6.721 6.721 0 0 0 3.583-1.029c.774.182 1.584.279 2.417.279 5.322 0 9.75-3.97 9.75-9 0-5.03-4.428-9-9.75-9s-9.75 3.97-9.75 9c0 2.409 1.025 4.587 2.674 6.192.232.226.277.428.254.543a3.73 3.73 0 0 1-.814 1.686.75.75 0 0 0 .44 1.223ZM8.25 10.875a1.125 1.125 0 1 0 0 2.25 1.125 1.125 0 0 0 0-2.25ZM10.875 12a1.125 1.125 0 1 1 2.25 0 1.125 1.125 0 0 1-2.25 0Zm4.875-1.125a1.125 1.125 0 1 0 0 2.25 1.125 1.125 0 0 0 0-2.25Z"
      />
    </svg>
  );
}

// Activity feed icon for a 'tool' step: a wrench, replacing the old 🔧 emoji.
export function ToolActivityIcon(): React.ReactElement {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 6.75a5.25 5.25 0 0 1 6.775-5.025.75.75 0 0 1 .313 1.248l-3.32 3.319c.063.475.276.934.641 1.299.365.365.824.578 1.3.64l3.318-3.319a.75.75 0 0 1 1.248.313 5.25 5.25 0 0 1-5.472 6.756c-1.018-.086-1.87.1-2.309.634L7.344 21.3A3.298 3.298 0 1 1 2.7 16.657l8.684-7.151c.533-.44.72-1.291.634-2.309A5.342 5.342 0 0 1 12 6.75ZM4.117 19.125a.75.75 0 0 1 .75-.75h.008a.75.75 0 0 1 .75.75v.008a.75.75 0 0 1-.75.75h-.008a.75.75 0 0 1-.75-.75v-.008Z"
      />
    </svg>
  );
}

// Activity feed icon for a 'result' step (tool output folding back into the
// conversation): a u-turn arrow, replacing the old ↳ glyph.
export function ResultActivityIcon(): React.ReactElement {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M14.47 2.47a.75.75 0 0 1 1.06 0l6 6a.75.75 0 0 1 0 1.06l-6 6a.75.75 0 1 1-1.06-1.06l4.72-4.72H9a5.25 5.25 0 1 0 0 10.5h3a.75.75 0 0 1 0 1.5H9a6.75 6.75 0 0 1 0-13.5h10.19l-4.72-4.72a.75.75 0 0 1 0-1.06Z"
      />
    </svg>
  );
}

// Activity feed icon for a 'done' step (turn finished): a checkmark,
// replacing the old ✓ glyph.
export function DoneActivityIcon(): React.ReactElement {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M19.916 4.626a.75.75 0 0 1 .208 1.04l-9 13.5a.75.75 0 0 1-1.154.114l-6-6a.75.75 0 0 1 1.06-1.06l5.353 5.353 8.493-12.74a.75.75 0 0 1 1.04-.207Z"
      />
    </svg>
  );
}

// The agent's node on the conversation rail (see ActivityPane's activity rows):
// a small robot head — antenna, rounded head, two eyes, side ears — sitting in
// the orange activity node the same way the branch glyph sits in a rebase node.
export function AgentIcon(props: { className?: string }): React.ReactElement {
  return (
    <svg
      className={props.className}
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* antenna */}
      <path d="M12 3.5V6" />
      <circle cx="12" cy="2.4" r="1.1" fill="currentColor" stroke="none" />
      {/* head */}
      <rect x="4.5" y="6" width="15" height="12" rx="3.5" />
      {/* ears */}
      <path d="M2.5 11v2M21.5 11v2" />
      {/* eyes */}
      <circle cx="9.5" cy="12" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="14.5" cy="12" r="1.15" fill="currentColor" stroke="none" />
    </svg>
  );
}

// The loading indicator a request shows while podman is building the container
// image its agent will work in (see agent-status.ts's buildingImage, and
// ActivityPane's ActivityRow, which shows this in the node in place of the
// general-purpose .spinner): a cog, which turns tooth by tooth, inside a dashed
// ring that stands where the node's own rim would be. The build is the one wait
// that is about machinery rather than about the agent thinking, and the dashes
// say the same thing the image itself does — this isn't assembled yet. Both
// shapes are currentColor, which the node sets to the grey the build log box's
// border is drawn in rather than to the agent's orange accent (see
// .activity-action-node.building).
//
// Drawn to fill the whole 28px node (viewBox and render size are both 28, and
// the node drops its own border while this is up, see .activity-action-node.building),
// so the ring lands exactly where that border was. The cog is filled *and*
// stroked in one colour with a round linejoin, which is what rounds its teeth
// off — cheaper than fitting a fillet to every corner, and the same shape.
// The cog is its own element, separate from the rim: only the cog turns.
export function BuildCog(): React.ReactElement {
  return (
    <svg
      className="build-cog"
      viewBox="0 0 28 28"
      width="28"
      height="28"
      aria-hidden="true"
    >
      {/* the dashed rim: 15 dashes round the circle, whose period divides its
          circumference exactly, so the pattern closes with no short dash at the
          seam (the arithmetic is in .build-cog-ring, which holds the pattern) */}
      <circle className="build-cog-ring" cx="14" cy="14" r="13.2" fill="none" />
      <path
        className="build-cog-teeth"
        fillRule="evenodd"
        d="M20.82 12.92 A6.9 6.9 0 0 1 20.82 15.08 L18.76 15.14 A4.9 4.9 0 0 1 18.18 16.56 L19.58 18.06 A6.9 6.9 0 0 1 18.06 19.58 L16.56 18.18 A4.9 4.9 0 0 1 15.14 18.76 L15.08 20.82 A6.9 6.9 0 0 1 12.92 20.82 L12.86 18.76 A4.9 4.9 0 0 1 11.44 18.18 L9.94 19.58 A6.9 6.9 0 0 1 8.42 18.06 L9.82 16.56 A4.9 4.9 0 0 1 9.24 15.14 L7.18 15.08 A6.9 6.9 0 0 1 7.18 12.92 L9.24 12.86 A4.9 4.9 0 0 1 9.82 11.44 L8.42 9.94 A6.9 6.9 0 0 1 9.94 8.42 L11.44 9.82 A4.9 4.9 0 0 1 12.86 9.24 L12.92 7.18 A6.9 6.9 0 0 1 15.08 7.18 L15.14 9.24 A4.9 4.9 0 0 1 16.56 9.82 L18.06 8.42 A6.9 6.9 0 0 1 19.58 9.94 L18.18 11.44 A4.9 4.9 0 0 1 18.76 12.86 L20.82 12.92 Z M10.05 14 a3.95 3.95 0 1 0 7.9 0 a3.95 3.95 0 1 0 -7.9 0 Z"
      />
    </svg>
  );
}

// --- right-click menus -------------------------------------------------------
// One glyph per action in the two context menus (App.tsx's `rowMenuItems` and
// `projectMenuItems`, drawn by context-menu.tsx). Unlike the format toolbar
// above, these never carry the meaning on their own, since every item is
// labelled. They are a second channel: what the eye lands on while reading down the
// column, and what separates the two items whose titles start with the same
// word. Three of the menu's pictures already exist elsewhere in this file and
// are reused rather than redrawn: FolderIcon for Open folder, GearIcon for
// Configure…, which is the same gear the sidebar title's own dropdown puts on
// that item, and PlusIcon for the project menu's Add new request, drawn at 15
// so it matches the column — the same plus the
// sidebar's own New request button wears, which is what says the two file the
// same thing.
//
// Drawn at 15px via one shared wrapper, the way ToolIcon serves the toolbar.
function MenuIcon({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

// Resume and Freeze: the app's own ▶ and ⏸, which it already spells with those
// two characters in four places (the request header's Resume/Pause buttons in
// RequestDetail.tsx, the Checks tab's status, the review bar's "paused" badge,
// the Live Revision button) — redrawn here as vectors so the icon column doesn't
// depend on which installed font happens to carry U+23F8, and so both respond to
// the column's muted/hover colours the way every other glyph in it does.
//
// These two are the only *filled* icons in the menu, which is the whole point of
// the pair: a bar and a triangle ARE their pictures, where the eight glyphs
// around them draw an outline around a shape. Outlined, they came out as
// hairlines beside neighbours with real silhouettes. Same reasoning the activity
// icons further up this file are filled for.
//
// The bars are proportioned off that ⏸ as it actually renders on the button,
// measured off a 4x capture of it rather than judged by eye: a bar a fifth as
// wide as it is tall, with a gap about one bar wide. The triangle is drawn a
// little narrower than the ▶ beside it on that same button, which is a squat
// glyph that looked stretched next to the taller shapes further down the column.
export function PlayIcon(): React.ReactElement {
  return (
    <MenuIcon>
      {/* Filled *and* stroked in the one colour, the trick BuildCog uses below.
          The stroke is here only for its round linejoin, which takes the edge off
          the apex; at 1.0 it barely grows the silhouette. */}
      <path d="M7.8 5.2 18.2 12 7.8 18.8Z" fill="currentColor" strokeWidth="1" />
    </MenuIcon>
  );
}

export function PauseIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <rect x="8.2" y="5.2" width="2.6" height="13.6" rx="0.7" fill="currentColor" stroke="none" />
      <rect x="13.2" y="5.2" width="2.6" height="13.6" rx="0.7" fill="currentColor" stroke="none" />
    </MenuIcon>
  );
}

// Open in new window: an arrow leaving a frame through its opened top-right
// corner, which is what a browser, a desktop and Gmail's own "Open in new
// window" all draw for this. It replaces two overlapping window panes, which
// were truthful about a popout being a second window of *this* app and
// recognised by nobody. The frame is a square, but with this file's rounded
// corners rather than the boxy ones the mail clients draw it with, and the shaft
// runs exactly through where the missing corner would be: the top edge and the
// right edge each stop about half a pixel short of it at 15px, so the arrow
// reads as leaving through a gap rather than crossing an edge.
//
// Close enough to OpenExternalIcon above to be worth saying why it isn't a call
// to it. That one is proportioned for a file header at 14px, with a much wider
// cut and a shorter arrow, and dropped into this column it comes out visibly
// lighter than the glyphs either side of it. The same picture, drawn a second
// time for a second place.
export function NewWindowIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <path d="M13.5 6.6H5.4a2 2 0 0 0-2 2v9.8a2 2 0 0 0 2 2h9.8a2 2 0 0 0 2-2v-8.1" />
      <path d="M15.1 3.3h5.4v5.4" />
      <path d="M20.5 3.3 10.8 13" />
    </MenuIcon>
  );
}

// Open Live Revision: a play mark inside the same rounded window frame the two
// items above and below it draw, because that is exactly what the item does —
// run this revision, in a window. The triangle is the one PlayIcon draws,
// scaled to sit inside the frame and filled for the same reason: at this size a
// hollow triangle inside a hollow box is two outlines and no silhouette.
//
// It is deliberately not NewWindowIcon a second time. Both items open a window
// and the icon column is what tells apart two titles that begin with the same
// word, so the frame is the half they share and what is *in* the frame is the
// half that differs: an arrow leaving one for a window of this app, a play mark
// for a window running the project's own.
export function LiveRevisionIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <rect x="2.7" y="4.5" width="18.6" height="15" rx="2.3" />
      <path d="M10.4 9 15.1 12 10.4 15Z" fill="currentColor" strokeWidth="1" />
    </MenuIcon>
  );
}

// Open in terminal: a window with a prompt in it — the picture every terminal
// emulator uses for itself, and the one the human asked for. The frame is the
// same rounded rectangle NewWindowIcon draws above, which is what pairs the two
// items: one opens this app in another window, the other opens a shell in one.
//
// The chevron and the underscore sit on the frame's left half and lower right
// the way a prompt and its cursor really fall, rather than being centred: at
// 15px that asymmetry is most of what says "a prompt" instead of "a shape in a
// box". Both are strokes at the column's own weight, so the glyph stays as light
// as its neighbours — the reference picture is a filled one, drawn for a size
// where solid marks still read.
export function TerminalIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <rect x="2.7" y="4.5" width="18.6" height="15" rx="2.3" />
      <path d="m6.7 9.4 3.2 3-3.2 3" />
      <path d="M12.6 15.4h4.7" />
    </MenuIcon>
  );
}

// The unread flag, in both directions. One envelope in two states, so the pair
// reads as one thing being turned over: Mark as read shows the opened one, Mark
// as unread the sealed one under a dot, each of them the state the item would
// leave the row in, which is the way every mail client draws this pick.
export function MarkReadIcon(): React.ReactElement {
  return (
    <MenuIcon>
      {/* The flap stands up, so the silhouette is a pentagon rather than the
          sealed one's rectangle. The letter's fold inside is the same V in both,
          bar the arm the sealed one gives up to its dot. */}
      <path d="M3.3 10.5 12 4.2l8.7 6.3V18a1.7 1.7 0 0 1-1.7 1.7H5a1.7 1.7 0 0 1-1.7-1.7Z" />
      <path d="m3.5 10.7 7.5 5a1.8 1.8 0 0 0 2 0l7.5-5" />
    </MenuIcon>
  );
}

// The dot is what the pick actually does: put the request back among the ones
// asking to be looked at, which the sidebar shows as a bold title and the nav
// rail as a count badge in the project's own top-right corner. Flap up against
// flap down was the whole of the difference the pair carried before, and that is
// one you have to already know to read; a dot at the corner says "this becomes
// visible again" without being told, which is why Gmail hangs one on this item.
export function MarkUnreadIcon(): React.ReactElement {
  return (
    <MenuIcon>
      {/* Filled, like the play and pause marks above: a badge is a shape, not an
          outline around one. The envelope's top-right corner is opened for it and
          the letter's fold stops short on that side, because a stroked icon has
          no way to draw the dot *over* the strokes it lands on: those two gaps
          are what put it in front. Paying for the dot's room out of the
          envelope's width, rather than by hanging it off the corner, is what
          keeps the whole glyph the size the rest of the column is drawn at. */}
      <path d="M14.1 7H4.8a2 2 0 0 0-2 2v8.2a2 2 0 0 0 2 2h11.1a2 2 0 0 0 2-2v-6.4" />
      <path d="M3.7 8.4 10.35 13.6 15 9.95" />
      <circle cx="18.6" cy="6.4" r="2.85" fill="currentColor" stroke="none" />
    </MenuIcon>
  );
}

// Abandon and Unabandon: one lidded box, and an arrow going into it or coming
// back out. A request put down is shelved, not thrown away, which is the line
// between this pair and the bin below. The arrow is drawn above the box rather
// than inside it (inside, at 15px, it is three pixels of scribble), and the two
// share every other stroke, so what tells them apart is a direction and not a
// colour. The lid is what keeps the box from reading as InboxIcon's tray, which
// already means "requests" one tab strip away.
export function AbandonIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <path d="M12 2.4v7m-2.8-2.8L12 9.4l2.8-2.8" />
      <rect x="3.4" y="11" width="17.2" height="3.4" rx="1.1" />
      <path d="M5.4 14.4v4.9A1.7 1.7 0 0 0 7.1 21h9.8a1.7 1.7 0 0 0 1.7-1.7v-4.9" />
    </MenuIcon>
  );
}

export function UnabandonIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <path d="M12 9.4v-7m-2.8 2.8L12 2.4l2.8 2.8" />
      <rect x="3.4" y="11" width="17.2" height="3.4" rx="1.1" />
      <path d="M5.4 14.4v4.9A1.7 1.7 0 0 0 7.1 21h9.8a1.7 1.7 0 0 0 1.7-1.7v-4.9" />
    </MenuIcon>
  );
}

// Rename, on a request row: a pencil over the line it is writing on. The line
// is what separates this from a generic "edit" mark — what the item edits is a
// label, and the pencil alone at 15px is a diagonal stroke that could stand for
// any change at all.
export function RenameIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <path d="M15.1 4.4a1.9 1.9 0 0 1 2.7 0l1.3 1.3a1.9 1.9 0 0 1 0 2.7l-8.1 8.1-4.4 1.1 1.1-4.4Z" />
      <path d="m14 5.5 3.1 3.1" />
      <path d="M3.8 20.6h16.4" />
    </MenuIcon>
  );
}

// Open on GitHub, in the PR row's menu (PrList.tsx): a globe, because the item
// leaves the app for a browser. Deliberately not OpenExternalIcon, whose arrow
// leaving a corner bracket is the same picture as NewWindowIcon's arrow leaving
// a window frame — those two items sit next to each other and both titles begin
// with "Open", which is exactly the case the icon column has to tell apart.
export function GlobeIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M3.4 12h17.2" />
      {/* The meridians: one ellipse drawn as two arcs, so the sphere reads as
          turned rather than as a circle with a cross in it. */}
      <path d="M12 3.4a13 13 0 0 1 0 17.2" />
      <path d="M12 3.4a13 13 0 0 0 0 17.2" />
    </MenuIcon>
  );
}

// Delete, on a request, a draft or a whole project: a bin, tapered towards its
// base so the silhouette still says "bin" once the lid's handle is down to a
// couple of pixels.
export function TrashIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <path d="M3.8 6.4h16.4" />
      <path d="M9.5 6.4V4.6a1.1 1.1 0 0 1 1.1-1.1h2.8a1.1 1.1 0 0 1 1.1 1.1v1.8" />
      <path d="m6.2 6.4 1 13.1a1.6 1.6 0 0 0 1.6 1.5h6.4a1.6 1.6 0 0 0 1.6-1.5l1-13.1" />
    </MenuIcon>
  );
}

// The diff's right-click menu (ReviewView.tsx's `diffMenuItems`) marks a file or
// a hunk as viewed, and these four are that grid: the thing being marked drawn
// as a shape, with a mark laid over it saying which way the item would move it.
// The shape says the scope, because scope is what a mis-click gets wrong.
//
// "Mark as viewed" is a check spanning the whole icon. It used to be a check
// inside a badge at the corner, and a badge is a second picture inside a 15px
// box: that check came out around 4px across, under the width of the stroke
// drawing it. Across the whole box the same check gets ~13px, so it survives
// the size the menu actually renders at. "Unmark as viewed" keeps the empty
// circle, which reads at 15px as one round hole and needs no detail inside it
// to say what it is.
//
// Either mark has to read as being *in front* of the shape, which a stroked
// icon cannot do by painting over: every path is the same currentColor, so an
// overlap would fuse into one blob. So the shape is drawn through a mask that
// cuts a hole along whichever mark is going on top of it, wider than the mark
// by about a pixel on each side at menu size. The gap that leaves is what puts
// the mark in front, and being a hole rather than a halo it stays right on
// every theme, on the item's hover fill as much as on the menu's panel.
const VIEWED_CHECK = 'M5.8 12.6 9.9 16.8 18.8 6.4';
const UNVIEWED_BADGE = { cx: 18.2, cy: 18.2, r: 4.6 };

function ViewedMark({
  shape,
  marked,
}: {
  shape: React.ReactElement;
  marked: boolean;
}): React.ReactElement {
  // One mask per icon on the page: useId is unique per instance, minus its
  // colons, which a fragment reference can't carry (same as ActivityPane's
  // connector dashes).
  const maskId = `viewed-mark-${useId().replace(/:/g, '')}`;
  return (
    <MenuIcon>
      <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <rect width="24" height="24" fill="white" />
        {marked ? (
          <path
            d={VIEWED_CHECK}
            stroke="black"
            strokeWidth="5.4"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <circle {...UNVIEWED_BADGE} r={UNVIEWED_BADGE.r + 2} fill="black" />
        )}
      </mask>
      <g mask={`url(#${maskId})`}>{shape}</g>
      {/* The check is heavier than the 1.8 the shape is drawn at, so it is the
          first thing read and the shape the setting it sits in. */}
      {marked ? <path d={VIEWED_CHECK} strokeWidth="2.4" /> : <circle {...UNVIEWED_BADGE} />}
    </MenuIcon>
  );
}

/** One whole file: a page with a dog-ear and a rule of text on it. */
function FilePage(): React.ReactElement {
  return (
    <>
      <path d="M13.4 2.4H5.6A1.8 1.8 0 0 0 3.8 4.2v14.4a1.8 1.8 0 0 0 1.8 1.8h9.2a1.8 1.8 0 0 0 1.8-1.8V6.4Z" />
      <path d="M13.4 2.4v4h4" />
      <path d="M6.8 9.6h4.4" />
    </>
  );
}

/** One hunk: a run of diff rows in a box. The markers down its left gutter are
    what tell it apart from the page at a glance — a box of plain rules is just
    another document. They are shapes rather than colours because the icon column
    is one `currentColor` throughout (muted, up to full text colour under the
    pointer), so a red `-` and a green `+` would be the only marks in it that
    didn't answer the hover. */
function HunkRows(): React.ReactElement {
  return (
    <>
      <rect x="2.8" y="4.4" width="14" height="15.2" rx="2.2" />
      <path d="M4.6 8.2h1.8" />
      <path d="M8.4 8.2h4.6" />
      <path d="M5.5 11.4v3" />
      <path d="M4 12.9h3" />
      <path d="M4.6 16.6h1.8" />
    </>
  );
}

export function MarkFileViewedIcon(): React.ReactElement {
  return <ViewedMark shape={<FilePage />} marked />;
}

export function MarkFileNotViewedIcon(): React.ReactElement {
  return <ViewedMark shape={<FilePage />} marked={false} />;
}

export function MarkHunkViewedIcon(): React.ReactElement {
  return <ViewedMark shape={<HunkRows />} marked />;
}

export function MarkHunkNotViewedIcon(): React.ReactElement {
  return <ViewedMark shape={<HunkRows />} marked={false} />;
}

// Folding a file's diff away and unfolding it again — the two chevrons every
// desktop spells "collapse" and "expand" with, closing onto a rule or opening
// away from it. The rule is the file header the fold leaves behind, and having
// it in both is what makes the pair read as one control in two states rather
// than as two unrelated arrows.
export function CollapseFileIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <path d="M4.2 12h15.6" />
      <path d="m8.2 5.4 3.8 3.8 3.8-3.8" />
      <path d="m8.2 18.6 3.8-3.8 3.8 3.8" />
    </MenuIcon>
  );
}

export function ExpandFileIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <path d="M4.2 12h15.6" />
      <path d="m8.2 9.2 3.8-3.8 3.8 3.8" />
      <path d="m8.2 14.8 3.8 3.8 3.8-3.8" />
    </MenuIcon>
  );
}

// Plain back and forward arrows, the pair every browser toolbar uses for
// stepping through a list one item at a time: a full-width shaft with a
// chevron head on it. Drawn at MenuIcon's weight so they sit in the diff
// right-click menu's icon column beside the drawn-object glyphs above them,
// where anything more detailed (a commit node on the shaft, say) only reads as
// noise at 15px.
export function ArrowLeftIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <path d="M19.6 12H4.4" />
      <path d="m10.6 5.6-6.2 6.4 6.2 6.4" />
    </MenuIcon>
  );
}

export function ArrowRightIcon(): React.ReactElement {
  return (
    <MenuIcon>
      <path d="M4.4 12h15.2" />
      <path d="m13.4 5.6 6.2 6.4-6.2 6.4" />
    </MenuIcon>
  );
}
