# Sandbox audit

An audit of Greenhouse's sandbox shapes: the agent task container, the Live
Revision and live-demo containers, the review peek's LSP container, and the
image builds. Companion to [`container-sandbox.md`](./container-sandbox.md),
whose guarantees (G1 to G7) this checks against the current code in
`orchestrator/src/`.

The method was to read each `podman run`/`podman exec` call site and each
host-side git call, then reproduce the one exploitable gap against the shipped
code. One finding was serious enough to fix in this branch; the rest are
recorded for a decision because they are either already documented as open or
are hardening choices rather than defects.

## Fixed here: host-user code execution through the clone's git hooks

**What.** The agent has full write access to its clone, including the clone's
own `.git` (config and hooks); that is normal and expected. Separately, the
orchestrator runs host-side git against that same clone, as the human, outside
every container: `mergeability` for the review, and `status`/`checkout`/`rebase`
for Merge to base (`src/git.ts`). An ordinary `checkout`, `rebase`,
`worktree add` or `status` runs a program out of the repository it operates on:
a git hook (from `core.hooksPath`, or the `.git/hooks` git uses when that is
unset) and an fsmonitor query command on index refresh.

**Why it mattered.** `recomputeMergeability` runs on the `AWAITING_REVIEW`
transition (`orchestrator.ts`), which is the agent submitting for review. So an
agent that wrote a `post-checkout` hook into its clone and unset
`core.hooksPath` reached arbitrary code as the host user, on the host, the
moment it finished its task, with no human action. That is the same outcome the
agent namespace in §2.1 locks the host `.git` against. The namespace closes the
path through the host repo; this one reached it through the clone the agent is
supposed to own.

The ownership check that would normally stop git from trusting a foreign repo
does not fire here: rootless podman maps container-root to the host user, so the
clone's files are owned by the host user, and git's `safe.directory` guard sees
nothing dubious.

**Reproduced** against a throwaway host repo and clone: a `post-checkout` hook
planted in the clone ran as uid 0 (the host user on the bind mount) when the
orchestrator's `mergeability` sequence (`git worktree add` + `rebase`) ran, and
again on a Merge-style `git checkout`. After the fix, the shipped
`mergeability()` runs no clone hook and still returns the correct verdict.

**Fix.** The clone-touching operations in `mergeability` and `mergeToBase` now
pass `-c core.hooksPath=/dev/null -c core.fsmonitor=` (`CLONE_GUARD` in
`git.ts`). A `-c` override takes precedence over the clone's own config, so both
vectors are pinned shut. This matches what the diff readers already do with
`--no-ext-diff --no-textconv` (`PARSED_DIFF_FLAGS`) for the textconv and
external-diff vectors of the same class. Host-repo operations do not use the
guard: the human's own hooks on their own repository are theirs to run.

The diff/show/log readers (`structuredDiff`, `commitDiff`, `commitList`,
`fileLinesAtCommit`) were already safe: the diff readers carry the flags above,
and the rest use plumbing or `--format` reads that run no diff and so no
textconv. The host-side `git fetch <clone>` that Adopt and Merge use was tested
and does not reach the clone's `uploadpack.packObjectsHook`, because git's
local-path transport copies objects directly rather than running upload-pack
with the clone's config.

## Observations left for a decision

None of these are changed in this branch. The first is a documented, deliberate
open item; the others are isolation choices worth a second look.

**Agent container resource and egress caps (already documented).** G6's egress
allowlist is not implemented, and `ensureContainer` sets `--cpus` but not
`--memory` or a pids limit, so a task can still exhaust host memory or exfiltrate
over the network. `container-sandbox.md` §3 and §10 already record these as
intended-but-unbuilt; this audit confirms they are still open, not that they are
new. The `--read-only` root filesystem and `--tmpfs /tmp` shown in §4's sample
`podman run` are likewise not applied by the code; the agent is container-root
with a writable root filesystem, which the agent namespace and the throwaway
container bound in impact.

**Live Revision (port mode) and live-demo containers are less confined than
the desktop mode.** A desktop-mode Live Revision runs with `--network none
--cap-drop all --security-opt no-new-privileges` (`_runOnDesktop` in
`live-revision.ts`). The port-mode path (`_launch`) drops none of that: it runs
with podman's default capability set, outbound network, `--device /dev/fuse`,
and every GPU plus `/dev/kvm` the host passes through. A **live demo** takes
that same port path, and a demo is an archive the agent attached, built from a
Containerfile that is not read from the base tip and not reviewed as code the
way a merge is. So opening a demo to look at it runs agent-authored image code
with device passthrough and egress. The human did launch it, but to view a
preview, not to grant `/dev/kvm` and the GPU to unreviewed code. Worth deciding
whether port-mode (at least for demos) should drop capabilities and whether
device passthrough should be scoped to revisions.

**LSP peek container isolation (unverified).** The review peek's language-server
container (`lsp.ts`) mounts the tree read-only, is unprivileged, and runs the
project's configured server command (read from the base tip). It does not use
the agent namespace. Whether a rootless, unprivileged container can remount its
read-only bind mount writable was not verified here, because this audit ran
under rootful podman; §2.1 ties that remount specifically to `--privileged`,
which this container is not, so it is probably safe, but it is worth a check on a
rootless host.
