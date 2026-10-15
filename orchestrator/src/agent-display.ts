// The agent display (Configuration → Agent settings, settings.agentDisplay): a
// virtual X display inside a task's container that the agent is told to run
// windowed programs on, and that the app shows in the request's activity peek
// box while a turn runs.
//
// One `podman exec -i` per turn runs CAPTURE_SCRIPT, which starts Xvfb on
// AGENT_DISPLAY if nothing is serving it yet and then grabs the screen every
// CAPTURE_INTERVAL_S. It writes one line to stdout per change: the frame as a
// base64 JPEG, or an empty line when the screen is black, which is what Xvfb
// shows before any program has drawn on it. A screen that has not changed since
// the last grab writes nothing, so a static window costs one grab per interval
// and no traffic. The script exits when its stdin reaches EOF, which is how the
// orchestrator stops it at the end of the turn.
//
// Python with Pillow is used because both are already in the sandbox image's
// base stage (Pillow's wheel includes XCB support, so ImageGrab can read an X
// display), and Xvfb is installed there by Playwright's `--with-deps`. Nothing
// is added to the image, and the script is passed with `-c`, so a container
// created before this setting existed can run it too.
//
// Xvfb is started in its own session, so it is not stopped with this exec: it
// keeps running between turns (frozen with the container while it is paused),
// and whatever the agent left on the display is still there at the next turn.
//
// With "Give the agent a desktop" on as well (settings.agentDesktop), the task
// runs in the `-desktop` variant of its agent image, which has GNOME, Chromium
// and Firefox installed (the AGENT_DESKTOP step of the sandbox Containerfile),
// and the script also starts a GNOME session on the display if none is running.
// The session needs a system bus, which a container does not start, and a
// session bus at the fixed DESKTOP_BUS address, so the agent can start GNOME's
// own programs (a terminal, the file manager) in that session. GNOME Shell
// starts in its activities overview, so once the shell is up the script presses
// Escape once to show the desktop. The session is started in its own process
// session like Xvfb and outlives the turn the same way.

import { run, spawnPodman } from './podman.ts';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

export const AGENT_DISPLAY = ':99';
export const AGENT_DISPLAY_SIZE = '1280x800';
export const DESKTOP_BUS = 'unix:path=/tmp/greenhouse-desktop/bus';
// Two grabs a second. One grab, the comparison with the last one and the JPEG
// encode of a changed 1280x800 screen take about 5ms of CPU, and a frame is
// about 35KB, so this costs about 1% of a core and, while the screen changes,
// about 90KB a second of events.
const CAPTURE_INTERVAL_S = 0.5;
const JPEG_QUALITY = 70;

