// The ChatGPT-subscription credential a Codex task runs under, and the two
// things the host does with it that the container never sees: refresh the
// short-lived access token, and read the plan's usage limits.
//
// A Codex account (accounts.ts's CodexLoginAccount) holds what `codex login`
// writes to `$CODEX_HOME/auth.json`: an access token, a refresh token, the
// ChatGPT account id and plan type, and when it was last refreshed. The refresh
// token stays on the host, only short-lived access tokens ever enter a
// container, handed to the in-container app-server through its client-supplied
// login (codex-session.ts), with the host answering the server's refresh
// requests here (design/codex-support.md §4.3).
//
// None of this is a documented contract. The OAuth endpoint, the public client
// id and the refresh request shape were read off the Codex CLI binary's own
// strings; the usage endpoint is the one the app-server named in an auth-refusal
// error and that `codex`'s own usage read hits. Every field below is read
// defensively, the same posture claude-usage.ts takes toward Anthropic's
// undocumented usage endpoint, so a response we do not recognize leaves a
// bucket null rather than fabricating a number. Verified against a live Plus
// subscription up to (but not including) a real token rotation, which was left
// unexercised to avoid invalidating the human's refresh token.
import type { Usage } from './claude-usage.ts';

// Read off the binary (`strings`): the token endpoint, the public OAuth client
// id every `codex login` uses (no secret, safe to bake in, like
// claude-usage.ts's CLAUDE_CODE_CLIENT_ID), and the scopes a login is issued
// with, reused on refresh.
const TOKEN_URL = 'https://auth.openai.com/oauth/token';
export const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const CODEX_SCOPES = 'openid profile email offline_access api.connectors.read api.connectors.invoke';

// The usage endpoint the app-server itself reads (it named this URL in a 401
// when asked for rate limits without auth). Answers the same rate-limit shape
// account/rateLimits/read does, which is why usage is fetched with a plain
// host-side GET rather than by spawning a second app-server per poll.
const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';

// The originator the CLI identifies itself as; the usage endpoint expects it.
const ORIGINATOR = 'codex_cli_rs';

// The refresh token dying independently of network health, revoked by the
// human, or expired from disuse, so a caller can point them at "sign in again"
// rather than retry. Mirrors claude-usage.ts's LoginExpiredError.
export class CodexLoginExpiredError extends Error {}

export type CodexTokens = {
  accessToken: string;
  refreshToken: string;
  accountId: string;
  planType: string | null;
  expiresAt: number; // ms; read from the access token's own `exp` claim
};

// The claims of a JWT, or null if it does not parse. No signature check: this
// is only ever run on a token the CLI or the OAuth endpoint just handed us, and
// all it reads is the account id, plan type and expiry the token asserts about
// itself.
function decodeJwt(token: string): Record<string, unknown> | null {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

// The ChatGPT account id, plan type and expiry a Codex access token asserts
// about itself, out of its `https://api.openai.com/auth` claim and its `exp`.
export function claimsFromAccessToken(accessToken: string): {
  accountId: string | null;
  planType: string | null;
  expiresAt: number | null;
} {
  const c = decodeJwt(accessToken) || {};
  const auth = (c['https://api.openai.com/auth'] || {}) as Record<string, unknown>;
  const accountId = typeof auth.chatgpt_account_id === 'string' ? auth.chatgpt_account_id : null;
  const planType = typeof auth.chatgpt_plan_type === 'string' ? auth.chatgpt_plan_type : null;
  const exp = typeof c.exp === 'number' ? c.exp * 1000 : null;
  return { accountId, planType, expiresAt: exp };
}

// The tokens as `codex login` writes them to auth.json, into a Codex account.
// Shape: { OPENAI_API_KEY, tokens: { access_token, refresh_token, account_id },
// last_refresh }. The account id and plan type are taken from the file when
// present and otherwise read out of the access token itself.
export function tokensFromAuthJson(json: unknown): CodexTokens | null {
  const j = json as { tokens?: { access_token?: unknown; refresh_token?: unknown; account_id?: unknown } };
  const t = j?.tokens;
  if (!t || typeof t.access_token !== 'string' || typeof t.refresh_token !== 'string') return null;
  const claims = claimsFromAccessToken(t.access_token);
  const accountId = (typeof t.account_id === 'string' && t.account_id) || claims.accountId;
  if (!accountId) return null;
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    accountId,
    planType: claims.planType,
    expiresAt: claims.expiresAt || 0,
  };
}

