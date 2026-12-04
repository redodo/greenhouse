# Spike: live collaboration

**Status: built as the request's Live view.** The rest of this document is the
investigation that led there; where it and the code differ,
`orchestrator/src/live-view.ts` and `app/src/renderer/src/LiveView.tsx` are the
current behavior. What the review settled, and where it is now:

| Settled in review | Where it is now |
| --- | --- |
| The program runs in the request's task container (§2) | `LiveViewManager` runs the command with `podman exec` in the agent's namespace, from `/workspace/repo` |
| A project says what its live view is: a Wayland window or a web server | `.greenhouse/live-view.json`, `{ "command", "display": "wayland" }` or `{ "command", "port", "path" }`, read from the base tip with the local overlay winning (`Orchestrator#liveViewConfig`) |
| The program's windows are ordinary windows on the human's desktop, as a Live Revision's are, and it can open as many as it needs | a waypipe relay in its own container (`greenhouse-live-view-relay:1`, `--userns keep-id`, no network, no capabilities) holds the desktop socket and creates a socket of its own in `<workspace>/.live-view/`, which the task container already mounts at `/workspace` (§6 decision 1: no new mount, works for running containers). The desktop draws, moves and resizes the windows and keeps the program to its own. cage, which §3 and §4 measure, is not used: it makes the program one maximized client inside one undecorated window that the program can neither move, resize nor round, and what it was for, the agent's screenshots and input, was not built |
| A web server opens in the browser, with no window of Greenhouse's | a loopback host port whose connections are forwarded with `podman exec -i` into the task container; the button opens the page once it answers |
| The button shows a loader while preparing, says when it is open, and has a close button | `LiveViewButton`; preparing ends when the program has connected through the relay (`relayHasClient`) or the page answers |
| Quitting the program closes the view; the close button closes either kind | an exit with code 0 that the agent did not ask for ends the loop, which is what a desktop program does when its window is closed, and the manager stops the relay |
| The task container is not frozen while the view is open | `Orchestrator#holdThaw`, shared with the human's terminal |
| The agent restarts the program itself | the command runs in a loop; the agent creates `/tmp/greenhouse-live-view.restart` and ends the process group in `/tmp/greenhouse-live-view.pid`, as `prompts/subprompts/live-view.njk` tells it, and the loop starts it again. A failed exit starts it again too |
| No more Live Revisions on requests | the request header and row menu offer the live view; the Codebase tab and pull requests keep their Live Revision |
| Unavailable where it cannot work | a window needs a Wayland desktop (`desktopSockets`); the button is disabled with the reason |

Not built: the agent's own screenshots of and input into the window (§3; they
need protocols the human's compositor refuses, which is what cage was measured
for), sound for a window, and GPU buffers through the relay (it runs with
`--no-gpu`, so the program draws in shared memory).

Written in response to the request:

> kind of like spawning a live revision, but it is tied to the changes made by
> the agent. possibly allowing for back-and-forth communication as well. this
> should work as well with the wayland windows.

Read [`live-revision-spike.md`](./live-revision-spike.md) and
`orchestrator/src/live-revision.ts` first, in particular `_runOnDesktop`, which
runs an image labelled `greenhouse.live-revision.display=wayland` as a window on
the human's desktop.

![A request's live view, from the sandbox's side](./live-view-sandbox.svg)

