// Claude subscription usage limits (5h session / weekly / per-model weekly):
// the endpoint, the OAuth refresh a 'login' account needs to keep talking to
// it, and the account-picking logic the orchestrator polls on a timer. One
// file because it's one story — the refresh machinery exists purely so this
// fetch has a live `user:profile` token to send.
//
// The usage endpoint is the same one Claude Code's own CLI and claude.ai's
// "Usage limits" settings page read from — there is no public, documented API
// for this. The endpoint and its Bearer-token auth were confirmed by
// inspecting the Claude Code CLI binary's own property accesses and by a live
// probe (an invalid token gets back a real `401 authentication_error`, not a
// 404 — the endpoint exists and expects this auth). The exact response shape
// is NOT documented, so every field below is read defensively: a shape we
// don't recognize just leaves that bucket null rather than fabricating a
// number. This could change or break without notice — it's not a stable
// contract Anthropic has committed to.
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

// A 403 means a plain `claude setup-token` — this app's original, still-
// default credential kind (accounts.ts) — which mints an inference-only token
// permanently lacking the `user:profile` scope this endpoint requires
// (confirmed by inspecting the Claude Code CLI binary). A 'login' account
// (Orchestrator#beginLogin, a full `claude auth login`) has that scope and
// won't hit this; usageForAccounts() prefers one when present. Surface the
// setup-token case plainly instead of a raw HTTP dump; UsageBars.tsx matches
// this exact string to render it without the generic wrapper.
import { defaultAccountId } from './accounts.ts';
import type { Account } from './accounts.ts';

export const SCOPE_ERROR =
  'Usage limits require a full account login (not available with a setup-token)';

// One usage window as the endpoint reports it, and as the app renders it.
export type UsageBucket = { utilization: number; resetsAt: number | null };
// The weekly window that covers one model rather than everything: the same
// third bar claude.ai's own "Usage limits" page draws under "All models". It
// carries its own label because the model it is scoped to is the endpoint's to
// name, not ours (see scopedWeek below).
export type ScopedUsageBucket = UsageBucket & { label: string };
export type Usage = {
  fetchedAt: number | null;
  session: UsageBucket | null;
  week: UsageBucket | null;
  weekScoped: ScopedUsageBucket | null;
  error?: string | null;
};

function bucket(raw: unknown): UsageBucket | null {
  const b = raw as { utilization?: unknown; resets_at?: string } | null;
  if (!b || typeof b.utilization !== 'number') return null;
  const resetsAt = b.resets_at ? Date.parse(b.resets_at) : NaN;
  return { utilization: b.utilization, resetsAt: Number.isFinite(resetsAt) ? resetsAt : null };
}

// The per-model weekly limit, read out of the response's `limits` array: the
// entry of kind 'weekly_scoped' whose `scope` names a model. Today that model
// is Fable, and the label is taken from the response rather than hardcoded, so
// a plan scoped to some other model renders that model's name instead of
// lying about which usage the bar is showing — the same reason nothing else
// here fabricates a number it didn't get back.
//
// The older top-level `seven_day_opus`/`seven_day_sonnet` keys look like they
// should carry this and do not: on a live probe of two subscriptions they both
// came back `null` while the scoped entry in `limits` held the number
// claude.ai was drawing at that moment. Read defensively like every other
// field here — an array we don't recognize just leaves the bucket null.
type ScopedLimit = {
  kind?: unknown;
  percent?: unknown;
  resets_at?: string;
  scope?: { model?: { display_name?: unknown } | null } | null;
};

function scopedWeek(raw: unknown): ScopedUsageBucket | null {
  if (!Array.isArray(raw)) return null;
  for (const entry of raw as ScopedLimit[]) {
    if (!entry || entry.kind !== 'weekly_scoped' || typeof entry.percent !== 'number') continue;
    const label = entry.scope?.model?.display_name;
    if (typeof label !== 'string' || !label) continue;
    const resetsAt = entry.resets_at ? Date.parse(entry.resets_at) : NaN;
    return { label, utilization: entry.percent, resetsAt: Number.isFinite(resetsAt) ? resetsAt : null };
  }
  return null;
}

export function normalizeUsage(body: { five_hour?: unknown; seven_day?: unknown; limits?: unknown }): Usage {
  return {
    fetchedAt: Date.now(),
    session: bucket(body.five_hour),
    week: bucket(body.seven_day),
    weekScoped: scopedWeek(body.limits),
  };
}

