// Are the host tools Greenhouse shells out to installed, and set up? The
// welcome screen a fresh install opens on asks this (app/src/renderer/src/
// WelcomeScreen.tsx) so the first thing someone sees is whether the machine is
// ready, instead of a request failing later with an ENOENT nobody expected.
//
// The list is README.md's prerequisite table minus the toolchain rows: node and
// bun are what *builds and runs* the app, so by the time this renders they have
// already proved themselves, while git/podman/claude/codex/gh/rg are all spawned
// by the orchestrator at some later moment and can each be absent on a machine
// the app itself starts fine on. `claude` and `codex` are each optional: a
// request runs under whichever the human signed in to, so what a task actually
// needs is an account, which the welcome screen checks separately.
//
// Every probe runs a real command rather than looking for a file, because
// "installed" is not the question for two of them: podman has to have a working
// rootless setup (README §1) and `gh` has to be authenticated, and only running
// them says so.
import { spawn } from 'node:child_process';

import { PODMAN } from './podman.ts';
import { errorCode, errorMessage } from './errors.ts';

// `missing` — nothing to run. `unconfigured` — the binary is there but the
// thing it fronts isn't usable yet (podman with no subuid range, `gh` nobody
// has logged in to). `ok` — ran, and answered.
export type PrerequisiteState = 'ok' | 'unconfigured' | 'missing';

export type Prerequisite = {
  id: string;
  // What the human installed, as they'd name it.
  label: string;
  // Required means Greenhouse can't run a request without it; the optional ones
  // each cost exactly one feature (see `hint`).
  required: boolean;
  state: PrerequisiteState;
  // The version when we got one, otherwise why the state isn't `ok`.
  detail: string;
  // What this is for, and what to do when it isn't there.
  hint: string;
};

const PROBE_TIMEOUT_MS = 10_000;

type ProbeResult = { code: number; out: string; err: string };

// Run `<bin> <args>` and answer with its exit code and trimmed output. `code` is
// -1 when the binary could not be spawned at all, which is how "not installed"
// is told apart from "installed and unhappy"; a probe that hangs is killed and
// reported the same way as a failure.
function probe(bin: string, args: readonly string[]): Promise<ProbeResult> {
  return new Promise<ProbeResult>((resolve) => {
    let out = '';
    let err = '';
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), PROBE_TIMEOUT_MS);
    child.stdout!.on('data', (d: Buffer) => { out += d; });
    child.stderr!.on('data', (d: Buffer) => { err += d; });
    child.on('error', (e) => {
      clearTimeout(timer);
      // ENOENT is the binary not being on PATH; anything else still means we
      // never got an answer out of it.
      resolve({ code: -1, out: '', err: errorCode(e) === 'ENOENT' ? 'not found on PATH' : errorMessage(e) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, out: out.trim(), err: err.trim() });
    });
  });
}

// The version out of a `--version` line: the first dotted number in it, so
// `git version 2.43.0` and `gh version 2.62.0 (2024-11-14)` both read as the
// number alone. Falls back to the first line when there is no such number.
export function parseVersion(text: string): string {
  const line = text.split('\n')[0]?.trim() ?? '';
  return /\d+\.\d+(\.\d+)?/.exec(line)?.[0] ?? line;
}

function firstLine(text: string): string {
  return text.split('\n').find((l) => l.trim()) ?? '';
}

async function checkGit(): Promise<Prerequisite> {
  const r = await probe('git', ['--version']);
  return {
    id: 'git',
    label: 'git',
    required: true,
    state: r.code === 0 ? 'ok' : 'missing',
    detail: r.code === 0 ? parseVersion(r.out) : firstLine(r.err) || 'not installed',
    hint: 'Host-side diffs, mergeability checks and the adopt/merge write-back.',
  };
}

