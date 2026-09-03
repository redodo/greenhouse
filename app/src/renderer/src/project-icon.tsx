// A project's identity in the nav rail: the disc every project has had until
// now (two initials on a hue hashed from its name), plus the two things the
// human can put there instead from Project settings → Icon, an emoji or a
// picture off their computer. `project.icon` holds whichever they chose: the
// emoji glyph itself, or the `attachment://img/<uuid>.<ext>` URL
// `save-attachment` answered with for the picture. Null means the initials.
//
// The rail and the settings preview draw the same glyph from here, so a project
// looks in the picker exactly as it will look in the rail.
import React, { Suspense, lazy, useLayoutEffect, useRef, useState } from 'react';
import type { PickedImage } from './env';
import { encodeImage } from './attachments';
import Backdrop from './backdrop';

// Discord-style server-avatar initials: first letter of each of the first two
// words, or the first two letters of a single-word name.
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

// The hue of a project's identity tint, from its name alone: djb2 over the
// characters, then an avalanche mix so names that differ only in their tail
// ('Payments API' / 'Payments Site') still land far apart on the wheel. Same
// name, same hue, on every install, forever: the letter-avatar convention of
// Slack, Teams and GitLab. Only the hue is computed here; styles.css's
// .rail-avatar builds the colour from it and the theme's own --panel2, which
// is what keeps the tint in step with every theme and mode.
export function tintHue(name: string): number {
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  return h % 360;
}

// A picked picture, as opposed to an emoji: a URL is a picture and a bare glyph
// is an emoji. The app only ever writes one kind of URL here, the
// `attachment://img/…` the store answered with (and the orchestrator refuses
// every other kind), so this is deliberately a shade wider than that: a capture
// harness hands the same field an inline `data:` picture, and reading "URL" as
// "picture" keeps that rendering the real branch rather than a special case.
const ICON_URL_RE = /^[a-z][a-z0-9+.-]*:/i;

export function isImageIcon(icon: string | null | undefined): boolean {
  return !!icon && ICON_URL_RE.test(icon);
}

// What sits inside the disc: the picture, the emoji, or the initials. The
// picture fills the disc rather than sitting on the tint, so a photo reads as
// the project's own artwork instead of a stamp on a coloured disc.
//
// An emoji keeps the tint under it, which is what makes a coloured mark
// ('🔵', '🟢') still tell two projects apart at rail size.
//
// An `<img>` is draggable by default in Chromium, and the rail's reorder is a
// plain mousedown/mousemove gesture (project-drag.ts): pressing on a project
// whose icon is a picture and moving started the browser's own image drag
// instead, which stops the mousemove events the reorder reads and leaves a
// ghost of the picture under a no-drop cursor. `draggable={false}` turns that
// native drag off, so a press on the picture reorders like a press on initials
// or an emoji, neither of which the browser offers to drag.
//
// The picture gets a wrapper of its own because the wrapper is what holds the
// crop: a squircle at rest, and the loading indicator's morphing shape while
// the project has an agent working (styles.css's .project-glyph-shape). The two
// cannot be the same element, because that shape rotates and an <img> that
// rotates rotates the picture with it. The wrapper turns, and the picture
// inside it turns back by the same angle.
export function ProjectGlyph({
  name,
  icon,
}: {
  name: string;
  icon: string | null | undefined;
}): React.ReactElement {
  if (isImageIcon(icon))
    return (
      <span className="project-glyph-shape">
        <img className="project-glyph-img" src={icon as string} alt="" draggable={false} />
      </span>
    );
  if (icon) return <span className="project-glyph-emoji">{icon}</span>;
  return <>{initials(name)}</>;
}

// The disc itself, with the project's tint under whatever the glyph is. The rail
// builds its own, since it hangs a badge and the working animation off the same
// element, so this has exactly one use: the preview in the picker below, which
// is how a pick can be judged before it is saved. The nav rail is deliberately
// the only place a project wears its icon for now, so a header or a window title
// that wants one is a decision to take first.
export function ProjectAvatar({
  name,
  icon,
}: {
  name: string;
  icon: string | null | undefined;
}): React.ReactElement {
  return (
    <span className="rail-avatar" style={{ '--tint-hue': tintHue(name) } as React.CSSProperties}>
      <ProjectGlyph name={name} icon={icon} />
    </span>
  );
}

// How big a picked picture is kept. The disc is 30px, and a retina screen plus
// the settings preview want a few times that; past a couple of hundred pixels an
// icon only costs the attachments store. Encoding goes through the same
// downscale a pasted screenshot does (attachments.tsx), so a 12MP photo lands as
// a few kilobytes.
const ICON_MAX_DIM = 256;

// The picker itself, and the emoji data behind its search, in a chunk that is
// read the first time somebody opens it (emoji-picker.tsx says why).
const EmojiPicker = lazy(() => import('./emoji-picker'));

