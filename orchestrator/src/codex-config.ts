// What a Codex task finds at home: the `config.toml` the orchestrator writes into
// the task's `$CODEX_HOME` before the app-server is spawned, and the model
// catalogue the app-server answers `model/list` with, as the choices the
// new-request form offers for a Codex account.
//
// Both paths are on the /workspace bind mount, so the orchestrator writes the
// config from the host and Codex's own state (the thread's rollout file, its
// SQLite databases) survives a container recreation the same way Claude Code's
// session under /workspace/.home/.claude does.

// Where Codex keeps its state inside the container. Beside Claude Code's
// `~/.claude` under the same HOME, so both CLIs' state persists on the mount.
export const CODEX_HOME = '/workspace/.home/.codex';

// Where the project's memory directory is mounted for a Codex task. Claude
// Code's own auto-memory path serves that purpose for a Claude task; Codex has
// no such path, so the prompt names this one (prompts/subprompts/memories.njk).
export const CODEX_MEMORY_DIR = '/workspace/.home/memory';

// Where the workspace-relative `$CODEX_HOME` sits on the host: `<workspace_dir>`
// is what the container sees as /workspace.
export function codexHomeOnHost(workspaceDir: string) {
  return `${workspaceDir}/.home/.codex`;
}

// The per-task config.toml. Nothing in it is a choice the human makes: the
// sandbox settings are the container-is-the-boundary position Claude Code gets
// as `--dangerously-skip-permissions`, the attribution is left to the
// prepare-commit-msg hook (which credits the exact model, where Codex's own
// default would write a generic "Codex"), and the MCP server is the one every
// task runs, handed the environment it reads. Codex hands an MCP server only
// the `env` table, not its own environment, which is why SIGNAL_FILE and
// TASK_ID are listed here rather than inherited (design/codex-support.md §2.6).
export function renderCodexConfig({
  taskId,
  repoDir = '/workspace/repo',
  mcpServerPath = '/opt/greenhouse-agent/server.js',
}: {
  taskId: string;
  repoDir?: string;
  mcpServerPath?: string;
}) {
  const q = (s: string) => JSON.stringify(s); // TOML basic strings share JSON's escaping for these values
  return [
    `# Written by the Greenhouse orchestrator for one task (orchestrator/src/codex-config.ts).`,
    `# The container is the sandbox, so Codex's own is off, and nothing is ever approved by hand.`,
    `sandbox_mode = "danger-full-access"`,
    `approval_policy = "never"`,
    `# The sandbox's prepare-commit-msg hook credits the exact model as a co-author.`,
    `commit_attribution = ""`,
    ``,
    `[projects.${q(repoDir)}]`,
    `trust_level = "trusted"`,
    ``,
    `[mcp_servers.greenhouse-agent]`,
    `command = "node"`,
    `args = [${q(mcpServerPath)}]`,
    `startup_timeout_sec = 20`,
    ``,
    `[mcp_servers.greenhouse-agent.env]`,
    `SIGNAL_FILE = ${q(`${repoDir}/.agent/signals.jsonl`)}`,
    `TASK_ID = ${q(taskId)}`,
    `GREENHOUSE_SESSION_ID = ${q(taskId)}`,
    ``,
  ].join('\n');
}

// One entry of the Codex model catalogue, as the app offers it: the id
// `thread/start` takes, the name the human sees (and the commit trailer
// credits), and the effort ladder this model accepts.
export type CodexModel = {
  id: string;
  displayName: string;
  efforts: string[];
  defaultEffort: string;
  isDefault: boolean;
};

// What `model/list` answers, as far as this reads it.
type CatalogueEntry = {
  id?: unknown;
  model?: unknown;
  displayName?: unknown;
  hidden?: unknown;
  isDefault?: unknown;
  defaultReasoningEffort?: unknown;
  supportedReasoningEfforts?: unknown;
};

// The catalogue as `model/list` answered it for a signed-in Plus account on
// Codex 0.153.4, kept for an account whose own catalogue has not been read yet
// (an install without the host `codex` binary never asks). Nothing depends on
// this being complete: a model missing here is still typed into the form's
// field by id.
export const FALLBACK_CODEX_MODELS: CodexModel[] = [
  { id: 'gpt-6-astra', displayName: 'GPT-6-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'low', isDefault: true },
  { id: 'gpt-5.6-sol', displayName: 'GPT-5.6-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'low', isDefault: false },
  { id: 'gpt-5.6-terra', displayName: 'GPT-5.6-Terra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'medium', isDefault: false },
  { id: 'gpt-5.6-luna', displayName: 'GPT-5.6-Luna', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium', isDefault: false },
  { id: 'gpt-5.5', displayName: 'GPT-5.5', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium', isDefault: false },
  { id: 'gpt-5.4-mini', displayName: 'GPT-5.4-Mini', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium', isDefault: false },
];

// `model/list`'s `data`, reduced to the fields above. Hidden models are left
// out: the catalogue marks the ones the CLI's own picker does not offer. An
// entry this cannot read is skipped rather than guessed at.
export function modelsFromCatalogue(data: unknown): CodexModel[] {
  if (!Array.isArray(data)) return [];
  const out: CodexModel[] = [];
  for (const raw of data as CatalogueEntry[]) {
    const id = typeof raw?.model === 'string' ? raw.model : typeof raw?.id === 'string' ? raw.id : null;
    if (!id || raw.hidden === true) continue;
    const efforts = Array.isArray(raw.supportedReasoningEfforts)
      ? raw.supportedReasoningEfforts
          .map((e: { reasoningEffort?: unknown } | string) =>
            typeof e === 'string' ? e : typeof e?.reasoningEffort === 'string' ? e.reasoningEffort : null,
          )
          .filter((e): e is string => !!e)
      : [];
    const defaultEffort =
      typeof raw.defaultReasoningEffort === 'string' && raw.defaultReasoningEffort
        ? raw.defaultReasoningEffort
        : efforts[0] || 'medium';
    out.push({
      id,
      displayName: typeof raw.displayName === 'string' && raw.displayName ? raw.displayName : id,
      efforts: efforts.length ? efforts : [defaultEffort],
      defaultEffort,
      isDefault: raw.isDefault === true,
    });
  }
  return out;
}

// The name the commit trailer credits for a Codex model id: the catalogue's
// display name, or the id itself for a model the catalogue does not know (a
// model is never left uncredited over a stale list).
export function codexModelName(models: CodexModel[] | null | undefined, id: string) {
  return (models || []).find((m) => m.id === id)?.displayName || FALLBACK_CODEX_MODELS.find((m) => m.id === id)?.displayName || id;
}

// The model a Codex account runs when it names none: the catalogue's default,
// else the first entry.
export function defaultCodexModel(models: CodexModel[] | null | undefined) {
  const list = models && models.length ? models : FALLBACK_CODEX_MODELS;
  return (list.find((m) => m.isDefault) || list[0]).id;
}
