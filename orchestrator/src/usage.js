// Claude subscription usage limits (5h session / weekly / weekly Fable),
// fetched from the same account-usage endpoint Claude Code's own CLI and
// claude.ai's "Usage limits" settings page read from — there is no public,
// documented API for this. The endpoint and its Bearer-token auth (the same
// `sk-ant-oat01-…` setup-token this app already stores per account, see
// accounts.js) were confirmed by inspecting the Claude Code CLI binary's own
// property accesses and by a live probe (an invalid token gets back a real
// `401 authentication_error`, not a 404 — the endpoint exists and expects this
// auth). The exact response shape is NOT documented, so every field below is
// read defensively: a shape we don't recognize just leaves that bucket null
// rather than fabricating a number. This could change or break without
// notice — it's not a stable contract Anthropic has committed to.
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

// A 403 here always means the same thing: every account this app holds comes
// from `claude setup-token`, which mints an inference-only token that
// permanently lacks the `user:profile` scope this endpoint requires (confirmed
// by inspecting the Claude Code CLI binary) — a full `claude login` session
// would have it, but this app doesn't support driving that flow yet. Surface
// that plainly instead of a raw HTTP dump; UsageBars.tsx matches this exact
// string to render it without the generic wrapper.
export const SCOPE_ERROR =
  'Usage limits require a full account login (not available with a setup-token)';

function bucket(raw) {
  if (!raw || typeof raw.utilization !== 'number') return null;
  const resetsAt = raw.resets_at ? Date.parse(raw.resets_at) : NaN;
  return { utilization: raw.utilization, resetsAt: Number.isFinite(resetsAt) ? resetsAt : null };
}

// The CLI's own code destructures `five_hour`/`seven_day`/`seven_day_opus`/
// `seven_day_sonnet` by name (confirmed), but never a distinct weekly-Fable
// bucket — so its exact key is unconfirmed. Try the spellings that would
// match the opus/sonnet pattern; fall back to unavailable rather than guess
// wrong and show a number that isn't really Fable's.
function fableBucket(body) {
  return bucket(body.seven_day_fable ?? body.fable ?? body.seven_day?.fable ?? null);
}

export function normalizeUsage(body) {
  return {
    fetchedAt: Date.now(),
    session: bucket(body.five_hour),
    week: bucket(body.seven_day),
    fable: fableBucket(body || {}),
  };
}

export async function fetchUsage(token, fetchImpl = fetch) {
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
  return normalizeUsage(await res.json());
}