// The dropdown's own size, which the placement below needs before the picker has
// rendered (the panel is fixed-positioned, so it cannot simply hang off the
// button in the flow: the settings modal scrolls, and a panel in that flow would
// push the fields under it about as it opens and closes). Kept in step with
// emoji-picker.tsx's own height, and with .emoji-dropdown's width in styles.css.
const DROPDOWN = { width: 340, height: 392 };
const DROPDOWN_GAP = 6;
const VIEWPORT_MARGIN = 8;

// Where the dropdown sits: under the button that opened it, above it instead
// when the window has no room below, and always inside the window. The same
// shape as context-menu.tsx's clamp, over a control's rect rather than a
// pointer.
function dropdownPosition(anchor: DOMRect): { left: number; top: number } {
  const left = Math.min(
    Math.max(VIEWPORT_MARGIN, anchor.left),
    Math.max(VIEWPORT_MARGIN, window.innerWidth - DROPDOWN.width - VIEWPORT_MARGIN),
  );
  const below = anchor.bottom + DROPDOWN_GAP;
  const fitsBelow = below + DROPDOWN.height <= window.innerHeight - VIEWPORT_MARGIN;
  const top = fitsBelow
    ? below
    : Math.max(VIEWPORT_MARGIN, anchor.top - DROPDOWN_GAP - DROPDOWN.height);
  return { left, top };
}

// Project settings → Icon: the preview, the emoji grid, and the picture the
// human chooses off their computer.
//
// A chosen picture is written into the attachments store immediately, since that
// is what turns it into a URL the row can hold. So the caller is handed the URL
// of a file that already exists, and it asks the orchestrator to reclaim that
// file if the human closes the modal without saving (see ProjectSettingsModal).
// The compose box's attachment strip runs under the same rule.
//
// The picture is chosen in the main process's native file dialog rather than in
// an <input type="file"> of ours, because that dialog can be told where to open
// and opens in the project's own repository directory (see main/index.ts's
// pick-project-image). It answers the file's bytes, which go through the same
// downscale a pasted screenshot does.
export function ProjectIconField({
  projectId,
  name,
  icon,
  onChange,
}: {
  projectId: string;
  name: string;
  icon: string | null;
  onChange: (icon: string | null) => void;
}): React.ReactElement {
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const emojiButtonRef = useRef<HTMLButtonElement>(null);
  const [dropdownAt, setDropdownAt] = useState<{ left: number; top: number } | null>(null);

  // Placed from the button's rect the frame the dropdown mounts, so it opens
  // where the button is rather than moving into place afterwards.
  useLayoutEffect(() => {
    if (!picking) return setDropdownAt(null);
    const anchor = emojiButtonRef.current?.getBoundingClientRect();
    if (anchor) setDropdownAt(dropdownPosition(anchor));
  }, [picking]);

  const pickFile = async () => {
    setError(null);
    let picked: PickedImage | null = null;
    try {
      picked = await window.api.pickProjectImage(projectId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    if (!picked) return; // the human dismissed the dialog
    try {
      const file = new File([picked.bytes], picked.name, { type: picked.type });
      const { bytes, ext } = await encodeImage(file, ICON_MAX_DIM);
      onChange(await window.api.saveAttachment(`project-icon${ext}`, bytes));
      setPicking(false);
    } catch {
      setError(`“${picked.name}” could not be read as an image.`);
    }
  };

  return (
    <div className="icon-field">
      <div className="icon-field-row">
        <ProjectAvatar name={name} icon={icon} />
        <div className="icon-field-actions">
          <button
            ref={emojiButtonRef}
            className="emoji-trigger"
            aria-haspopup="dialog"
            aria-expanded={picking}
            onClick={() => setPicking(true)}
          >
            Choose emoji
            <span className="emoji-trigger-caret" aria-hidden>
              ▾
            </span>
          </button>
          <button className="image-trigger" onClick={() => void pickFile()}>
            Choose image…
          </button>
          {icon && <button onClick={() => onChange(null)}>Back to initials</button>}
        </div>
      </div>
      {/* A dropdown, so the two ways out are the two a select has: pick an
          emoji, or dismiss it by pressing anywhere else (or Escape). Backdrop
          answers both and holds the keyboard while it is up; `portal` lifts it
          out of the settings modal, whose own stacking context would otherwise
          cap it. */}
      {picking && (
        <Backdrop
          className="emoji-backdrop"
          portal
          dismissOn="mousedown"
          onDismiss={() => setPicking(false)}
          onEscape={() => setPicking(false)}
        >
          <div
            className="emoji-dropdown"
            role="dialog"
            aria-label="Choose an emoji"
            style={dropdownAt ?? { visibility: 'hidden' }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <Suspense fallback={<div className="emoji-picker-loading">Loading emoji…</div>}>
              <EmojiPicker
                onPick={(emoji) => {
                  onChange(emoji);
                  setPicking(false);
                }}
              />
            </Suspense>
          </div>
        </Backdrop>
      )}
      {error && <div className="repo-check bad">✕ {error}</div>}
    </div>
  );
}
