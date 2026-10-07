import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './podman.ts';

// A task container mounts one staging directory at /context
// (`-v <workspace>/.context:/context:ro,rslave`), and each context directory is
// bound into the staging directory rather than mounted into the container
// itself. Because the container's /context is a slave of the staging mount, a
// bind made there after the container started appears in the running
// container, which is what lets a context directory be added to a request
// mid-run without recreating its container (design/context-dir-hotplug-spike.md).
//
// The binds are made by context-mounts.sh, in the mount namespace rootless
// podman creates its containers' mount namespaces from (the script says why
// there). They are not visible on the host, and they are gone once podman's
// pause process exits (a reboot), so ensureContextStaging runs before every
// container create and start, and the script only makes the mounts that are
// missing.

// Next to this file, so a packaged app has it too (release.sh copies src/ whole).
const MOUNT_SCRIPT = fs.readFileSync(fileURLToPath(new URL('./context-mounts.sh', import.meta.url)), 'utf8');

const UNMOUNT_SCRIPT = 'for dir in "$@"; do umount -R "$dir" 2>/dev/null || true; done';

// A word for the remote shell `podman machine ssh` hands its command line to.
function shellQuote(word: string) {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

// Run a shell script, given as text on stdin, as root of the namespace podman
// creates its containers from.
//
// On Linux that is `podman unshare`. On macOS the podman CLI is a remote client
// with no `podman unshare`, and the namespaces are inside the `podman machine`
// VM, so the script runs there, through `podman machine ssh`, which runs
// OpenSSH and passes its stdin on. It logs in as root when the machine is
// rootful, whose containers are created from the VM's own namespace, and as the
// machine's user otherwise, who needs `podman unshare` inside the VM as on
// Linux. Paths need no translating: the VM mounts /Users at the same path, as
// every other bind mount Greenhouse makes on macOS already relies on
// (design/macos-podman.md).
function runInPodmanNamespace(script: string, args: string[]) {
  if (process.platform === 'darwin') {
    const quoted = args.map(shellQuote).join(' ');
    const remote = `if [ "$(id -u)" = 0 ]; then sh -s -- ${quoted}; else podman unshare sh -s -- ${quoted}; fi`;
    return run(['machine', 'ssh', remote], { input: script });
  }
  return run(['unshare', 'sh', '-s', '--', ...args], { input: script });
}

// Make <workspace>/.context and bind each directory into it as
// <workspace>/.context/<name>, read-only. Returns the staging directory.
export async function ensureContextStaging(workspaceDir: string, mounts: { name: string; host: string }[]) {
  const staging = path.join(workspaceDir, '.context');
  const scratch = path.join(workspaceDir, '.context-scratch');
  fs.mkdirSync(scratch, { recursive: true });
  fs.mkdirSync(staging, { recursive: true });
  for (const m of mounts) fs.mkdirSync(path.join(staging, m.name), { recursive: true });
  const args = [staging, scratch, ...mounts.flatMap((m) => [m.name, m.host])];
  const { code, err } = await runInPodmanNamespace(MOUNT_SCRIPT, args);
  if (code !== 0) throw new Error(`mounting the context directories failed: ${err}`);
  return staging;
}

// Remove the staging directory and its binds, before the workspace itself is
// removed. rmWorkspace's Linux `podman unshare rm -rf` runs in the namespace
// where the binds are visible and would descend into them, which a read-only
// one fails. Removed from the host namespace instead, where they are not
// visible, the directories are deleted and the kernel detaches the mounts on
// them in every other namespace. On macOS the binds are inside the VM and a
// delete on the Mac does not reach them, so they are unmounted there first.
export async function removeContextStaging(workspaceDir: string) {
  const dirs = [path.join(workspaceDir, '.context'), path.join(workspaceDir, '.context-scratch')];
  if (process.platform === 'darwin' && dirs.some((d) => fs.existsSync(d))) {
    await runInPodmanNamespace(UNMOUNT_SCRIPT, dirs).catch(() => {});
  }
  for (const dir of dirs) await fs.promises.rm(dir, { recursive: true, force: true });
}