// argv[1] is "desktop" when the GNOME session should be started.
const CAPTURE_SCRIPT = `
import base64, io, os, shutil, subprocess, sys, threading, time
from PIL import ImageChops, ImageGrab

def exit_on_eof():
    sys.stdin.read()
    os._exit(0)

threading.Thread(target=exit_on_eof, daemon=True).start()

DISPLAY = ${JSON.stringify(AGENT_DISPLAY)}

def grab():
    try:
        return ImageGrab.grab(xdisplay=DISPLAY)
    except OSError:
        return None

if grab() is None:
    subprocess.Popen(
        ['Xvfb', DISPLAY, '-screen', '0', ${JSON.stringify(`${AGENT_DISPLAY_SIZE}x24`)}, '-nolisten', 'tcp'],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    for _ in range(50):
        if grab() is not None:
            break
        time.sleep(0.1)

DESKTOP_BUS = ${JSON.stringify(DESKTOP_BUS)}
QUIET = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

def running(comm):
    for pid in os.listdir('/proc'):
        try:
            with open('/proc/' + pid + '/comm') as f:
                if f.read().strip() == comm:
                    return True
        except OSError:
            pass
    return False

def leave_overview(env):
    for _ in range(120):
        owner = subprocess.run(
            ['gdbus', 'call', '--session', '--dest', 'org.freedesktop.DBus',
             '--object-path', '/org/freedesktop/DBus',
             '--method', 'org.freedesktop.DBus.NameHasOwner', 'org.gnome.Shell'],
            env=env, capture_output=True, text=True)
        if 'true' in owner.stdout:
            time.sleep(3)
            subprocess.run(['xdotool', 'key', 'Escape'], env=env, **QUIET)
            return
        time.sleep(0.5)

def start_desktop():
    os.makedirs('/run/dbus', exist_ok=True)
    if not os.path.exists('/run/dbus/system_bus_socket'):
        subprocess.run(['dbus-daemon', '--system', '--fork'], **QUIET)
    runtime = '/tmp/greenhouse-desktop/run'
    os.makedirs(runtime, mode=0o700, exist_ok=True)
    socket = DESKTOP_BUS.split('=', 1)[1]
    if os.path.exists(socket):
        os.remove(socket)
    subprocess.run(['dbus-daemon', '--session', '--address=' + DESKTOP_BUS, '--fork', '--nopidfile'], **QUIET)
    env = dict(os.environ, DISPLAY=DISPLAY, XDG_SESSION_TYPE='x11', XDG_CURRENT_DESKTOP='GNOME',
               XDG_RUNTIME_DIR=runtime, LANG='C.UTF-8', DBUS_SESSION_BUS_ADDRESS=DESKTOP_BUS)
    subprocess.Popen(['gnome-session', '--builtin', '--session=greenhouse'], env=env,
                     start_new_session=True, **QUIET)
    threading.Thread(target=leave_overview, args=(env,), daemon=True).start()

if sys.argv[1:] == ['desktop'] and shutil.which('gnome-session') and not running('gnome-shell'):
    start_desktop()

last = None
blank = None
while True:
    im = grab()
    if im is None or im.getbbox() is None:
        if blank is not True:
            sys.stdout.write('\\n')
            sys.stdout.flush()
        blank, last = True, None
    elif last is None or ImageChops.difference(im, last).getbbox() is not None:
        buf = io.BytesIO()
        im.convert('RGB').save(buf, 'JPEG', quality=${JPEG_QUALITY})
        sys.stdout.write(base64.b64encode(buf.getvalue()).decode() + '\\n')
        sys.stdout.flush()
        blank, last = False, im
    time.sleep(${CAPTURE_INTERVAL_S})
`;

// Whether `container` was created from a `-desktop` image, which is the only
// kind that has gnome-session installed.
export async function hasDesktop(container: string): Promise<boolean> {
  return (await run(['exec', container, 'test', '-x', '/usr/bin/gnome-session'])).code === 0;
}

// Start capturing `container`'s display, and with `desktop` start a GNOME
// session on it first if none is running. `onFrame` is called with a
// `data:image/jpeg` URL for each changed frame, and with null while the screen
// is blank. The returned function stops the capture; the display itself is
// left running.
export function captureAgentDisplay(
  container: string,
  onFrame: (frame: string | null) => void,
  { desktop = false }: { desktop?: boolean } = {},
): () => void {
  const child: ChildProcessWithoutNullStreams = spawnPodman([
    'exec', '-i', container, 'python3', '-c', CAPTURE_SCRIPT, ...(desktop ? ['desktop'] : []),
  ]);
  let pending = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    pending += chunk;
    let nl: number;
    while ((nl = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, nl).trim();
      pending = pending.slice(nl + 1);
      onFrame(line ? `data:image/jpeg;base64,${line}` : null);
    }
  });
  // The capture is best-effort: a container without Xvfb or Pillow (a project
  // image that replaced the base) produces no frames, and the turn is unaffected.
  child.stderr.resume();
  child.on('error', () => {});
  return () => {
    // Killing the podman client alone leaves the script running in the
    // container, since conmon keeps its stdout open. Closing stdin is what ends
    // it: the script exits on EOF, and the exec session with it. The kill only
    // covers a podman client that has not exited a few seconds later.
    child.stdin.end();
    setTimeout(() => child.kill(), 5000).unref();
  };
}