![A request's live view, contract by contract](./live-view-contracts.svg)

---

## The short version

- **The agent runs the program in its own container, over its own working
  tree.** It starts the project's dev command (here `electron-vite dev`) the
  way it would for itself, with `WAYLAND_DISPLAY` pointing at a socket that
  Greenhouse provides. An edit to a `.tsx` file was visible in the window
  **138-142 ms** later (six trials; the measurement polls about every 60 ms).
- **The window on the human's desktop belongs to cage, not to the program.**
  cage is a small Wayland compositor that is itself one window on the human's
  desktop, run by the orchestrator in its own container. The program draws
  inside it. The human's own desktop socket never enters the task container.
- **Back-and-forth works in both directions in one window.** The human uses
  it with their own mouse and keyboard. The agent takes screenshots of it
  (`grim`, 21 ms), types into it (`wtype`) and clicks in it (`wlrctl`), all
  from inside the task container. The human's compositor refuses those
  protocols to ordinary clients; cage offers them.
- **The agent restarts the program itself.** Killing and starting the dev
  process took **1.2-1.5s** to the first frame, and adding a cached npm
  dependency took 0.05s. The window stays open across a restart because cage
  keeps running. The same restart in a separate Live Revision container needed
  a 65s image rebuild plus 7.2s.
- **Running in the task container gives the program what the agent has**:
  network access, podman and the Claude Code CLI. Greenhouse running in the
  window found Podman 4.3.1 and Claude Code 2.1.336 on its welcome screen,
  where a Live Revision reports both as not installed. So a request against
  Greenhouse can be tried with real agent requests in the window.
- **The task container must not be frozen while the window is open.** The
  orchestrator already skips the end-of-turn freeze for an attached terminal
  and a checks run; an open window would be a third case (§4).
- **Human to agent messages already work** (`design/intermediate-messages.md`):
  the reply box sends a message into a running turn.

---

## 1. Options considered

| Option | What the human gets | Measured cost per change |
| --- | --- | --- |
| A. Relaunch the request's Live Revision whenever its head commit changes | A fresh program per commit, nothing in between | 32.3s build, then a cold start; program state is lost |
| B. A separate container from the Live Revision image, with the clone's source directories bind-mounted, running the dev command | Every saved edit; no network in the program | 135 ms per edit; a dependency change is a 65s rebuild and a 7.2s restart |
| C. Make the agent display (`:99`) interactive | The agent's own screen as video in the activity box | Video lag about 0.35s, and the program is not a window on the human's desktop |
| **D. The agent runs the program in the task container, drawing into cage** (decided) | Every saved edit, the agent's own toolchain and network | 140 ms per edit; a dependency change is the agent's own install and a 1.2-1.5s restart |

Option B was prototyped first and kept for comparison (§5). Option C does not
meet the Wayland requirement: the program draws on the agent's Xvfb and reaches
the human as encoded video.

## 2. The decided design

Three processes are involved, and two of them are new:

1. **cage**, started by the orchestrator in its own container from a small
   image (Debian trixie plus `cage`), with `--network none --cap-drop all
   --security-opt no-new-privileges` and a non-root user. It is given the
   human's Wayland socket, the same way `_runOnDesktop` gives it to a Live
   Revision, and writes its own socket into a directory that is also mounted in
   the task container. cage runs with `-s -- sleep infinity`, so it shows
   whatever client connects and does not exit when that client does.
2. **The program**, started by the agent in the task container, with
   `WAYLAND_DISPLAY` set to cage's socket. It is whatever the agent would run
   for itself: `bun run dev`, `cargo run`, a game binary. The project declares
   nothing.
3. **The agent**, which edits the clone as it does today, restarts the program
   when the dev tool cannot apply a change, and looks at and acts on the window
   with `grim`, `wtype` and `wlrctl` against cage's socket.

What the human sees: one window on their desktop. While the agent works it
shows the program updating as files change; after a restart it is black for
about a second and then shows the new process.

## 3. Measurements of the decided design

cage ran as a podman container from inside a task container (in production the
orchestrator starts it on the host). The program and the agent tools ran in the
task container's agent namespace, connected to cage's socket through the
directory podman holds it in.

| Check | Result |
| --- | --- |
| Edit in the clone to changed pixels, 6 trials | 141, 139, 142, 138, 141, 138 ms |
| Kill the dev process group and start it again, to first frame, 3 trials | 1.2, 1.5, 1.3s |
| `bun add` / `bun remove` of a cached package, then restart | 0.05s for the package step; 1.5s in total |
| cage across those restarts | Same container, same start time; the window stayed open |
| Screenshot of the program alone (`grim`, from the task container) | 21 ms |
| Agent types (`wtype`, Debian bookworm 0.4) | Works |
| Agent clicks (`wlrctl`) | Works; built from source in 0.3s, because bookworm has no package (§6, decision 4) |
| Human types into the same window | Text typed on the outer desktop arrived in the program |
| Greenhouse in the window, welcome screen | Podman 4.3.1 and Claude Code 2.1.336 found; only the sign-in is missing |
| cage, idle | 0% CPU over 10s, 20 MB resident |
| cage, full-screen animating EGL client, software rendering | 10% of one core |

The clip attached to the review was recorded from this setup: an edit by the
agent, a restart by the agent, a click by the agent, then text typed by the
human.

## 4. What the design depends on

**The task container is not frozen while the window is open.** Between turns
the orchestrator freezes the task container with `podman pause`, so the next
turn reuses the running agent process. Freezing the program's container in the
prototype the same way left the window showing its last frame; typed text did
not appear and all of it arrived at once on unpause. The end-of-turn freeze in
`orchestrator.ts` is already skipped while a human has a terminal attached
(`beginTerminal`) or a checks run is using the container, and `containerInUse`
already defers the idle stop for the same cases. An open window is one more
such case. Skipping the freeze does not take a concurrency slot: the cap counts
tasks whose `run_state` is `running`. The cost is that the program and the
agent's idle processes keep their memory and CPU while the request waits.

**The program has what the task container has.** Network access, the agent's
login token, `--privileged` inside the rootless user namespace, and nested
podman. That is what makes Greenhouse testable with real requests inside the
window, and it also means that the program, and anything else in the task
container, can read what the human types into the window and can send it off
the machine. cage limits this to the one window: other windows on the desktop
are not visible to it, and the clipboard does not cross cage (§5).

**The window's lifetime is cage's, the program's is the task container's.**
Recreating the task container, for a rebuild of the project image for example,
ends the program; the window stays open and black until the agent starts the
program again.

## 5. Findings that still apply

**The clipboard stops at cage.** Text copied on the outer desktop was not
available to a client of cage (`wl-paste`: "No selection"). wlroots' Wayland
backend does not forward the selection. Pasting into the program, and copying
out of it, does not work unless Greenhouse forwards the selection itself.

**The human's compositor offers no screenshots or synthetic input.** The test
compositor here (weston) advertises neither `zwlr_screencopy_manager_v1` nor
`zwp_virtual_keyboard_manager_v1`, and GNOME's mutter implements neither (not
measured here). That is why cage is needed at all.