// Exchange a refresh token for a fresh access token. The request the CLI itself
// makes: a form-encoded POST with grant_type/refresh_token/client_id/scope. The
// new access token's own claims give the account id, plan type and expiry; the
// refresh token is reused unless the response rotates it.
export async function refreshCodexTokens(
  { refreshToken }: { refreshToken: string },
  fetchImpl: typeof fetch = fetch,
): Promise<CodexTokens> {
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: CODEX_CLIENT_ID,
      scope: CODEX_SCOPES,
    }).toString(),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 400 || res.status === 401) {
      throw new CodexLoginExpiredError('Codex login expired; sign in again');
    }
    throw new Error(`Codex token refresh failed: HTTP ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
  }
  const data = (await res.json()) as { access_token?: string; refresh_token?: string };
  if (!data.access_token) throw new Error('Codex token refresh response missing access_token');
  const claims = claimsFromAccessToken(data.access_token);
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken,
    accountId: claims.accountId || '',
    planType: claims.planType,
    expiresAt: claims.expiresAt || 0,
  };
}

// A ready-to-use access token for these tokens, refreshed first when it is
// at/near expiry. A refresh calls `onRefreshed` with the new tokens so the
// caller can persist them, exactly as accessTokenFor does for a Claude login.
export async function codexAccessToken(
  tokens: CodexTokens,
  { onRefreshed }: { onRefreshed?: (t: CodexTokens) => void } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<CodexTokens> {
  const EXPIRY_SKEW_MS = 5 * 60_000;
  if (tokens.expiresAt && tokens.expiresAt - EXPIRY_SKEW_MS > Date.now()) return tokens;
  const next = await refreshCodexTokens({ refreshToken: tokens.refreshToken }, fetchImpl);
  // Keep the account id we already had if the fresh token's claims omit it.
  const merged = { ...next, accountId: next.accountId || tokens.accountId };
  onRefreshed?.(merged);
  return merged;
}

// One rate-limit window as the usage endpoint reports it → a UsageBucket. The
// window carries `used_percent` and `reset_at` in epoch seconds.
function bucket(raw: unknown): Usage['session'] {
  const b = raw as { used_percent?: unknown; reset_at?: unknown } | null;
  if (!b || typeof b.used_percent !== 'number') return null;
  const resetsAt = typeof b.reset_at === 'number' ? b.reset_at * 1000 : null;
  return { utilization: b.used_percent, resetsAt };
}

// Normalize the usage endpoint's body into the Usage shape the sidebar renders
// (claude-usage.ts's Usage). Codex has a 5-hour `primary_window` and a weekly
// `secondary_window`, which map onto `session` and `week`; there is no
// per-model weekly window, so `weekScoped` stays null.
export function normalizeCodexUsage(body: unknown): Usage {
  const b = body as { rate_limit?: { primary_window?: unknown; secondary_window?: unknown } };
  const rl = b?.rate_limit || {};
  return {
    fetchedAt: Date.now(),
    session: bucket(rl.primary_window),
    week: bucket(rl.secondary_window),
    weekScoped: null,
  };
}

// Read this account's usage limits with a valid access token. Throws on a
// non-200 so the caller can keep the last-known numbers under an error, the way
// claude-usage.ts's usageForAccount does.
export async function fetchCodexUsage(
  { accessToken, accountId }: { accessToken: string; accountId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<Usage> {
  const res = await fetchImpl(USAGE_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'ChatGPT-Account-Id': accountId,
      originator: ORIGINATOR,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Codex usage fetch failed: HTTP ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
  }
  return normalizeCodexUsage(await res.json());
}
