import fs from 'node:fs';
import path from 'node:path';

// Long-lived subscription tokens from `claude setup-token` look like
// `sk-ant-oat01-...`. They are opaque (not JWTs), so we can't read an expiry —
// status is "present + right shape + when it was saved".
export const TOKEN_PREFIX = 'sk-ant-oat01-';
const TOKEN_RE = /sk-ant-oat01-[A-Za-z0-9_-]{20,}/;

// What the UI is told about the single-token file: never the token itself.
export type TokenStatus =
  | { present: true; validPrefix: boolean; prefix: string; length: number; savedAt: number }
  | { present: false };

export function tokenStatus(tokenFile: string): TokenStatus {
  try {
    const raw = fs.readFileSync(tokenFile, 'utf8').trim();
    const st = fs.statSync(tokenFile);
    return {
      present: true,
      validPrefix: raw.startsWith(TOKEN_PREFIX),
      prefix: raw.slice(0, 14),
      length: raw.length,
      savedAt: st.mtimeMs,
    };
  } catch {
    return { present: false };
  }
}

export function validateToken(input: unknown): { ok: true; token: string } | { ok: false; error: string } {
  const token = String(input || '').trim();
  if (!token) return { ok: false, error: 'empty token' };
  if (!token.startsWith(TOKEN_PREFIX))
    return { ok: false, error: `token must start with ${TOKEN_PREFIX}` };
  if (token.length < 40) return { ok: false, error: 'token looks too short' };
  if (/\s/.test(token)) return { ok: false, error: 'token contains whitespace' };
  return { ok: true, token };
}

export function writeToken(tokenFile: string, token: string) {
  fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
  fs.writeFileSync(tokenFile, token, { mode: 0o600 });
}

// Scrape a token out of `claude setup-token` output (which is a TUI dump of
// ANSI frames). Returns the token or null.
export function extractToken(text: unknown): string | null {
  const m = String(text).match(TOKEN_RE);
  return m ? m[0] : null;
}

// Best-effort: pull the OAuth URL out of the output so the UI can offer a
// manual "open in browser" link if auto-open didn't fire.
export function extractUrl(text: unknown): string | null {
  const m = String(text).match(/https:\/\/[^\s"']*(?:oauth|claude\.ai)[^\s"']*/i);
  return m ? m[0] : null;
}
