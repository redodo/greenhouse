// Refresh machinery for "login" accounts (accounts.js) — a second, higher-
// privilege credential kind obtained via `claude auth login` (full interactive
// browser OAuth), as opposed to `claude setup-token`'s inference-only token.
// A login credential carries `user:profile`, the scope usage.js's endpoint
// requires (see usage.js's SCOPE_ERROR) — the whole reason this file exists.
//
// There is no public documentation for any of this — same situation as
// usage.js's endpoint itself — so every constant and the request/response
// shape below were read directly off the Claude Code CLI binary
// (`claude auth login`'s own login/refresh implementation):
//   - TOKEN_URL and CLAUDE_CODE_CLIENT_ID are literals baked into the CLI.
//     CLIENT_ID is a public OAuth client id (no secret — same one every
//     `claude auth login`/`claude setup-token` uses), safe to bake in here too.
//   - The refresh call the CLI itself makes is a plain JSON POST:
//     {grant_type:"refresh_token", refresh_token, client_id, scope} — mirrored
//     exactly below, including reusing the client_id/scopes the login was
//     originally issued with rather than hardcoding a fresh set.
const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
export const CLAUDE_CODE_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';

// The refresh_token itself can die independently of network health — revoked
// by the human (claude.ai session settings), or simply expired from disuse.
// Thrown distinctly so callers can point the human at "sign in again" rather
// than treat it as a transient failure worth retrying.
export class LoginExpiredError extends Error {}

export async function refreshLogin({ refreshToken, clientId, scopes }, fetchImpl = fetch) {
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId || CLAUDE_CODE_CLIENT_ID,
      scope: (scopes && scopes.length ? scopes : ['user:inference']).join(' '),
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      /* not JSON — fall through to the generic error below */
    }
    if (res.status === 400 && parsed && parsed.error === 'invalid_grant') {
      throw new LoginExpiredError('login expired — sign in again');
    }
    throw new Error(`token refresh failed: HTTP ${res.status}${body ? ` — ${body.slice(0, 200)}` : ''}`);
  }
  const data = await res.json();
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken,
    expiresAt: Date.now() + data.expires_in * 1000,
    scopes: data.scope ? data.scope.split(' ').filter(Boolean) : scopes,
  };
}
