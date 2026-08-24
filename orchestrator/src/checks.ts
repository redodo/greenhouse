import fs from 'node:fs';
import path from 'node:path';

import { readLocalConfigFile } from './git.ts';

// CI checks for a request (design/orchestrator.md §12).
//
// A repo opts in by committing a Greenhouse-specific checks manifest at
// `.greenhouse/checks.yaml` (sibling of the project Containerfile extension —
// see git.ts's resolveProjectConfigDir; `.adoption/checks.yaml` is still read
// for repos that haven't migrated off the old dir name).
// It is deliberately NOT Google Cloud Build's `cloudbuild.yaml`: real Cloud
// Build runs each step in its own `gcr.io/cloud-builders/*` image pulled over
// the network and often needs GCP credentials — infeasible under the sandbox's
// Anthropic-only egress allowlist (design/container-sandbox.md §8). Instead we
// define our own minimal, same-shape manifest whose steps run as plain shell
// commands inside the task's own container. Format:
//
//   # .greenhouse/checks.yaml
//   checks:
//     - name: build
//       run: cd app && bun install && bun run build
//     - name: test
//       run: |
//         cd app
//         bun run test
//
// Each check's `run` is executed with `bash -lc` in the clone's /workspace/repo,
// so a check reuses whatever toolchain the project's Containerfile extension
// installed. `name` labels it in the review's Checks tab; the exit code decides
// pass/fail. The top-level `checks:` key is optional (a bare top-level list is
// also accepted).

const CONFIG_DIRS = ['.greenhouse', '.adoption'];
const CHECKS_FILENAMES = ['checks.yaml', 'checks.yml'];

// Which config dir this repo's manifest lives under, on disk: read EVERYTHING
// from .greenhouse if it exists, else EVERYTHING from .adoption, else (a repo
// with neither) .greenhouse. Mirrors git.ts's resolveProjectConfigDir, but
// against the task clone's working tree at head rather than a base-branch ref.
function resolveConfigDir(repoDir: string): string {
  for (const dir of CONFIG_DIRS) {
    if (fs.existsSync(path.join(repoDir, dir))) return dir;
  }
  return CONFIG_DIRS[0];
}

// Strip a single layer of matching surrounding quotes from a scalar.
function unquote(s: string): string {
  if (s.length >= 2 && ((s[0] === '"' && s.endsWith('"')) || (s[0] === "'" && s.endsWith("'")))) {
    return s.slice(1, -1);
  }
  return s;
}

