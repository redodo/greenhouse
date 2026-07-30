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
      {/* filled disc, not a hairline stroked circle — see VersionUnknownIcon */}
      <circle cx="12" cy="17.2" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

// Claude Code version nav-rail icon: an up arrow in a circle, for the
// sidebar's update-available indicator (ClaudeCodeUpdate.tsx).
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

// Claude Code version nav-rail icon for "installed version is current": the
// same circle as UpdateIcon with a checkmark in it, so the rail distinguishes
// up-to-date from update-available at a glance (ClaudeCodeUpdate.tsx).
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

// Claude Code version nav-rail icon for "we don't know": the check is a claim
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

// Shortkeys nav-rail icon: a keyboard — a key row of dots over a spacebar.
// Drawn at 15px rather than the rail's usual 18–19, since it sits in the
// half-height .rail-half item at the foot of the middle section (see
// Shortkeys.tsx) and a full-size glyph would overflow it.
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
