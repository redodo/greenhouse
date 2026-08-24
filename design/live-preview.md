# Live Previews — Design

Let a submitting agent hand the human a **runnable** demo of its UI work,
embedded in the review, alongside (or instead of) a static screenshot. The
human launches it on demand, interacts with the real app, and can open it in a
normal browser. Multiple **variants** per submission are supported (the same way
agents already attach several screenshots to compare options).

> Companion to [`mcp-contract.md`](./mcp-contract.md) (the `serve_preview` tool + signal) and
> [`container-sandbox.md`](./container-sandbox.md) (the published port range). This documents behavior
> that exists in `orchestrator/src/` and `app/src/`, not a proposal.
>
> Its **smaller sibling** is the **widget** of
> [`widget-demos-spike.md`](./widget-demos-spike.md): one self-contained HTML
> bundle framed *inside* the comment, attached as a Markdown image like any other
> artifact ([`widget-attachment-spike.md`](./widget-attachment-spike.md)), with
> nothing to launch and nothing to thaw. Everything below — the port range, the
> recipe-not-the-demo storage, the thaw, the health-check, the idle timer — is the
> price of being able to run *anything*, and a demo that is really just a page
> should not be paying it.

---

## 1. The shape of it

```
agent turn (WORKING)                      human (AWAITING_REVIEW)
  build the app                              sees the submission card with
  screenshot it  ──poster──┐                 one card per variant: poster +
  serve_preview(variant A) ─┼─► preview rows   "▶ Launch live demo"
  serve_preview(variant B) ─┘                        │ click
  submit_for_review ───────────► AWAITING_REVIEW      ▼
       (container frozen)                     fullscreen modal opens
                                              immediately with a loading
                                              indicator; launchPreview: thaw
                                              container, re-run the variant's
                                              command, health-check the port
                                                     │
                                              sandboxed, interactive <iframe>,
                                              "Open in browser"; closing just
                                              hides the modal — no "Stop".
                                              Idle container auto-stops after
                                              a configurable timeout.
```

Two facts about the sandbox lifecycle drive the whole design (see
[`container-sandbox.md`](./container-sandbox.md) §9 and [`mcp-contract.md`](./mcp-contract.md) §2):

1. **The container is frozen the moment a task enters review**, and the agent
   isn't running then — so *nothing is listening* during review unless we
   explicitly bring it back. Frozen is two states, not the one this line used to
   claim: `podman pause` while the task's claude session is still warm (the
   normal case, and the one a demo is usually launched from), `podman stop`
   otherwise. Both have to be thawed, and differently — see §4.
2. **Published ports can only be set at `podman run` time.** A frozen container
   can't gain a `-p` mapping on thaw, and Adopt/Merge destroy it entirely.

So: the port range is **published up-front at container creation**, the demo is
**relaunched on demand** by re-running the agent's command (thaw ≠ resuming the
Claude session — `podman start` just un-freezes the container; the agent stays
parked), and a **poster screenshot** is the durable artifact that still shows
something after the container is gone.

---

## 2. What the agent declares — `serve_preview`

A non-terminal MCP tool ([`mcp-contract.md`](./mcp-contract.md) §4.6), called once per variant before
`submit_for_review`:

| field     | meaning |
|-----------|---------|
| `label`   | variant name shown on the card (e.g. "Dark mode") |
| `command` | shell command run in `/workspace/repo` that starts the server **in the foreground, bound to `0.0.0.0:<port>`**. Re-run on every launch, so it must be repeatable. `HOST=0.0.0.0`/`PORT=<port>` are set in its env for frameworks that read them. |
| `port`    | container port it listens on — must be in `config.previewPortMin..Max` (default **30000–30010**), the only range published to the host |
| `path`    | initial path the iframe opens (default `/`) |
| `poster`  | optional `sandbox-file:`/`data:` screenshot, resolved to a durable `data:` URI ([`mcp-contract.md`](./mcp-contract.md) §7) — shown until launched, and forever after Adopt |

**`0.0.0.0`, not localhost.** Published traffic arrives on the container's
network interface, not its loopback — a server bound to `127.0.0.1` inside the
container is unreachable through the publish. The in-container MCP server
rejects out-of-range ports immediately; the launch health-check catches a
localhost bind (the port never answers) and says so.

---

## 3. Storage & rendering

- One row per variant in the `preview` table (`db.ts`), linked to the task and
  the `turn_id` of the submission it preceded. The poster is copied out of the
  container into the attachments store and rewritten to an `attachment://` URL
  in `applySignal` **before storage** (`extractPoster`, same seam as screenshot
  attachments — [`mcp-contract.md`](./mcp-contract.md) §7), so it survives the workspace being
  destroyed on Adopt/Merge.
- `getConversation` returns previews alongside messages; `TaskDetail`'s
  `MessageCard` renders the variants (`PreviewStrip`/`PreviewCard`) under the
  matching **submission** card — the "Agent submitted for review" message from
  the wireframe.
