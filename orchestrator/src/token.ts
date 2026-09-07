// Retained for displaying legacy setup-token records.
export const TOKEN_PREFIX = 'sk-ant-oat01-';

// Best-effort: pull the OAuth URL out of the output so the UI can offer a
// manual "open in browser" link if auto-open didn't fire.
export function extractUrl(text: unknown): string | null {
  const m = String(text).match(/https:\/\/[^\s"']*(?:oauth|claude\.ai)[^\s"']*/i);
  return m ? m[0] : null;
}
