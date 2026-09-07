// Whether a newer Claude Code CLI has been published than what's baked into
// the sandbox image, shown in Configuration → Claude Code, and installed from
// there by hand or automatically (Orchestrator#refreshClaudeUpdate), since a
// new release sometimes unlocks new models. There's no dedicated version-check
// API; this
// reads the same public npm registry endpoint `npm view
// @anthropic-ai/claude-code version` itself hits, so it needs no credentials
// and works from the host (the orchestrator, not a task container).
const REGISTRY_URL = 'https://registry.npmjs.org/@anthropic-ai/claude-code/latest';

export async function fetchLatestClaudeVersion(fetchImpl = fetch) {
  const res = await fetchImpl(REGISTRY_URL, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`npm registry fetch failed: HTTP ${res.status}`);
  const body = (await res.json()) as { version?: string };
  if (!body.version) throw new Error('npm registry response missing version');
  return body.version;
}
