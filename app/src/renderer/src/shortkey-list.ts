// Every keyboard binding in the app, grouped by the context it applies in —
// the data behind the Shortkeys modal (Shortkeys.tsx). Kept as plain data in
// its own module so the list is one greppable place to update when a handler is
// added or moved, rather than prose buried in JSX.
//
// `shortkey-list.ts`, not `shortkeys.ts`: a module differing from `Shortkeys.tsx`
// only in case resolves to the *component* under esbuild's case-insensitive
// resolution, which broke every capture harness that bundles App.tsx (`harness_bundle`
// in app/scripts/lib/harness.sh) with "No matching export … for import
// SHORTKEY_SECTIONS", while tsc/vite/vitest resolved it fine. Don't rename it back.
//
// This is documentation, not wiring: each entry has to be kept in step with the
// handler that actually implements it. Where a binding lives:
//   - global / project / main tabs .. App.tsx's keydown effects
//   - window-level (zoom, reload, fullscreen, DevTools) .. src/main/index.ts's
//     before-input-event handlers
//   - requests list .. App.tsx; request page tabs .. RequestDetail.tsx, and
//     the reply box's own focus key .. ConversationComposer.tsx
//   - context menu .. context-menu.tsx, which takes the keyboard in the capture
//     phase for as long as a menu is open
//   - files changed .. ReviewView.tsx; codebase .. CodebaseTree/CodebaseSearch/
//     CodebaseFileView.tsx
//   - editor bindings .. richtext.tsx; sheet/overlay Escape .. overlay-escape.ts,
//     answered at each overlay's own root because the overlay holds the focus
//     (design/overlay-focus.md) — and drawing.tsx, the one exception, which also
//     holds every *other* chord back while a drawing is open (drawing-input.ts)
//
// Modifier spelling is literal about what the handler accepts. `Mod` is the
// platform's own primary modifier, for the handlers that test
// `e.ctrlKey || e.metaKey` (`input.control || input.meta` in the main process)
// and so work with either — it renders as ⌘ on a Mac and Ctrl everywhere else.
// A chord that says `Ctrl` outright means exactly that: ⌘ is explicitly
// rejected, so on a Mac it would still read Ctrl rather than claim a ⌘ chord
// that does nothing. Ctrl+Space, which focuses the title bar's search box, is
// the one binding spelled that way: macOS takes ⌘+Space for Spotlight, so it
// never reaches a window (Shortkeys.test.tsx asserts it is the only one).

export type Shortkey = {
  /** Equivalent chords for the same action, rendered as "A or B". One <kbd> per
      chord, `+` and all — the separators ride inside the keycap rather than
      between three of them, which is both tighter and easier to read. */
  chords: string[];
  what: string;
  /** A narrower condition than the section heading already implies. */
  note?: string;
};

// True on macOS. `navigator.platform` is deprecated but still the most direct
// answer in Chromium ('MacIntel'); the userAgent is the fallback. Read once —
// the OS doesn't change under a running window — and false under jsdom, so the
// component tests see a stable 'Ctrl'.
const MAC = /Mac|iP(?:hone|ad|od)/.test(navigator.platform || navigator.userAgent);

/** A chord with its `Mod` and `Alt` tokens resolved to this platform's own keys.
    `Alt` is one key on every platform — it is what sets `e.altKey` — but a Mac
    keyboard prints ⌥ on it rather than the word. */
export function chordLabel(chord: string): string {
  return chord.replace(/\bMod\b/g, MAC ? '⌘' : 'Ctrl').replace(/\bAlt\b/g, MAC ? '⌥' : 'Alt');
}

export type ShortkeySection = {
  title: string;
  /** Where the section's bindings apply, when the title alone is ambiguous. */
  where?: string;
  keys: Shortkey[];
};

