// The two font settings, plus the list of locally installed families the
// Configuration picker offers them from. One is the sans face for interface text
// (`--font-sans`), the other the monospace face for code, diffs and paths
// (`--font-mono`).
//
// The app ships exactly two faces (IBM Plex Sans/Mono, loaded via @fontsource in
// main.tsx) and those are the defaults. Every other font comes from the machine,
// the way a terminal's font setting works: install the face you like, name it
// here. A setting holds a **CSS font-family list**, the same shape as VS Code's
// `editor.fontFamily`, so a stack ending in a generic keyword keeps rendering
// sensibly if the named face is missing on this machine.
export const DEFAULT_MAIN = "'IBM Plex Sans', system-ui, -apple-system, sans-serif";
export const DEFAULT_MONO = "'IBM Plex Mono', ui-monospace, monospace";

// Resolve a stored setting value to an actual font-family stack, falling back
// to the bundled default when unset.
export function resolveMainFont(stack: string | undefined | null): string {
  return stack && stack.trim() ? stack : DEFAULT_MAIN;
}

export function resolveMonoFont(stack: string | undefined | null): string {
  return stack && stack.trim() ? stack : DEFAULT_MONO;
}

// A family name is a bare CSS identifier sequence only while it's letters,
// digits and hyphens; anything else (a space, a dot, a digit up front) has to be
// quoted to parse as one family rather than several. Quoting only when it's
// needed keeps a hand-written `Menlo, monospace` looking the way it was typed.
export function quoteFamily(family: string): string {
  const name = family.trim();
  if (/^[A-Za-z][A-Za-z0-9-]*$/.test(name)) return name;
  return `'${name.replace(/['\\]/g, '\\$&')}'`;
}

// The first family in a stack, unquoted: what the picker highlights as the
// current selection and matches its filter against, so typing a name still
// finds it while the field holds a whole `'X', monospace` list.
export function familyOf(stack: string | undefined | null): string {
  const first = (stack ?? '').split(',')[0]?.trim() ?? '';
  const quoted = first.match(/^'(.*)'$/) ?? first.match(/^"(.*)"$/);
  return (quoted ? quoted[1].replace(/\\(['"\\])/g, '$1') : first).trim();
}

// What picking a family out of the list stores: the face itself, then the
// generic keyword to land on if it ever goes missing.
export function stackFor(family: string, mono: boolean): string {
  return `${quoteFamily(family)}, ${mono ? 'monospace' : 'sans-serif'}`;
}

type FontData = { family: string; fullName: string; postscriptName: string; style: string };

export function localFontsSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.queryLocalFonts === 'function';
}

// Every font family installed on this machine, deduped down from the per-style
// faces `queryLocalFonts()` answers with (a family shows up once per weight and
// slant) and sorted for display.
//
// Chromium's Local Font Access API backs this on all three desktop platforms,
// and Electron grants the `local-fonts` permission without prompting, so this is
// the system font list rather than a list of ours. An empty array means this
// build can only offer the field as a plain text input.
export async function listLocalFamilies(): Promise<string[]> {
  if (!localFontsSupported()) return [];
  let fonts: FontData[];
  try {
    fonts = await window.queryLocalFonts!();
  } catch {
    return [];
  }
  const families = new Set<string>();
  for (const f of fonts) if (f.family) families.add(f.family);
  return [...families].sort((a, b) => a.localeCompare(b));
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
const monoCache = new Map<string, boolean>();

// Whether a family is fixed-pitch, which is how the monospace picker keeps a
// machine's few hundred families down to the handful worth setting `--font-mono`
// to. `queryLocalFonts()` reports no such flag, so measure it: in a fixed-pitch
// face a run of the narrowest glyph is exactly as wide as a run of the widest.
//
// A face we can't measure counts as monospace rather than being hidden: the
// filter is there to shorten a list, and a "Show every font" toggle sits under
// it for the face whose metrics fool this.
export function isMonospaceFamily(family: string): boolean {
  const cached = monoCache.get(family);
  if (cached !== undefined) return cached;
  if (measureCtx === undefined) measureCtx = document.createElement('canvas').getContext('2d');
  if (!measureCtx) return true;
  measureCtx.font = `16px ${quoteFamily(family)}`;
  const narrow = measureCtx.measureText('l'.repeat(20)).width;
  const wide = measureCtx.measureText('W'.repeat(20)).width;
  const mono = narrow > 0 && wide > 0 ? Math.abs(narrow - wide) < 0.5 : true;
  monoCache.set(family, mono);
  return mono;
}
