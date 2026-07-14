// Curated monospace font stacks the user can pick from in Configuration.
//
// Deliberately system-based: the app only ships one monospace face (IBM Plex
// Mono, the default, loaded via @fontsource in main.tsx). Every other entry
// names a font the OS is likely to already have and ends in a generic
// `monospace` fallback, so if the picked font isn't installed the browser just
// falls back — no bundled assets, no @font-face, and the picker stays a plain
// dropdown with no typography-chooser complexity.
export const DEFAULT_MONO = "'IBM Plex Mono', ui-monospace, monospace";

// TODO: revisit a more proper, fully system-based font selection down the road
// — e.g. enumerating the fonts actually installed on the host so the user isn't
// limited to this hand-picked list. We're going with a curated dropdown for now
// out of pragmatism (no font enumeration, no typography-chooser UI to build).

// `stack` is what we store in settings and assign to the --font-mono CSS var.
// An empty stack means "use the default" (the bundled IBM Plex Mono).
export const MONO_FONTS: { label: string; stack: string }[] = [
  { label: 'IBM Plex Mono (default)', stack: '' },
  { label: 'System monospace', stack: 'ui-monospace, Menlo, Consolas, monospace' },
  { label: 'SF Mono', stack: "'SF Mono', ui-monospace, monospace" },
  { label: 'Menlo', stack: 'Menlo, monospace' },
  { label: 'Monaco', stack: 'Monaco, monospace' },
  { label: 'Consolas', stack: 'Consolas, monospace' },
  { label: 'Cascadia Code', stack: "'Cascadia Code', 'Cascadia Mono', monospace" },
  { label: 'JetBrains Mono', stack: "'JetBrains Mono', monospace" },
  { label: 'Fira Code', stack: "'Fira Code', monospace" },
  { label: 'Source Code Pro', stack: "'Source Code Pro', monospace" },
  { label: 'Courier New', stack: "'Courier New', monospace" },
];

// Resolve a stored setting value to an actual font-family stack, falling back
// to the bundled default when unset.
export function resolveMonoFont(stack: string | undefined | null): string {
  return stack && stack.trim() ? stack : DEFAULT_MONO;
}