**For option B only:** an overlay mount delivers no inotify event for a change
in its lower directory (measured with `inotifywait`), so a container that
needs a private writable copy of the tree cannot use one; and this repo's dev
server writes into `app/src` when it starts, so a read-only bind fails. Neither
applies when the agent runs the program on its own clone.

## 6. Decisions for the human

Each of these adds or changes a contract, so none was implemented.

1. **How cage's socket reaches the task container.** Either every task
   container gets an empty display directory mounted at creation, which cage
   later writes its socket into, or the directory is added when the window
   opens, through the mount propagation `ensureContextStaging` already uses for
   context directories. The first is simpler; the second leaves task containers
   without a window unchanged.
2. **Who opens the window.** The agent through a tool, the human from the
   request, or either. `live-revision.ts` currently keeps agent-requested
   windows off the human's desktop ("putting a window on the human's desktop is
   not something an agent's archive gets to ask for"); an agent-opened window
   would reverse that.
3. **When the window closes.** When the request is integrated or abandoned,
   when the human closes it, or on an idle timer. What happens when the human
   closes cage's window was not tested.
4. **The agent's tools.** `grim` and `wtype` are in Debian bookworm, which the
   sandbox image uses; `wlrctl` is not and would be built from source in the
   sandbox Containerfile. The agent's prompt would need to say where the socket
   is and that the window is shared with the human.
5. **The clipboard.** Accept the gap for a first version, or have Greenhouse
   forward the selection between the desktop and cage.

## 7. What a first version would contain

If the decisions go the simple way (a directory in every task container, the
agent opens the window, closed with the request, no clipboard): a cage image
built the way the sound image is; an orchestrator method that starts cage with
the desktop socket, the sound server and the GPU devices, and stops it; one
more case in the end-of-turn freeze and in `containerInUse`; `grim`, `wtype`
and `wlrctl` in the sandbox image; one MCP tool for the agent to open the
window; and a paragraph in the turn prompt. The program, its restarts and the
agent's look and input need no Greenhouse code.