export async function fetchUsage(token: string, fetchImpl: typeof fetch = fetch): Promise<Usage> {
  const res = await fetchImpl(USAGE_URL, {
    headers: {
      Authorization: `Bearer ${token}`,
      'anthropic-version': '2023-06-01',
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    if (res.status === 403) throw new Error(SCOPE_ERROR);
    const body = await res.text().catch(() => '');
    throw new Error(`usage fetch failed: HTTP ${res.status}${body ? ` — ${body.slice(0, 200)}` : ''}`);
  }
  return normalizeUsage((await res.json()) as { five_hour?: unknown; seven_day?: unknown; limits?: unknown });
}

// ---- refresh machinery for 'login' accounts ------------------------------
//
// A "login" account (accounts.ts) is the second, higher-privilege credential
// kind, obtained via `claude auth login` (full interactive browser OAuth) as
// opposed to `claude setup-token`'s inference-only token. It carries
// `user:profile`, the scope the endpoint above requires (see SCOPE_ERROR) —
// the whole reason this machinery exists.
//
// There is no public documentation for any of this — same situation as the
// endpoint itself — so every constant and the request/response shape below
// were read directly off the Claude Code CLI binary (`claude auth login`'s own
// login/refresh implementation):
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

export type RefreshedLogin = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[] | undefined;
};

export async function refreshLogin(
  { refreshToken, clientId, scopes }: { refreshToken: string; clientId?: string; scopes?: string[] },
  fetchImpl: typeof fetch = fetch,
): Promise<RefreshedLogin> {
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
    let parsed: { error?: string } | undefined;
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
  const data = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in: number;
    scope?: string;
  };
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken,
    expiresAt: Date.now() + data.expires_in * 1000,
    scopes: data.scope ? data.scope.split(' ').filter(Boolean) : scopes,
  };
}

// A ready-to-use access token for `account`: a setup-token account's own
// stored token, unchanged (it's already long-lived); a 'login' account's
// accessToken, refreshed first via refreshLogin() above if it's at/near
// expiry. A refresh updates `account` in place and calls `onRefreshed` so the
// caller can persist it (quietly — no accounts:updated spam on every usage
// poll), and the next call reuses it rather than refreshing again. Throws
// LoginExpiredError if the refresh_token itself is dead — usageForAccount
// surfaces that message as-is, distinct from a transient network failure.
export async function accessTokenFor(
  account: Account | null | undefined,
  { onRefreshed }: { onRefreshed?: (a: Account) => void } = {},
): Promise<string> {
  if (!account) return '';
  // A Codex account has no Claude token; it is never a Claude usage account (see
  // usageAccounts) and the orchestrator fetches its usage a different way.
  if (account.type === 'codex') return '';
  if (account.type !== 'login') return account.token || '';
  const EXPIRY_SKEW_MS = 60_000;
  if (account.expiresAt && account.expiresAt - EXPIRY_SKEW_MS > Date.now()) return account.accessToken || '';
  Object.assign(
    account,
    await refreshLogin({
      refreshToken: account.refreshToken,
      clientId: account.clientId,
      scopes: account.scopes,
    }),
  );
  if (onRefreshed) onRefreshed(account);
  return account.accessToken;
}

// Which of the configured accounts to ask about the limits: *every* 'login'
// account, since each is its own subscription with its own limits and the UI
// shows them side by side — and they're the only kind that can actually return
// real numbers (see SCOPE_ERROR). If there are none, the default account (the
// same one getTokenStatus()/tokenForTask() answer with, just lower-priority
// here than a login account): a setup-token-only setup still hits SCOPE_ERROR,
// which is the correct, honest outcome, and showing that once beats repeating
// it per account. Empty when there are no accounts at all.
export function usageAccounts(accounts: Account[]): Account[] {
  // Codex accounts have their own usage source (codex-auth.ts), fetched
  // separately, so this considers only Claude accounts.
  const claude = accounts.filter((a) => a.type !== 'codex');
  const logins = claude.filter((a) => a.type === 'login');
  if (logins.length) return logins;
  const id = defaultAccountId(claude);
  const fallback = claude.find((a: Account) => a.id === id) || claude[0];
  return fallback ? [fallback] : [];
}

// Fetch one account's limits. `previous` is the caller's last-known usage (or
// null before the first fetch): a failure keeps its buckets as-is under an
// `error`, so the UI shows stale-but-real numbers rather than blanking out.
//
// Never throws — a missing account, a network blip, a dead refresh_token and
// an unrecognized response all arrive as that same `error` string.
export async function usageForAccount(
  account: Account | null | undefined,
  previous: Usage | null = null,
  { onRefreshed }: { onRefreshed?: (a: Account) => void } = {},
): Promise<Usage> {
  const failed = (error: string): Usage => ({ fetchedAt: null, session: null, week: null, weekScoped: null, ...previous, error });
  if (!account) return failed('no Claude account configured');
  try {
    const token = await accessTokenFor(account, { onRefreshed });
    return { ...(await fetchUsage(token)), error: null };
  } catch (e) {
    return failed((e instanceof Error && e.message) || String(e));
  }
}
