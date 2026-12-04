import path from 'node:path';

import { validateProjectContainerfile } from './podman.ts';
import { parseChecks } from './checks.ts';
import { parseLspServers } from './git.ts';
import { LIVE_REVISION_CONTAINERFILE, validateLiveRevisionContainerfile } from './live-revision.ts';
import { LIVE_VIEW_FILE, parseLiveViewConfig } from './live-view.ts';

// Developer-local, uncommitted `.greenhouse/` files — design/configuration.md §1's
// "Project - developer" scope, which the config model already reserved and named
// but nothing filled in until now.
//
// A project whose repo commits no `.greenhouse/` at all — someone else's repo, a
// work repo the squad hasn't onboarded — has no language server, no derived image
// and no checks, and the human can't fix that by committing files to a repo that
// isn't theirs to commit to. So the same files can live here instead, under
// Greenhouse's own per-project state dir (config.projectsDir), private to this
// install and never touching the repo.
//
// Three properties, all deliberate:
//
//   - **Per file, whole file, never a merge.** If the overlay has `lsp.json`, it
//     *is* the `lsp.json` and the committed one isn't consulted. Same rule
//     git.ts's resolveProjectConfigDir already applies to `.greenhouse` vs
//     `.adoption`: never a mix of the two. A Containerfile is a layer stack and an
//     `lsp.json` is a registry; half-merging either produces a config nobody
//     wrote. Per-*file* granularity is still right, because the files are
//     independent — overriding `lsp.json` while inheriting the committed
//     `Containerfile` is coherent and probably common.
//   - **Ref-independent.** The overlay has no git ref, so it applies to whatever
//     ref the caller would otherwise have read. That is what makes it work at all
//     for a repo where no ref has a `.greenhouse/`.
//   - **Not agent-reachable.** This directory is NEVER mounted into a container
//     (see ensureContainer, which mounts only `memory/` from under projectsDir).
//     That is what keeps the base-tip gating's rationale intact: the point of
//     reading a task's config from the base tip is that *the agent* can't widen
//     its own sandbox mid-task, and an unmounted host directory only the human
//     edits in the app is not something the agent can write.
//
// It applies everywhere a `.greenhouse/` file is read, task containers included —
// one rule, no per-reader exceptions, so "which config am I running?" has a single
// answer. The cost is reproducibility (your agent's image can differ from a
// teammate's for the same repo at the same commit), which the app's "local config"
// marker exists to mitigate.

// Every `.greenhouse/` surface the overlay can hold, in the order the settings UI
// lists them. `checks.yml` is accepted as an alternative spelling on read
// (checks.ts takes both) but never the one we write.
//
// `live-revision/` is a **directory** rather than a file, and the only one
// (design/live-revision-spike.md §2.1): its Containerfile has siblings — a start
// script, a seed script, a landing page — that ride along in the build context, so
// what the overlay replaces is a bundle. Everything below therefore takes one
// optional directory segment, still confined to the overlay dir by the same
// containment check a bare filename gets.
export const LOCAL_CONFIG_ENTRIES = [
  { name: 'Containerfile', kind: 'file' },
  { name: 'lsp.json', kind: 'file' },
  { name: 'checks.yaml', kind: 'file' },
  { name: 'live-revision', kind: 'dir' },
  { name: LIVE_VIEW_FILE, kind: 'file' },
];
export const LOCAL_CONFIG_FILES = LOCAL_CONFIG_ENTRIES.filter((e) => e.kind === 'file').map((e) => e.name);
const READABLE_CONFIG_FILES = new Set([
  ...LOCAL_CONFIG_FILES,
  'checks.yml',
  'live-revision/Containerfile',
]);

// `greenhouse/` without the leading dot: it isn't hidden inside a repo, it's a
// normal directory in our own state dir, and the dot would only invite confusion
// with the repo's own `.greenhouse/`.
export function projectConfigDir(projectsDir: string, projectId: string): string {
  return path.join(projectsDir, projectId, 'greenhouse');
}

// Confine a name to the overlay dir — these arrive from the renderer as plain
// strings, so guard the same way resolveMemoryPath does for a memory note. One
// directory segment is allowed (`live-revision/Containerfile`), and the resolved
// path is checked to still be inside the overlay dir rather than trusting the
// allowlist to have covered every way of writing `..`.
export function localConfigPath(projectsDir: string, projectId: string, name: string): string {
  const rel = String(name || '');
  if (!READABLE_CONFIG_FILES.has(rel)) {
    throw new Error(
      `not a project config file: ${name} (expected one of ${[...READABLE_CONFIG_FILES].join(', ')})`,
    );
  }
  const dir = projectConfigDir(projectsDir, projectId);
  const abs = path.resolve(dir, rel);
  if (abs !== dir && !abs.startsWith(dir + path.sep)) {
    throw new Error(`not a project config filename: ${name}`);
  }
  return abs;
}

// The overlay's own `live-revision/` bundle directory, whether or not it exists —
// what the settings UI opens in the file manager, since a directory of arbitrary
// siblings is a thing to edit with a file manager rather than in a textarea.
export function localConfigDir(projectsDir: string, projectId: string, name: string): string {
  const entry = LOCAL_CONFIG_ENTRIES.find((e) => e.name === name && e.kind === 'dir');
  if (!entry) throw new Error(`not a project config directory: ${name}`);
  return path.join(projectConfigDir(projectsDir, projectId), entry.name);
}

// Reject a local config file the readers would silently ignore, at the moment it's
// saved rather than minutes later when a peek says "no language server". Each
// file's validator is the one its real reader already uses, so what passes here is
// exactly what will take effect. Returns a list of non-fatal warnings (entries the
// reader will drop); throws for a body that is outright invalid.
export function validateLocalConfigFile(name: string, text: unknown): string[] {
  const body = String(text ?? '');
  const warnings: string[] = [];
  if (name === 'Containerfile') {
    validateProjectContainerfile(body); // throws with the offending line number
    if (!body.trim()) warnings.push('Empty — the project will use the plain base image.');
    return warnings;
  }
  // The opposite validator, for the opposite kind of file: a Live Revision's is
  // standalone, so it must declare a FROM where the one above may not (§2.1).
  if (name === LIVE_REVISION_CONTAINERFILE) {
    validateLiveRevisionContainerfile(body);
    return warnings;
  }
  if (name === 'lsp.json') {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(body);
    } catch (e) {
      throw new Error(`lsp.json is not valid JSON: ${(e as Error).message}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('lsp.json must be a JSON object mapping a language id to its server');
    }
    // readProjectLspServers drops a malformed entry by design rather than failing a
    // review — so say which ones, here, where it's still a typo and not a mystery.
    const kept = parseLspServers(body) || {};
    for (const langId of Object.keys(parsed)) {
      if (!kept[langId]) warnings.push(`"${langId}" will be ignored — it needs a non-empty "command" array of strings.`);
      else if (!kept[langId].extensions) warnings.push(`"${langId}" has no "extensions", so it will never match a file.`);
    }
    return warnings;
  }
  if (name === LIVE_VIEW_FILE) {
    parseLiveViewConfig(body, LIVE_VIEW_FILE); // throws naming the problem
    return warnings;
  }
  if (name === 'checks.yaml' || name === 'checks.yml') {
    const { checks, errors } = parseChecks(body);
    if (errors.length) throw new Error(errors.join('; '));
    if (!checks.length) warnings.push('No checks defined — nothing will run.');
    return warnings;
  }
  return warnings;
}
