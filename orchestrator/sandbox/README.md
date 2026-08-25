# Sandbox image — container + entrypoint + MCP server

This is the real per-task container image the orchestrator builds and runs
(`orchestrator/src/config.ts`'s `imageDir`, auto-rebuilt by `ensureImage()` in
`orchestrator/src/podman.ts` whenever these sources change). It started as a
standalone de-risking exercise for the hardest sandbox constraints — **read-only
host `.git`**, **commit-identity enforcement**, a **host-visible signal
channel** — before the orchestrator existed, which is why `scripts/demo.sh`
still drives it standalone with the dependency-free stub `mcp-server/` instead
of real Claude Code, offline, without an orchestrator in the loop.

See `../../design/` for the full design; this validates its riskiest assumptions.

## Layout

```
Containerfile          # node:22-slim + git + hooks + stub MCP server
entrypoint.sh          # clone base from RO /origin.git, make task branch, set identity
hooks/pre-commit       # G4/G5: reject protected-branch + non-agent commits
hooks/pre-push         # G5: reject pushes to protected refs
hooks/pre-rebase       # G5b: reject a rebase that would rewrite what base already has
hooks/prepare-commit-msg # credit the model as Co-Authored-By when the message doesn't
mcp-server/server.js   # stub MCP stdio server (6 tools → signals.jsonl)
mcp-server/mcp.json    # registration (--mcp-config for real Claude Code runs)
scripts/build.sh       # build the image
scripts/demo.sh        # end-to-end verification (stub MCP, offline, no network)
scripts/test-mcp.sh    # drive the stub server standalone
scripts/run-real-turn.sh   # build w/ real Claude Code + drive ONE real turn
```

## Host prerequisite (one-time, rootless Podman)

Rootless Podman needs a subordinate UID/GID range. If `/etc/subuid` is empty:

```sh
sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 "$USER"
podman system migrate
```

Verify: `podman run --rm --userns keep-id alpine id` should print your host UID.

## Run

```sh
bash scripts/demo.sh        # builds image, runs container, asserts all guarantees
```

## What the demo proves

| Check | Guarantee |
|-------|-----------|
| on task branch | agent works on `task/<id>`, never the base branch |
| host `.git` write rejected | **G2** host repo is read-only to the agent (kernel-enforced `:ro`) |
| commit authored by agent | **G4** commits use the agent identity |
| protected-branch commit rejected | **G5** no commits to `master`/`main`/`trunk` |
| forged-identity commit rejected | **G4** `git -c user.email=human@…` is blocked by the hook |
| MCP tools advertised + `end_turn` | stub server speaks MCP; terminal tools signal end-of-turn |
| signals visible on host bind mount | orchestrator can tail `signals.jsonl` from the host |

The container runs with `--userns keep-id` (process = host UID, so the bind
mount is writable), `--network none` (the stub needs no network), the host
`.git` mounted `:ro` at `/origin.git`, and the workspace bind-mounted at
`/workspace`.

`demo.sh` also runs **inside a task container**, where an agent developing this
repo can build the image and watch the guarantees hold without a host to run it
on (podman comes from this repo's `.greenhouse/Containerfile`; see CLAUDE.md).
Podman as the agent there is rootful, and rootful rejects `--userns keep-id`, so
the script asks `podman info` which mode it is in and only passes the flag when
rootless. It needs no equivalent when rootful, since the container process is
already the user-namespace root that owns the bind mount. Running the script as
`su node -c 'bash scripts/demo.sh'` takes the rootless branch instead, the same
one a host takes.

## Real turn (`run-real-turn.sh`)

Builds the image with Claude Code (`--build-arg INSTALL_CLAUDE=true`), mounts the
host subscription credential (`~/.claude/.credentials.json`) **read-only**, and
drives one `claude -p` turn asking the agent to edit a file, commit it, and call
`submit_for_review`. Verifies the commit landed with the **agent identity** and
the MCP signal is **host-visible**. Network is left on (Claude needs the API).

Verified working: real Claude Code committed `agent@greenhouse.local` and emitted a
`submit_for_review` signal read from the host bind mount — closing the last
unproven sandbox assumption (credential injection + real agent + MCP tool call).

## Gaps vs. production (intentionally out of scope here)

- **Credential injection method** — the demo mounts the existing OAuth credential
  RO for convenience; production uses `CLAUDE_CODE_OAUTH_TOKEN` from
  `claude setup-token` so nothing is mounted/persisted ([`container-sandbox.md`](../../design/container-sandbox.md) §7).
- **No egress firewall** — `demo.sh` uses `--network none`; `run-real-turn.sh`
  uses full network. Real runs need the Anthropic-only allowlist
  ([`container-sandbox.md`](../../design/container-sandbox.md) §8).
- **No `--read-only` root fs / resource caps** — add `--read-only --tmpfs /tmp
  --cpus --memory` once the real toolchain's writable paths are known.
- **No orchestrator** — turns are driven here by shell; the real driver is
  [`orchestrator.md`](../../design/orchestrator.md).