Not measured here: GPU rendering. In a task container the stand-in desktop is
weston on Xvfb, which has no `linux-dmabuf`, so cage used `WLR_RENDERER=pixman`.
On a real desktop with a render node passed to cage, `WLR_RENDERER=gles2`
should apply; a game is the case where that matters.

## 8. Reproducing

In a task container, as root, with this repo checked out and `bun install` run:

```sh
apt-get install -y weston xdotool grim wtype \
  meson ninja-build pkg-config libwayland-dev wayland-protocols libxkbcommon-dev scdoc
# Stand-in for the human's desktop, visible on :99.
mkdir -p /tmp/wl && chmod 755 /tmp/wl
XDG_RUNTIME_DIR=/tmp/wl DISPLAY=:99 setsid weston --backend=x11-backend.so \
  --width=1280 --height=760 --socket=wayland-desk --idle-time=0 &
chmod 777 /tmp/wl/wayland-desk

# cage in its own container.
mkdir -p /tmp/nest && printf 'FROM debian:trixie-slim\nRUN apt-get update && apt-get install -y --no-install-recommends cage xwayland\nRUN useradd -m -u 1000 u\n' > /tmp/nest/Containerfile
podman build -t localhost/lc-nest /tmp/nest
podman volume create lc-nest-sock
podman run -d --name lc-nest --network none --cap-drop all \
  --security-opt no-new-privileges --user 1000:1000 \
  -v /tmp/wl/wayland-desk:/run/desk/wayland-0 -v lc-nest-sock:/run/nest \
  -e XDG_RUNTIME_DIR=/run/nest -e WAYLAND_DISPLAY=/run/desk/wayland-0 \
  -e WLR_BACKENDS=wayland -e WLR_RENDERER=pixman -e WLR_LIBINPUT_NO_DEVICES=1 \
  --entrypoint sh localhost/lc-nest -c 'chmod 700 /run/nest; exec cage -s -- sleep infinity'
podman exec lc-nest sh -c 'chmod 755 /run/nest; chmod 777 /run/nest/wayland-0'

# The agent's side: the program and the tools, in the task container.
export XDG_RUNTIME_DIR=$(podman volume inspect lc-nest-sock -f '{{.Mountpoint}}') WAYLAND_DISPLAY=wayland-0
(cd app && setsid dbus-run-session -- node_modules/.bin/electron-vite dev --watch \
  --noSandbox -- --ozone-platform=wayland &)
git clone --depth 1 https://git.sr.ht/~brocellous/wlrctl /tmp/wlrctl
(cd /tmp/wlrctl && meson setup build && ninja -C build)
grim /tmp/program.png
wtype "typed by the agent"
/tmp/wlrctl/build/wlrctl pointer move -3000 -3000   # relative moves: go to 0,0 first
/tmp/wlrctl/build/wlrctl pointer move 500 668 && /tmp/wlrctl/build/wlrctl pointer click left
```

Edit-to-pixels timing: write a changed string into
`app/src/renderer/src/WelcomeScreen.tsx` ("Welcome to Greenhouse") and poll
`grim` until the region holding that line changes. Restart timing: kill the
dev process's group, start it again, and poll until a frame without the app
has been seen and then one with it.

The option B program container, for comparison: build
`.greenhouse/live-revision/Containerfile`, then run that image with
`--network none --cap-drop all --security-opt no-new-privileges`, the volume
mounted at `/run/nest`, `-v $PWD/app/src:/src/app/src`, and the same
`electron-vite dev` command.

Three traps: a `podman exec` into the cage container inherits its environment,
whose `WAYLAND_DISPLAY` is the outer desktop, so pass
`-e WAYLAND_DISPLAY=wayland-0`; cage refuses to start as root on the host
("Unable to drop root"); and bookworm's cage 0.1.4 needs Xwayland and lacks the
virtual keyboard protocol, while trixie's 0.2.0 offers screen capture and both
input protocols.
