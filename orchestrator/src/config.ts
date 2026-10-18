import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const home = os.homedir();

// Runtime state used to live under ~/.adoption; the app has since been
// rebranded Greenhouse. Read EVERYTHING from ~/.greenhouse if it exists;
// else EVERYTHING from ~/.adoption if that's what's there; a fresh install
// with neither gets ~/.greenhouse. Never a mix of the two.
function resolveHomeDir() {
  const greenhouseDir = path.join(home, '.greenhouse');
  if (fs.existsSync(greenhouseDir)) return greenhouseDir;
  const adoptionDir = path.join(home, '.adoption');
  if (fs.existsSync(adoptionDir)) return adoptionDir;
  return greenhouseDir;
}
const homeDir = resolveHomeDir();

// This monorepo's own sandbox image lives in ../sandbox relative to this
// file; GREENHOUSE_IMAGE_DIR overrides it for deployments that vendor the
// Containerfile elsewhere. When neither resolves to a real directory,
// ensureImage() is skipped and the image is assumed to be pre-built.
const defaultImageDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sandbox');

export const config = {
  image: process.env.GREENHOUSE_IMAGE || 'greenhouse-agent:real',
  imageDir: process.env.GREENHOUSE_IMAGE_DIR || defaultImageDir,
  // @deprecated 2026-09-07, setup tokens are unsupported. Safe to remove once callers stop passing this unused override.
  tokenFile: process.env.GREENHOUSE_TOKEN_FILE || path.join(homeDir, 'oauth-token'),
  accountsFile: process.env.GREENHOUSE_ACCOUNTS_FILE || path.join(homeDir, 'accounts.json'),
  settingsFile: process.env.GREENHOUSE_SETTINGS_FILE || path.join(homeDir, 'settings.json'),
  tasksRoot: process.env.GREENHOUSE_TASKS_ROOT || path.join(homeDir, 'tasks'),
  // Where a finished (adopted/merged) task's reviewed revision is materialized
  // for the review-view LSP once its workspace clone is gone — a read-only
  // checkout of adopted_sha, reconstructed from the host repo on demand and
  // mounted into the LSP container (design/lsp-review-spike.md). Kept out of
  // tasksRoot so it survives destroyTask's workspace wipe; removed when the task
  // is deleted.
  lspTreesRoot: process.env.GREENHOUSE_LSP_TREES_ROOT || path.join(homeDir, 'lsp-trees'),
  // Attachments the agent references in its messages are copied out of the
  // container into here as `{uuid}.{ext}` at signal time (attachments.ts's
  // extractAttachments) and served to the renderer via the `attachment://`
  // protocol; what the human pastes or drops into a compose box lands here too,
  // written by the app's own `save-attachment`. Global (not per-task) so they
  // outlive a task's workspace, which Adopt/Merge destroy — the conversation
  // that references them persists. What reclaims them is the moment nothing
  // names them any more: a deleted request, a deleted pending comment, a chip
  // taken back off a compose box (Orchestrator#reclaimAttachments).
  attachmentsDir: process.env.GREENHOUSE_ATTACHMENTS_DIR || path.join(homeDir, 'attachments'),
  // Per-project developer-local state that outlives any single task's
  // workspace (design/configuration.md §5 "Memory" / §7 Phase 1) — chiefly
  // each project's persistent Claude Code auto-memory store
  // (projectMemoryDir in orchestrator.ts), mounted into a task's container
  // only when that project has memories enabled. Uncommitted, private to
  // this install — never touches the repo itself.
  projectsDir: process.env.GREENHOUSE_PROJECTS_DIR || path.join(homeDir, 'projects'),
  dbPath: process.env.GREENHOUSE_DB || path.join(homeDir, 'orchestrator.db'),
  maxConcurrent: Number(process.env.GREENHOUSE_MAX_CONCURRENT || 2),
  // Default CPU allowance for one agent container, as podman's `--cpus` figure.
  // 0 means "every core the host has". The Configuration -> Agent settings field
  // (settings.ts's agentCpus) is what usually sets this.
  agentCpus: Number(process.env.GREENHOUSE_AGENT_CPUS || 0),
  // Default GPU passthrough for an agent container and a Live Revision container,
  // as `--device` values separated by commas or whitespace (`nvidia.com/gpu=all`,
  // `/dev/dri`). Empty asks for no GPU. The Configuration -> Agent settings field
  // (settings.ts's gpuDevices) is what usually sets this.
  gpuDevices: process.env.GREENHOUSE_GPU_DEVICES || '',
  // How often bin/server.ts writes an rss/heapUsed line to stderr (src/mem-log.ts
  // adds extra lines under heap pressure regardless). A heartbeat, not a metric:
  // its only job is to leave a visible ramp around a "JavaScript heap out of
  // memory" dump, so it's slow enough to stay readable in a scrolled-back
  // terminal.
  memLogIntervalMs: Number(process.env.GREENHOUSE_MEM_LOG_MS || 60_000),
  signalPollMs: Number(process.env.GREENHOUSE_SIGNAL_POLL_MS || 200),
  // The Greenhouse API's unix socket (src/api-server.ts, design/greenhouse-api.md):
  // the local surface another program on this machine drives an install's requests
  // through. Lives beside the rest of the runtime state so a client finds it the
  // same way it finds this directory; set GREENHOUSE_API_SOCKET='' to serve no API
  // at all.
  apiSocket:
    process.env.GREENHOUSE_API_SOCKET === undefined
      ? path.join(homeDir, 'api.sock')
      : process.env.GREENHOUSE_API_SOCKET,
  // Host-side base for the pool every published container port is reserved from
  // (Orchestrator#reserveHostPorts): one port per launched live demo or Live
  // Revision, bound as 127.0.0.1:<host>:30000. Kept below the kernel's ephemeral
  // range (typically 32768+) so podman's own ephemeral picks for unrelated
  // containers don't land on a port we have reserved.
  //
  // A *task* container publishes nothing: an agent no longer serves a demo from
  // inside it (design/live-preview.md), so there is no range to reserve per task
  // and no block to re-bind on thaw.
  hostPreviewPortBase: Number(process.env.GREENHOUSE_HOST_PREVIEW_PORT_BASE || 20000),
  // How long the container behind a launched live demo or Live Revision keeps
  // running with no one watching it before it is stopped. The countdown starts
  // when the human closes it, so a demo left open is never reclaimed under them.
  // Overridable per-user via the Configuration modal
  // (Orchestrator#previewIdleTimeoutMs).
  previewIdleTimeoutSec: Number(process.env.GREENHOUSE_PREVIEW_IDLE_TIMEOUT_SEC || 60),
  // How long a task's container may sit frozen between turns before it is
  // stopped outright (Orchestrator#scheduleContainerIdleStop). The freeze
  // itself is `podman pause`, which *suspends* a container rather than ending
  // it — it keeps its entire memory footprint resident (~290 MB measured) to
  // keep the warm `claude` process and its prompt cache alive for the next turn
  // (claude-session.ts). That cache is short-lived (5-minute default TTL, 1 hour
  // maximum — design/prewarmed-sessions-spike.md), so past an hour the freeze is
  // holding memory for nothing. Default 2h: the 1h cache ceiling plus an hour of
  // margin for a human who stepped away mid-review.
  containerIdleTimeoutSec: Number(process.env.GREENHOUSE_CONTAINER_IDLE_TIMEOUT_SEC || 7200),
  // How long a closed Live Revision's image is kept before it is collected
  // (design/live-revision-spike.md §3.3). Its container goes first, on the live-
  // demo timeout above; this bounds the disk, which is the part that lasts — one
  // image per (project, revision) anyone has launched, 2.12 GB for Greenhouse's
  // own. Default 2h: long enough that reopening a revision during a review round
  // is the 0.74s cache hit rather than the whole build, short enough that an
  // afternoon of launching different revisions doesn't fill a disk.
  liveRevisionImageTimeoutSec: Number(process.env.GREENHOUSE_LIVE_REVISION_IMAGE_TIMEOUT_SEC || 7200),
  // How far ahead a desktop Live Revision's sound server buffers what it
  // forwards to the desktop (live-revision.ts's soundServerArgs), which is how
  // much later its sound plays than a native program's. 20ms measured as 18-22ms
  // added; 10ms as 8-12ms, at a higher risk of crackling when the CPU is busy.
  desktopSoundLatencyMs: Number(process.env.GREENHOUSE_DESKTOP_SOUND_LATENCY_MS || 20),
  // The same bound for a review peek's LSP container (lsp.ts), which is a
  // separate lifetime deliberately: a human can browse a request's code long
  // after its agent container was reclaimed, so the peek keeps its own clock,
  // reset by every lookup. Shorter than a task's because nothing warm is being
  // protected — the container is recreated on the next peek, and the language
  // server's index/cache volume survives the teardown.
  lspIdleTimeoutSec: Number(process.env.GREENHOUSE_LSP_IDLE_TIMEOUT_SEC || 1800),
  // Fallback commit identity. Since github-integration-spike.md §1 the agent
  // normally commits AS THE HOST USER (the host repo's own git user.name/email,
  // injected at container launch as git's GIT_AUTHOR_*/GIT_COMMITTER_* vars), so
  // no re-authoring is needed on the way back into the host repo. These are used
  // only when the host repo has no user configured — the container still gets a
  // valid, known identity.
  agentName: 'Greenhouse Agent',
  agentEmail: 'agent@greenhouse.local',
  protectedBranches: ['master', 'main', 'trunk'],
  // Review-time peek (design/lsp-review-spike.md). Only *where* a language server
  // runs is ours to configure; *which* one is entirely the project's, declared in
  // the `.greenhouse/lsp.json` it commits next to the Containerfile line that
  // installs the binary (git.ts's readProjectLspServers, LspManager#_registry).
  //
  // When set (GREENHOUSE_LSP_HOST=1), language servers are spawned directly on the
  // host over the clone instead of in a container. Safe only for the human's own
  // trusted base-side code; used in dev/tests. Default off — production uses the
  // isolated per-review container.
  lspHost: process.env.GREENHOUSE_LSP_HOST === '1',
  // The same escape hatch for the Codebase tab's code counter (scc.ts): when set
  // (GREENHOUSE_SCC_HOST=1) it is spawned from the host's PATH instead of run in
  // the project's image. Default off — the binary lives in the base sandbox
  // image, so nothing has to be installed on the host.
  sccHost: process.env.GREENHOUSE_SCC_HOST === '1',
};