const stripInlineComment = (s: string): string => {
  // Drop a trailing ` # ...` comment from an unquoted scalar (leave `#` that is
  // part of a quoted value or glued to text alone).
  if (s[0] === '"' || s[0] === "'") return s;
  const m = s.match(/\s#.*$/);
  return m ? s.slice(0, m.index) : s;
};

// Parse the tiny YAML subset the checks manifest uses. Returns
// { checks: [{ name, run }], errors: [string] }. Intentionally forgiving:
// unknown keys are ignored (forward-compat), tabs count as two spaces, and a
// list item may carry its first key inline (`- name: build`). `run` may be an
// inline scalar or a `|` block scalar (`>` is accepted as folded).
// One check as the manifest declares it, and as the runner takes it.
export type Check = { name: string; run: string };

// What the parser reads before validation: a list item may name neither.
type RawCheck = { name?: string; run?: string };

export function parseChecks(text: unknown): { checks: Check[]; errors: string[] } {
  const checks: RawCheck[] = [];
  const errors: string[] = [];
  const lines = String(text || '').split(/\r?\n/);
  const indentOf = (s: string) => s.replace(/\t/g, '  ').match(/^ */)![0].length;

  // Read the value after `key:`. For a `|`/`>` block scalar, consume following
  // lines indented deeper than the key and return them joined; otherwise the
  // inline scalar. `keyIndent` is the indent of the key's own line.
  const readValue = (valTok: string, keyIndent: number, start: number): { value: string; next: number } => {
    const t = valTok.trim();
    if (t === '|' || t === '|-' || t === '>' || t === '>-') {
      const fold = t[0] === '>';
      const block = [];
      let base = null;
      let j = start;
      for (; j < lines.length; j++) {
        if (lines[j].trim() === '') {
          block.push('');
          continue;
        }
        if (indentOf(lines[j]) <= keyIndent) break;
        const norm = lines[j].replace(/\t/g, '  ');
        if (base === null) base = norm.match(/^ */)![0].length;
        block.push(norm.slice(base));
      }
      while (block.length && block[block.length - 1] === '') block.pop();
      return { value: block.join(fold ? ' ' : '\n'), next: j };
    }
    return { value: unquote(stripInlineComment(t).trim()), next: start };
  };

  const setKey = (item: RawCheck, key: string, value: string) => {
    const k = key.toLowerCase();
    if (k === 'name' || k === 'run') item[k] = value;
    // other keys ignored (forward-compat)
  };

  let cur: RawCheck | null = null;
  const flush = () => {
    if (cur) checks.push(cur);
    cur = null;
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '' || trimmed[0] === '#' || /^checks:\s*(#.*)?$/.test(trimmed)) {
      i++;
      continue;
    }
    const li = line.match(/^(\s*)-\s+(.*)$/);
    if (li) {
      flush();
      cur = {};
      const keyIndent = indentOf(line);
      i++;
      const kv = li[2].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
      if (kv) {
        const { value, next } = readValue(kv[2], keyIndent, i);
        setKey(cur, kv[1], value);
        i = next;
      } else {
        errors.push(`line ${i}: list item is not a "key: value" mapping`);
      }
      continue;
    }
    const kv = line.match(/^(\s*)([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv && cur) {
      const keyIndent = kv[1].length;
      i++;
      const { value, next } = readValue(kv[3], keyIndent, i);
      setKey(cur, kv[2], value);
      i = next;
      continue;
    }
    errors.push(`line ${i + 1}: could not parse "${trimmed}"`);
    i++;
  }
  flush();

  // Validate + normalize: a check needs a non-empty `run`; auto-name the rest.
  const normalized: Check[] = [];
  checks.forEach((c, idx) => {
    const run = (c.run || '').trim();
    if (!run) {
      errors.push(`check ${idx + 1}${c.name ? ` ("${c.name}")` : ''}: missing "run" command`);
      return;
    }
    normalized.push({ name: (c.name || '').trim() || `check ${idx + 1}`, run });
  });
  return { checks: normalized, errors };
}

// Locate and parse the checks manifest under a repo working tree. Returns
// { found, path, checks, errors }. `found` distinguishes "no manifest" (opt-out,
// no checks run) from "manifest with zero valid checks" (a config error worth
// surfacing).
//
// `overlayDir` is the project's developer-local `.greenhouse/` overlay
// (project-config.ts): a `checks.yaml` there replaces the repo's outright, so a
// project whose team hasn't adopted checks can still run the human's own. This
// reader is the awkward one in the overlay's list, because unlike the
// Containerfile/lsp.json it reads the clone's *working tree* at head rather than a
// git ref — hence its own resolution here rather than git.ts's.
// What a manifest read answers with. `found` tells "no manifest at all"
// (opt-out) from "a manifest with nothing valid in it" (a config error).
export type ChecksConfig = {
  found: boolean;
  path: string | null;
  local: boolean;
  checks: Check[];
  errors: string[];
};

export function readChecksConfig(repoDir: string, overlayDir: string | null = null): ChecksConfig {
  for (const name of CHECKS_FILENAMES) {
    const local = readLocalConfigFile(overlayDir, name);
    if (local != null) return { found: true, path: name, local: true, ...parseChecks(local) };
  }
  const dir = resolveConfigDir(repoDir);
  for (const name of CHECKS_FILENAMES) {
    const rel = `${dir}/${name}`;
    let text: string;
    try {
      text = fs.readFileSync(path.join(repoDir, rel), 'utf8');
    } catch {
      continue;
    }
    return { found: true, path: rel, local: false, ...parseChecks(text) };
  }
  return { found: false, path: null, local: false, checks: [], errors: [] };
}

// Cheap existence probe for getReview (avoids parsing on every review read).
export function hasChecksConfig(repoDir: string, overlayDir: string | null = null): boolean {
  const dir = resolveConfigDir(repoDir);
  return CHECKS_FILENAMES.some((name: string) => {
    if (readLocalConfigFile(overlayDir, name) != null) return true;
    try {
      return fs.statSync(path.join(repoDir, dir, name)).isFile();
    } catch {
      return false;
    }
  });
}
