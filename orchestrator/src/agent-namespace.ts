// Entering a task container's agent namespace (design/container-sandbox.md
// §2.1). The entrypoint starts a process in a user, mount and network namespace
// nested below the container's own and records its pid; inside it the
// read-only mounts cannot be remounted writable. Every command that runs on the
// agent's behalf (the agent CLI, a check, the human's terminal) has to start in
// that namespace too, or the agent could leave something there that runs with
// the container's full privilege, so this prefixes the command `podman exec`
// runs with an nsenter into it.
//
// The pid file is on the container's root filesystem, which the agent can
// write, so the script does not trust it to exist or to name the right
// process:
//   - The decision to enter comes from GREENHOUSE_AGENT_NS, which `podman run`
//     set in the container's configuration, where the agent cannot change it.
//     Without it the container predates the namespace and the command runs as
//     before. With it, a missing pid file fails the command rather than
//     running it outside.
//   - A pid whose user namespace is the container's own is refused. The agent
//     can only create namespaces below its own, so any other pid it could write
//     there is no more privileged than the agent itself.
// It runs from `sh -c` rather than from a file in the image, so a container
// created from an older image runs it too.

export const AGENT_NS_PID_FILE = '/run/greenhouse/agent-ns.pid';

const ENTER = `
[ "\${GREENHOUSE_AGENT_NS:-}" = 1 ] || exec "$@"
p=$(cat ${AGENT_NS_PID_FILE} 2>/dev/null) || {
  echo "greenhouse: this container has no agent namespace (${AGENT_NS_PID_FILE} is missing); recreate the container" >&2
  exit 125
}
if [ "$(readlink /proc/$p/ns/user 2>/dev/null)" = "$(readlink /proc/self/ns/user)" ]; then
  echo "greenhouse: ${AGENT_NS_PID_FILE} names a process outside the agent namespace" >&2
  exit 125
fi
exec nsenter --target "$p" --user --mount --net --preserve-credentials --wd="$PWD" -- "$@"
`;

// `argv` run inside the agent namespace, as the command part of a `podman exec`.
// The working directory `podman exec -w` set is kept: entering a mount
// namespace resets it to that namespace's root, so nsenter changes back to it.
export function inAgentNamespace(argv: readonly string[]): string[] {
  return ['sh', '-c', ENTER, 'sh', ...argv];
}