export const SHORTKEY_SECTIONS: ShortkeySection[] = [
  {
    title: 'Global',
    where: 'anywhere in the main window',
    keys: [
      { chords: ['R'], what: 'New request' },
      { chords: ['C'], what: 'Open Configuration' },
      // Ctrl on every platform, not `Mod`: ⌘+Space is Spotlight on macOS and
      // never reaches a window, so TitleBarSearch's handler rejects ⌘ outright.
      { chords: ['Ctrl+Space'], what: 'Search requests' },
      { chords: ['Alt+←'], what: 'Back' },
      { chords: ['Alt+→'], what: 'Forward' },
      { chords: ['U'], what: 'Usage limits', note: 'hold' },
      { chords: ['Mod+/'], what: 'Shortkey list', note: 'hold' },
      { chords: ['Escape'], what: 'Close the topmost overlay' },
    ],
  },
  {
    title: 'Context menu',
    where: 'while a right-click menu or the sidebar title’s dropdown is open, these take precedence over every other binding',
    keys: [
      { chords: ['W'], what: 'Open in new window' },
      { chords: ['F'], what: 'Open folder', note: 'a project' },
      { chords: ['T'], what: 'Open in terminal', note: 'a project' },
      { chords: ['R'], what: 'Mark as read', note: 'an unread request' },
      { chords: ['U'], what: 'Mark as unread' },
      { chords: ['A'], what: 'Abandon / Unabandon' },
      { chords: ['C'], what: 'Configure', note: 'a project' },
      { chords: ['D'], what: 'Delete' },
      { chords: ['H'], what: 'Mark the hunk as viewed', note: 'a diff hunk' },
      { chords: ['V'], what: 'Mark the file as viewed', note: 'a diff file or hunk' },
      { chords: ['C'], what: 'Collapse the file', note: 'an expanded diff file' },
      { chords: ['E'], what: 'Expand the file', note: 'a collapsed diff file' },
      { chords: ['O'], what: 'Open the file in your editor', note: 'a diff file or hunk' },
    ],
  },
  {
    title: 'Projects & tabs',
    where: 'the nav rail and Requests / Codebase',
    keys: [
      { chords: ['Mod+J', 'Mod+Shift+↓'], what: 'Next project' },
      { chords: ['Mod+K', 'Mod+Shift+↑'], what: 'Previous project' },
      { chords: ['Mod+Shift+J', 'Mod+PageDown'], what: 'Move project down' },
      { chords: ['Mod+Shift+K', 'Mod+PageUp'], what: 'Move project up' },
      { chords: ['Mod+L', 'Mod+Shift+→'], what: 'Next main tab' },
      { chords: ['Mod+H', 'Mod+Shift+←'], what: 'Previous main tab' },
    ],
  },
  {
    title: 'Requests list',
    where: 'the sidebar, on the Requests tab',
    keys: [
      { chords: ['J', 'Mod+↓'], what: 'Next request' },
      { chords: ['K', 'Mod+↑'], what: 'Previous request' },
    ],
  },
  {
    title: 'Request page',
    keys: [
      { chords: ['L', 'Mod+→'], what: 'Next tab' },
      { chords: ['H', 'Mod+←'], what: 'Previous tab' },
      { chords: ['\\'], what: 'Focus the reply box', note: 'Conversation' },
    ],
  },
  {
    title: 'Files changed',
    where: 'the review diff',
    keys: [
      { chords: ['F'], what: 'Show / hide the file sidebar' },
      { chords: ['D'], what: 'Toggle unified / split diff' },
      { chords: ['N'], what: 'Next commit', note: 'viewing one commit' },
      { chords: ['P'], what: 'Previous commit', note: 'viewing one commit' },
      { chords: ['Mod+F'], what: 'Search in the diff' },
      { chords: ['Enter'], what: 'Next match', note: 'in the search box' },
      { chords: ['Shift+Enter'], what: 'Previous match', note: 'in the search box' },
    ],
  },
  {
    title: 'Codebase',
    keys: [
      { chords: ['/'], what: 'Focus the search box' },
      { chords: ['J'], what: 'Next file or match' },
      { chords: ['K'], what: 'Previous file or match' },
      { chords: ['Space'], what: 'Expand / collapse the folder' },
      { chords: ['Mod+F'], what: 'Find in the open file' },
    ],
  },
  {
    title: 'Writing',
    where: 'a request, reply or review comment',
    keys: [
      { chords: ['Mod+Enter'], what: 'Send' },
      { chords: ['Mod+B'], what: 'Bold' },
      { chords: ['Mod+I'], what: 'Italic' },
      { chords: ['Mod+Shift+X'], what: 'Strikethrough' },
      { chords: ['Mod+Shift+C'], what: 'Inline code' },
      { chords: ['Escape'], what: 'Leave the box' },
    ],
  },
  {
    title: 'Sheets & overlays',
    keys: [
      { chords: ['Escape'], what: 'Step back one sheet or overlay' },
      { chords: ['Escape'], what: 'Close a drawing', note: 'its editor takes every other chord' },
      { chords: ['←', '→'], what: 'Previous / next image', note: 'viewer' },
    ],
  },
  {
    title: 'Window',
    keys: [
      { chords: ['Mod+W'], what: 'Close this window' },
      { chords: ['Mod+R'], what: 'Reload the window', note: 'resets renderer state' },
      { chords: ['Mod+='], what: 'Zoom in' },
      { chords: ['Mod+-'], what: 'Zoom out' },
      { chords: ['Mod+0'], what: 'Reset zoom' },
      { chords: ['F11'], what: 'Toggle fullscreen' },
      { chords: ['F12', 'Mod+Shift+I'], what: 'Toggle DevTools', note: 'dev mode only' },
    ],
  },
];
