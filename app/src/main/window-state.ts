import fs from 'node:fs';
import path from 'node:path';

// The window geometry the app remembers between launches, held in one JSON file
// under userData. Nothing here imports electron, which is what lets it be unit
// tested (see the note on src/main in vitest.config.ts): the caller reads the
// bounds off a BrowserWindow and decides where the file goes.

// The main window's geometry, position included: it is the one window the app
// reopens exactly where the human left it.
export interface MainWindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized: boolean;
  isMinimized: boolean;
}

export interface WindowSize {
  width: number;
  height: number;
}

// A secondary window (a request or PR popout, a project, the compose form,
// Configuration, a Live Revision) remembers the size the human dragged it to,
// so the next one of its kind opens at that size. It remembers no position,
// since those still cascade off whichever window opened them, and it remembers
// per group rather than per window: a compose form is narrow and fixed in what
// it has to fit, a Configuration window is small, and a popout of a diff is
// wide, so a single remembered size would have each of them overwrite the
// other's.
export type WindowKind = 'request-form' | 'config' | 'other';

// What the file holds. The main window's own fields are at the top level rather
// than under a key of their own because that is where a file written before
// secondary sizes existed already has them, so reading them in place means an
// existing install keeps its main window geometry instead of falling back to
// the default size once.
interface WindowStateFile extends Partial<MainWindowState> {
  sizes?: Partial<Record<WindowKind, WindowSize>>;
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPositive = (v: unknown): v is number => isNumber(v) && v > 0;

function readSize(v: unknown): WindowSize | null {
  if (!v || typeof v !== 'object') return null;
  const { width, height } = v as Partial<WindowSize>;
  return isPositive(width) && isPositive(height) ? { width, height } : null;
}

export interface WindowStateStore {
  // The saved main-window geometry, or null when there is none to restore.
  // Whether a saved x/y still lands on a connected display is the caller's
  // question, since answering it needs electron's `screen`.
  mainWindow(): MainWindowState | null;
  // The size to open the next window of this kind at, or null for the caller's
  // own default.
  size(kind: WindowKind): WindowSize | null;
  rememberMainWindow(state: MainWindowState): void;
  // Returns whether this changed what is held, so a caller driving it from a
  // resize event can skip scheduling a write per frame of a drag.
  rememberSize(kind: WindowKind, size: WindowSize): boolean;
  // Write what is held to disk. Best effort: losing the saved geometry is not
  // worth reporting an error for, and a read-only or full userData directory
  // should not stop a window from closing.
  persist(): void;
}

// Reading the file once and holding it means a resize can record the new size
// immediately (a window opened before the drag settles still gets it) while the
// caller writes to disk on a timer, and it means the two writers (the main
// window on close, a secondary window on resize) merge into one another's keys
// rather than each overwriting the file with only its own.
export function openWindowState(file: string): WindowStateStore {
  let held: WindowStateFile;
  try {
    held = JSON.parse(fs.readFileSync(file, 'utf-8')) as WindowStateFile;
    // An array passes `typeof === 'object'`, and persist() would then write the
    // keys assigned to it back out as `[]`, losing every size silently.
    if (!held || typeof held !== 'object' || Array.isArray(held)) held = {};
  } catch {
    // A missing or corrupt file (first launch, a half-written file, an older
    // app version) just means everything falls back to its default.
    held = {};
  }

  return {
    mainWindow(): MainWindowState | null {
      const { x, y, width, height } = held;
      if (!isPositive(width) || !isPositive(height)) return null;
      // A coordinate may be negative: a display left of or above the primary
      // one has negative bounds, and a window on it is saved with them.
      return {
        width,
        height,
        x: isNumber(x) ? x : undefined,
        y: isNumber(y) ? y : undefined,
        isMaximized: !!held.isMaximized,
        isMinimized: !!held.isMinimized,
      };
    },

    size(kind: WindowKind): WindowSize | null {
      return readSize(held.sizes?.[kind]);
    },

    rememberMainWindow(state: MainWindowState): void {
      Object.assign(held, state);
    },

    rememberSize(kind: WindowKind, size: WindowSize): boolean {
      const current = held.sizes?.[kind];
      if (current && current.width === size.width && current.height === size.height) return false;
      held.sizes = { ...held.sizes, [kind]: size };
      return true;
    },

    persist(): void {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(held));
      } catch {
        // best-effort, as documented on the interface
      }
    },
  };
}
