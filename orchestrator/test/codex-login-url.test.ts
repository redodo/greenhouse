// beginCodexLogin spawns `codex login` and shows the authorize URL the CLI
// prints as the fallback link, scraped with the same extractUrl the Claude
// flows use. The output below is what codex-cli 0.153.4 writes to stderr on a
// machine with no browser opener, byte for byte apart from the PKCE and state
// values: the first URL in it is the local callback server's, which must not
// be the one shown.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { extractUrl } = await import('../src/token.ts');

const AUTHORIZE =
  'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_EMoamEEZ73f0CkXaXp7hrann' +
  '&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback' +
  '&scope=openid%20profile%20email%20offline_access%20api.connectors.read%20api.connectors.invoke' +
  '&code_challenge=GW_S3_K1WAd1ODpyu5QqMIFNtQ4pKcTmBpPUgENHll8&code_challenge_method=S256' +
  '&id_token_add_organizations=true&codex_cli_simplified_flow=true' +
  '&state=R1q03C0A7kzpabmn50Fs9Oli5m1woG3hwwtQByBRCX0&originator=codex_cli_rs';

const STDERR = [
  'Starting local login server on http://localhost:1455.',
  'If your browser did not open, navigate to this URL to authenticate:',
  '',
  AUTHORIZE,
  '',
  'On a remote or headless machine? Use `codex login --device-auth` instead.',
  '',
].join('\n');

test("the fallback link is the authorize page, not the CLI's local callback server", () => {
  assert.equal(extractUrl(STDERR), AUTHORIZE);
});

test('nothing is shown until the URL line has arrived', () => {
  assert.equal(extractUrl(STDERR.slice(0, STDERR.indexOf('https://'))), null);
});
