// The two agent CLIs the sandbox image installs, and the one thing the
// orchestrator does with each of them outside a task: keep the installed
// version pinned and fresh. Configuration → Agent CLIs shows one card per CLI
// (installed version against npm's `latest`, an Update button) and, with the
// automatic update on, the periodic check moves the pin and rebuilds the image
// on its own (Orchestrator#refreshCliUpdate). Both go through this table, so
// adding a CLI is one row here plus its install step in the Containerfile.
//
// There is no dedicated version-check API for either; this reads the same
// public npm registry endpoint `npm view <package> version` itself hits, so it
// needs no credentials and works from the host.
import type { Vendor } from './agent-session.ts';

export type AgentCli = {
  vendor: Vendor;
  // What the human sees the CLI called.
  label: string;
  // The npm package the Containerfile installs, and the binary it puts on PATH.
  pkg: string;
  binary: string;
  // The settings keys holding the pin and the automatic-update switch
  // (settings.ts), and the Containerfile build argument the pin reaches it as.
  settingsKey: 'claudeCodeVersion' | 'codexVersion';
  autoUpdateKey: 'claudeAutoUpdate' | 'codexAutoUpdate';
  buildArg: 'CLAUDE_CODE_VERSION' | 'CODEX_VERSION';
};

export const AGENT_CLIS: Record<Vendor, AgentCli> = {
  claude: {
    vendor: 'claude',
    label: 'Claude Code',
    pkg: '@anthropic-ai/claude-code',
    binary: 'claude',
    settingsKey: 'claudeCodeVersion',
    autoUpdateKey: 'claudeAutoUpdate',
    buildArg: 'CLAUDE_CODE_VERSION',
  },
  codex: {
    vendor: 'codex',
    label: 'Codex',
    pkg: '@openai/codex',
    binary: 'codex',
    settingsKey: 'codexVersion',
    autoUpdateKey: 'codexAutoUpdate',
    buildArg: 'CODEX_VERSION',
  },
};

export async function fetchLatestCliVersion(cli: Vendor, fetchImpl = fetch) {
  const url = `https://registry.npmjs.org/${AGENT_CLIS[cli].pkg}/latest`;
  const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`npm registry fetch failed: HTTP ${res.status}`);
  const body = (await res.json()) as { version?: string };
  if (!body.version) throw new Error('npm registry response missing version');
  return body.version;
}

// The version out of a CLI's `--version` line. The two print different shapes,
// `2.1.263 (Claude Code)` and `codex-cli 0.153.4`, and both hold exactly one
// dotted number.
export function parseCliVersion(out: string): string | null {
  const m = out.match(/\d+\.\d+\.\d+\S*/);
  return m ? m[0] : null;
}
