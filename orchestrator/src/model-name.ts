// The display name of a Claude model, derived from the model id Claude Code
// reports for a turn (`claude-opus-5` → "Claude Opus 5"). Used for the
// `Co-Authored-By` trailer the sandbox's `prepare-commit-msg` hook adds, which
// wants the exact model and version rather than a bare "Claude".
//
// Derived rather than table-driven on purpose: a new model appears whenever
// Claude Code is updated, and a table we didn't update would credit the wrong
// version (or nothing) for it. Every current id is `claude-<family>-<version…>`
// with an optional dated snapshot suffix, and the pre-4 ids put the version
// first (`claude-3-5-sonnet-20241022`) — so read the numbers as the version and
// the word as the family, whichever order they came in:
//
//   claude-opus-5              → Claude Opus 5
//   claude-opus-4-8            → Claude Opus 4.8
//   claude-haiku-4-5-20251001  → Claude Haiku 4.5
//   claude-3-5-sonnet-20241022 → Claude Sonnet 3.5
//
// Returns null when there's no family word to name (an empty or unrecognizable
// id) — the hook then leaves the message alone rather than crediting a guess.

const NUM = String.raw`(?!\d{8}(?:-|$))\d+[a-z]*`;
const VERSION = String.raw`${NUM}(?:-${NUM})*`;
const FAMILY = String.raw`[a-z]+`;
const MODEL_ID = new RegExp(
  String.raw`^claude(?:-(?<early>${VERSION}))?-(?<family>${FAMILY})(?:-(?<late>${VERSION}))?(?:-(?<snapshot>\d{8}))?$`,
);

export function modelDisplayName(modelId: string | null | undefined): string | null {
  if (!modelId) return null;

  const { early, family, late } = MODEL_ID.exec(modelId)?.groups ?? {};
  if (!family) return null;

  const version = (early || late || '').replaceAll('-', '.');
  const name = family[0].toUpperCase() + family.slice(1);
  return ['Claude', name, version].filter(Boolean).join(' ');
}

// A task's `model` field isn't always a bare Claude Code alias/id: this one
// value stands for 'opus' with `/fast` mode's setting pre-enabled (Opus-only —
// see CLAUDE.md). It's offered as its own entry in the model picker rather
// than a separate toggle, since a task's model is a one-shot choice made at
// creation time with no later UI to flip it. Translates a stored `model`, and
// the task's `advisor` if it has one, into the `claude` CLI args that actually
// produce them.
//
// The advisor is passed as the `advisorModel` setting rather than through the
// CLI's `--advisor` flag, which `claude --help` does not list. Both settings go
// in one `--settings` object (design/advisor-spike.md §1).
export const FAST_MODE_MODEL = 'opus (fast mode)';

export function claudeModelArgs(model: string | null | undefined, advisor?: string | null): string[] {
  const fast = model === FAST_MODE_MODEL;
  const settings = { ...(fast ? { fastMode: true } : {}), ...(advisor ? { advisorModel: advisor } : {}) };
  const modelArg = fast ? 'opus' : model;
  return [
    ...(modelArg ? ['--model', modelArg] : []),
    ...(Object.keys(settings).length ? ['--settings', JSON.stringify(settings)] : []),
  ];
}