// Podman answers `info` only once it can actually map a user into a container,
// so a zero exit here covers both halves of "installed, and set up" — the
// subuid/subgid range README §1 is about is precisely what a fresh install is
// missing. The format string asks for the two facts worth showing: the version,
// and whether this is the rootless mode the sandbox contract assumes.
async function checkPodman(): Promise<Prerequisite> {
  const r = await probe(PODMAN, ['info', '--format', '{{.Version.Version}} {{.Host.Security.Rootless}}']);
  if (r.code === 0) {
    const [version, rootless] = r.out.trim().split(/\s+/);
    return {
      id: 'podman',
      label: 'Podman',
      required: true,
      state: 'ok',
      detail: `${version ?? ''}${rootless === 'true' ? ', rootless' : rootless === 'false' ? ', rootful' : ''}`,
      hint: 'One sandbox container per request.',
    };
  }
  return {
    id: 'podman',
    label: 'Podman',
    required: true,
    state: r.code === -1 ? 'missing' : 'unconfigured',
    detail: r.code === -1 ? 'not installed' : firstLine(r.err) || firstLine(r.out) || `exit ${r.code}`,
    hint:
      r.code === -1
        ? 'One sandbox container per request. Install Podman.'
        : 'Installed, but not usable yet — rootless Podman needs a subuid/subgid range (see the README).',
  };
}

// The host's own Claude Code CLI, which is the one `beginLogin`/`beginTokenSetup`
// spawn to mint a token. Not the copy the agents run: that one is inside the
// sandbox image.
// The two agent CLIs. Neither is required on its own: a request runs under
// whichever the human signs in to, so the requirement is "at least one account
// signed in" (the welcome screen's own account row), not a particular binary.
// Each is here so the human can see whether the binary for the vendor they want
// is installed for its sign-in flow.
async function checkClaude(): Promise<Prerequisite> {
  const r = await probe('claude', ['--version']);
  return {
    id: 'claude',
    label: 'Claude Code CLI',
    required: false,
    state: r.code === 0 ? 'ok' : 'missing',
    detail: r.code === 0 ? parseVersion(r.out) : firstLine(r.err) || 'not installed',
    hint: 'Signing in to Claude: Greenhouse shells out to `claude` to authenticate.',
  };
}

async function checkCodex(): Promise<Prerequisite> {
  const r = await probe('codex', ['--version']);
  return {
    id: 'codex',
    label: 'Codex CLI',
    required: false,
    state: r.code === 0 ? 'ok' : 'missing',
    detail: r.code === 0 ? parseVersion(r.out) : firstLine(r.err) || 'not installed',
    hint: 'Signing in to Codex: Greenhouse shells out to `codex` to authenticate.',
  };
}

// Two questions in one: is `gh` there, and has anyone logged in to it? The PRs
// page needs both, and `gh auth status` exits non-zero when only the first holds.
async function checkGh(): Promise<Prerequisite> {
  const version = await probe('gh', ['--version']);
  if (version.code !== 0) {
    return {
      id: 'gh',
      label: 'GitHub CLI',
      required: false,
      state: 'missing',
      detail: firstLine(version.err) || 'not installed',
      hint: 'The GitHub PRs page only. Without it that page is unavailable.',
    };
  }
  const auth = await probe('gh', ['auth', 'status']);
  return {
    id: 'gh',
    label: 'GitHub CLI',
    required: false,
    state: auth.code === 0 ? 'ok' : 'unconfigured',
    detail: auth.code === 0 ? parseVersion(version.out) : 'not logged in',
    hint:
      auth.code === 0
        ? 'The GitHub PRs page. Greenhouse stores no token of its own.'
        : 'Installed, but not logged in — run `gh auth login` for the GitHub PRs page.',
  };
}

async function checkRipgrep(): Promise<Prerequisite> {
  const r = await probe('rg', ['--version']);
  return {
    id: 'rg',
    label: 'ripgrep',
    required: false,
    state: r.code === 0 ? 'ok' : 'missing',
    detail: r.code === 0 ? parseVersion(r.out) : firstLine(r.err) || 'not installed',
    hint: "The Codebase tab's content search. Without it that one search reports its own absence.",
  };
}

// All of them, probed concurrently — the slowest is `gh auth status`, which
// validates the token against the API, and none of them depends on another.
export function checkPrerequisites(): Promise<Prerequisite[]> {
  return Promise.all([checkGit(), checkPodman(), checkClaude(), checkCodex(), checkGh(), checkRipgrep()]);
}
