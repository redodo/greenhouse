// The Codex credential the host holds: reading the tokens `codex login` writes,
// the account id/plan/expiry off the access token's own claims, the OAuth
// refresh (mocked fetch, a real one would rotate the human's refresh token),
// and the usage endpoint's shape. Every reader is defensive: a body it doesn't
// recognize leaves a bucket null rather than inventing a number.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  tokensFromAuthJson,
  claimsFromAccessToken,
  normalizeCodexUsage,
  refreshCodexTokens,
  codexAccessToken,
  CODEX_CLIENT_ID,
} from '../src/codex-auth.ts';

// A JWT with a Codex `https://api.openai.com/auth` claim and an expiry. No
// signature, nothing checks one, the same as the real reader.
function jwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`;
}
const EXP = Math.floor(Date.now() / 1000) + 3600;
const ACCESS = jwt({
  exp: EXP,
  'https://api.openai.com/auth': { chatgpt_account_id: 'acct-123', chatgpt_plan_type: 'plus' },
});

test('reads the account id, plan and expiry off the access token', () => {
  const c = claimsFromAccessToken(ACCESS);
  assert.equal(c.accountId, 'acct-123');
  assert.equal(c.planType, 'plus');
  assert.equal(c.expiresAt, EXP * 1000);
});

test('parses an auth.json into a credential, taking the account id from the token when the file omits it', () => {
  const t = tokensFromAuthJson({ tokens: { access_token: ACCESS, refresh_token: 'rt-1' } });
  assert.equal(t?.accessToken, ACCESS);
  assert.equal(t?.refreshToken, 'rt-1');
  assert.equal(t?.accountId, 'acct-123');
  assert.equal(t?.planType, 'plus');
  // A file with no tokens object is not a credential.
  assert.equal(tokensFromAuthJson({ OPENAI_API_KEY: null }), null);
});

test('normalizes the usage endpoint into session/week buckets, with reset in ms', () => {
  const usage = normalizeCodexUsage({
    rate_limit: {
      primary_window: { used_percent: 12, reset_at: 1_700_000_000 },
      secondary_window: { used_percent: 34, reset_at: 1_700_600_000 },
    },
  });
  assert.deepEqual(usage.session, { utilization: 12, resetsAt: 1_700_000_000_000 });
  assert.deepEqual(usage.week, { utilization: 34, resetsAt: 1_700_600_000_000 });
  assert.equal(usage.weekScoped, null); // Codex has no per-model weekly window
  // A body without a rate_limit leaves both buckets null rather than throwing.
  assert.deepEqual(normalizeCodexUsage({}).session, null);
});

test('refresh posts the CLI grant and reads the new access token', async () => {
  let sent: { url: string; body: string } | null = null;
  const fakeFetch = (async (url: string, init: RequestInit) => {
    sent = { url: String(url), body: String(init.body) };
    return { ok: true, json: async () => ({ access_token: ACCESS, refresh_token: 'rt-2' }) } as Response;
  }) as unknown as typeof fetch;
  const t = await refreshCodexTokens({ refreshToken: 'rt-1' }, fakeFetch);
  assert.match(sent!.url, /auth\.openai\.com\/oauth\/token/);
  assert.match(sent!.body, new RegExp(`client_id=${CODEX_CLIENT_ID.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(sent!.body, /grant_type=refresh_token/);
  assert.equal(t.refreshToken, 'rt-2');
  assert.equal(t.accountId, 'acct-123');
});

test('a still-valid access token is used as-is, no refresh', async () => {
  const fakeFetch = (async () => {
    throw new Error('should not fetch');
  }) as unknown as typeof fetch;
  const tokens = { accessToken: ACCESS, refreshToken: 'rt-1', accountId: 'acct-123', planType: 'plus', expiresAt: EXP * 1000 };
  const out = await codexAccessToken(tokens, {}, fakeFetch);
  assert.equal(out, tokens); // same object, untouched
});
