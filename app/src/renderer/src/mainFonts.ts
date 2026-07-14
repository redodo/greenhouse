// Curated main (non-monospace) font stacks the user can pick from in
// Configuration — the sans-serif face used for essentially all UI text.
//
// Same philosophy as monoFonts.ts: the app only ships one sans face (IBM Plex
// Sans, the default, loaded via @fontsource in main.tsx). Every other entry
// names a font the OS is likely to already have and ends in a generic
// `sans-serif` fallback, so if the picked font isn't installed the browser just
// falls back — no bundled assets, no @font-face, and the picker stays a plain
// dropdown with no typography-chooser complexity.
export const DEFAULT_MAIN = "'IBM Plex Sans', system-ui, -apple-system, sans-serif";

// `stack` is what we store in settings and assign to the --font-sans CSS var.
// An empty stack means "use the default" (the bundled IBM Plex Sans).
export const MAIN_FONTS: { label: string; stack: string }[] = [
  { label: 'IBM Plex Sans (default)', stack: '' },
  { label: 'System UI', stack: 'system-ui, -apple-system, sans-serif' },
  { label: 'Helvetica Neue', stack: "'Helvetica Neue', Helvetica, sans-serif" },
  { label: 'Arial', stack: 'Arial, sans-serif' },
  { label: 'Segoe UI', stack: "'Segoe UI', sans-serif" },
  { label: 'Roboto', stack: 'Roboto, sans-serif' },
  { label: 'Inter', stack: 'Inter, sans-serif' },
  { label: 'Verdana', stack: 'Verdana, sans-serif' },
  { label: 'Georgia (serif)', stack: 'Georgia, serif' },
];

// Resolve a stored setting value to an actual font-family stack, falling back
// to the bundled default when unset.
export function resolveMainFont(stack: string | undefined | null): string {
  return stack && stack.trim() ? stack : DEFAULT_MAIN;
}
