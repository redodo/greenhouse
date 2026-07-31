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
// the words as the family, whichever order they came in:
//
//   claude-opus-5              → Claude Opus 5
//   claude-opus-4-8            → Claude Opus 4.8
//   claude-haiku-4-5-20251001  → Claude Haiku 4.5
//   claude-3-5-sonnet-20241022 → Claude Sonnet 3.5
//
// Returns null when there's no family word to name (an empty or unrecognizable
// id) — the hook then leaves the message alone rather than crediting a guess.
export function modelDisplayName(modelId) {
  const parts = String(modelId || '')
    .trim()
    .toLowerCase()
    .split(/[-_.]+/)
    .filter(Boolean)
    .filter((p) => p !== 'claude')
    .filter((p) => !/^\d{8}$/.test(p)); // dated snapshot suffix, not part of the name

  const version = parts.filter((p) => /^\d+$/.test(p)).join('.');
  const family = parts
    .filter((p) => !/^\d+$/.test(p))
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join(' ');

  if (!family) return null;
  return `Claude ${family}${version ? ` ${version}` : ''}`;
}