- Each card shows only the poster (or a dashed placeholder if none) with a
  launch overlay — there is no in-card live/interactive view. Clicking it
  opens the fullscreen modal right away, with a loading indicator until the
  container thaws and the demo's port answers, then the interactive iframe
  with the URL and an "Open in browser" button. Closing the modal just hides
  it (`PreviewCard`'s `close`); it does not stop the container.

---

## 4. Launch / stop (`orchestrator.ts`)

- `launchPreview({taskId, previewId})`: refuse if the task was adopted/merged
  (container gone); bring the container up if frozen (**never** execs `claude`);
  where "frozen" is two states and the *paused* one has to be tested first,
  since a paused container reports `Running=true` and would otherwise be taken
  for a thawed one and exec'd into while its cgroup is still frozen;
  read the host port the container port maps to (`podman port`); if the port is
  already answering (a prior launch) return its URL; otherwise `podman exec -d`
  the command and poll the host port until it accepts (up to 45s) or fail with a
  bind-to-`0.0.0.0` hint. Returns `http://127.0.0.1:<hostPort><path>`.
  - **Legacy containers** (`host_port_base` is null — created before the
    fixed-host-port block, so their preview range was published on *ephemeral*
    host ports podman doesn't hold while stopped) are **recreated up-front**
    rather than thawed with `podman start`. A plain thaw is unreliable for them
    in a way the recreate-on-start-failure net can't catch: `podman start` may
    fail to re-bind a stolen port, but it can also *succeed* (exit 0) while
    rootlessport silently fails to forward it — the demo is then unreachable
    with no error, and the launch dies 45s later at the health-check. Recreating
    (via `ensureContainer({recreate})`) deterministically assigns the container a
    unique, persistent port block. Safe because the clone + Claude session live
    on the `/workspace` bind mount. Post-fix containers just `podman start`
    (retry-once-then-recreate as a net). Every step is logged to the server's
    stderr.
- `stopPreview({taskId})`: re-freeze the container (`podman stop` kills the dev
  server too), unless a real turn is currently using it. The clone/session
  persist on the bind mount, so a later launch or review round thaws cleanly.
  There's no human-facing "Stop" anymore — this only runs from the idle timer
  below, Adopt/Merge, or the next turn's freeze.
- **Idle auto-stop.** The human never manually stops a demo; instead
  `closePreview({taskId})` — called when the modal is closed, i.e. once the
  human stops looking at it, not when it was launched — starts a per-task
  timer that calls `stopPreview` after `previewIdleTimeoutSec` (Configuration
  modal, default **60s** — `config.previewIdleTimeoutSec` /
  `GREENHOUSE_PREVIEW_IDLE_TIMEOUT_SEC`). `launchPreview` clears that timer
  (opening/reopening the demo counts as looking at it again, not "still
  alive"), so a demo left open past the timeout is never yanked out from
  under an active interaction. The timer is also cleared by an explicit
  `stopPreview` or task teardown (`destroyTask`).
  - A launch clears the **container** idle-stop as well
    (`Orchestrator#previewLaunched`, see [`container-sandbox.md`](./container-sandbox.md)
    §9): that timer is the far coarser bound on a container frozen between turns
    (default 2h), and while a demo is up the preview's own 60s countdown is the
    one that should own this container's frozen state. So an open demo is never
    stopped under the human either way, and closing it re-freezes sooner than
    the container timeout would have anyway. A container the idle-stop *did*
    reclaim relaunches normally: it is stopped, which is the state
    `launchPreview` thaws with `podman start`, and the dev server that died
    with it is re-run from the stored command like any other launch.

---

## 5. Security posture

- **Ports bind host loopback only** (`127.0.0.1:<host>:<port>`, a fixed
  per-task-unique host block — see [`container-sandbox.md`](./container-sandbox.md)), never `0.0.0.0` on
  the host — the demo is reachable from the app's iframe and a local browser,
  never off-box.
- **The iframe is sandboxed** (`allow-scripts allow-same-origin allow-forms
  allow-popups allow-modals allow-pointer-lock`). Its origin
  (`127.0.0.1:<hostPort>`) is never the app's own, so `allow-same-origin` only
  grants the demo access to *itself*, not to Greenhouse's IPC/preload. Electron
  gives subframes no node integration by default.
- **CSP** gains `frame-src http://127.0.0.1:* http://localhost:*`
  (`renderer/index.html`); `img-src` stays `'self' data:`. The deliberate
  "no network fetch from the review UI" stance for `http(s)` *images*
  ([`mcp-contract.md`](./mcp-contract.md) §7) is unchanged — this only frames a locally-published,
  explicitly-launched demo.
- **`open-external`** (main process) only opens loopback `http(s)` URLs, so a
  stray URL in agent text can't become an arbitrary opener.

Ports are published unconditionally at creation even for tasks that never serve
a demo. That's the cost of the "can't add ports on thaw" constraint; the range
is small and bound to loopback. This is inbound and orthogonal to the egress
allowlist (G6), which remains this doc-family's unimplemented intent.

---

## 6. Open items / not done yet

- **"Look over the shoulder"** (agent observes the human's interaction with the
  live demo to catch issues) — explicitly deferred. Nothing here precludes it:
  the container stays alive through an interaction session, so a future turn
  could be handed a recording/log of it. Not built.
- **One-at-a-time / eviction.** Launching leaves the container thawed until
  the idle timeout fires, `stopPreview` is called explicitly, Adopt/Merge, or
  the next turn's freeze. No cap on concurrently thawed preview containers
  beyond the existing per-task model and the idle timeout; revisit if it
  bites.
- **Pre-feature containers.** A container created before this change has no
  published ports; `launchPreview` surfaces a clear "predates live-preview
  support" error rather than hanging. Only tasks created afterward can serve.
