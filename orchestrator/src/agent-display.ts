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
// display), and Xvfb is installed there by Playwright's `--with-deps`. The
// script is passed with `-c`, so a container created before this setting
// existed can run it too.
//
// Xvfb is started in its own session, so it is not stopped with this exec: it
// keeps running between turns (frozen with the container while it is paused),
// and whatever the agent left on the display is still there at the next turn.
//
// The display has sound as well. The script also starts a PulseAudio server on
// AUDIO_SOCKET whose only output is a null sink, the same way and for the same
// lifetime as Xvfb, so a program the agent starts has a sound device to play
// into; the sandbox Containerfile points every PulseAudio client in the image
// at that socket.
//
// The frames are a preview. While someone watches the display enlarged, a
// second exec, started by captureDisplayVideo, runs ffmpeg on the same display
// and sound: VIDEO_SCRIPT records the screen at VIDEO_FPS and the null sink's
// monitor, and writes them as one fragmented MP4, H.264 video and Opus sound,
// an init segment (`ftyp` + `moov`) followed by a media fragment (`moof` +
// `mdat`) every FRAGMENT_US and at every keyframe. Mp4Fragmenter splits that
// stream back into the init segment and the fragments, and tells which
// fragments start with a keyframe, since those are where a player that joins
// late can begin. ffmpeg costs about a quarter of a core at 1280x800 and
// 25fps (converting the screen to YUV about 15%, x264 at its fastest preset
// about 9%; libvpx in realtime mode took twice as much), which is why it runs
// only while watched rather than for every turn. A container created from an
// image older than the ffmpeg step has Xvfb but no ffmpeg
// (predatesVideoCapture), and runTurn recreates it.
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
// The socket the Containerfile's /etc/pulse/client.conf.d/greenhouse.conf names.
const AUDIO_SOCKET = '/tmp/greenhouse-audio/native';
const VIDEO_FPS = 25;
// A keyframe every two seconds: a player that joins mid-stream is sent the
// fragments since the last one (Orchestrator#displayVideo), so this bounds
// that, at the price of one large frame per interval.
const KEYFRAME_INTERVAL = 2 * VIDEO_FPS;
// A fragment is written every 100ms, which is the delay the muxer adds before
// the app can play a frame.
const FRAGMENT_US = 100_000;

// argv[1] is "desktop" when the GNOME session should be started.
const CAPTURE_SCRIPT = `
import base64, io, os, shutil, socket, subprocess, sys, threading, time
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
    bus_socket = DESKTOP_BUS.split('=', 1)[1]
    if os.path.exists(bus_socket):
        os.remove(bus_socket)
    subprocess.run(['dbus-daemon', '--session', '--address=' + DESKTOP_BUS, '--fork', '--nopidfile'], **QUIET)
    env = dict(os.environ, DISPLAY=DISPLAY, XDG_SESSION_TYPE='x11', XDG_CURRENT_DESKTOP='GNOME',
               XDG_RUNTIME_DIR=runtime, LANG='C.UTF-8', DBUS_SESSION_BUS_ADDRESS=DESKTOP_BUS)
    subprocess.Popen(['gnome-session', '--builtin', '--session=greenhouse'], env=env,
                     start_new_session=True, **QUIET)
    threading.Thread(target=leave_overview, args=(env,), daemon=True).start()

AUDIO_SOCKET = ${JSON.stringify(AUDIO_SOCKET)}

def audio_up():
    s = socket.socket(socket.AF_UNIX)
    try:
        s.connect(AUDIO_SOCKET)
        return True
    except OSError:
        return False
    finally:
        s.close()

def start_audio():
    os.makedirs(os.path.dirname(AUDIO_SOCKET), exist_ok=True)
    if os.path.exists(AUDIO_SOCKET):
        os.remove(AUDIO_SOCKET)
    env = dict(os.environ, HOME=os.path.dirname(AUDIO_SOCKET))
    env.pop('XDG_RUNTIME_DIR', None)
    subprocess.Popen(
        ['pulseaudio', '--daemonize=no', '--exit-idle-time=-1', '-n', '--use-pid-file=no',
         '--load=module-native-protocol-unix socket=' + AUDIO_SOCKET + ' auth-anonymous=1',
         '--load=module-null-sink sink_name=agent rate=48000 channels=2'],
        env=env, start_new_session=True, **QUIET)
    for _ in range(50):
        if audio_up():
            return True
        time.sleep(0.1)
    return False

if shutil.which('pulseaudio') and not audio_up():
    start_audio()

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

// Run by captureDisplayVideo: ffmpeg with the exec's stdout as its own, until
// stdin reaches EOF. Without the sound server (it failed to start) the stream
// gets a silent track, so it always has the two tracks the app's player is set
// up for. -fragment_size is 20ms of sound; the pulse input's default buffers
// seconds of it.
const VIDEO_SCRIPT = `
import os, shutil, socket, subprocess, sys

AUDIO_SOCKET = ${JSON.stringify(AUDIO_SOCKET)}

def audio_up():
    s = socket.socket(socket.AF_UNIX)
    try:
        s.connect(AUDIO_SOCKET)
        return True
    except OSError:
        return False
    finally:
        s.close()

if not shutil.which('ffmpeg'):
    sys.exit(0)
sound = (['-f', 'pulse', '-server', 'unix:' + AUDIO_SOCKET, '-sample_rate', '48000', '-channels', '2',
          '-fragment_size', '3840', '-i', 'agent.monitor'] if audio_up()
         else ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'])
recorder = subprocess.Popen(
    ['ffmpeg', '-nostdin', '-loglevel', 'quiet',
     '-f', 'x11grab', '-framerate', '${VIDEO_FPS}', '-video_size', ${JSON.stringify(AGENT_DISPLAY_SIZE)},
     '-i', ${JSON.stringify(AGENT_DISPLAY)},
     *sound,
     '-map', '0:v', '-map', '1:a',
     '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'baseline',
     '-pix_fmt', 'yuv420p', '-g', '${KEYFRAME_INTERVAL}', '-crf', '30', '-maxrate', '2M', '-bufsize', '2M',
     '-c:a', 'libopus', '-b:a', '64k',
     '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
     '-frag_duration', '${FRAGMENT_US}', 'pipe:1'],
    stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
sys.stdin.read()
recorder.terminate()
`;

// Whether `container` was created from a sandbox image older than the one that
// installs ffmpeg: it has Xvfb, so it is built on the sandbox's base stage, but
// no ffmpeg, so its display cannot be recorded. A project image that replaced
// the base has neither, and recreating its container would not change that.
export async function predatesVideoCapture(container: string): Promise<boolean> {
  return (await run(['exec', container, 'sh', '-c', 'test -x /usr/bin/Xvfb && ! command -v ffmpeg'])).code === 0;
}

// Start recording `container`'s display and sound as video. `onHeader` is
// called once with the stream's init segment, and `onFragment` with each media
// fragment after it and whether that fragment starts with a keyframe. The
// returned function stops the recording. The display and the sound server are
// the ones captureAgentDisplay started, and are left running.
export function captureDisplayVideo(
  container: string,
  onHeader: (header: Buffer) => void,
  onFragment: (fragment: Buffer, keyframe: boolean) => void,
): () => void {
  const child: ChildProcessWithoutNullStreams = spawnPodman(['exec', '-i', container, 'python3', '-c', VIDEO_SCRIPT]);
  const fragmenter = new Mp4Fragmenter(onHeader, onFragment);
  child.stdout.on('data', (chunk: Buffer) => fragmenter.push(chunk));
  child.stderr.resume();
  child.on('error', () => {});
  // Closed stdin stops it, for the same reason as captureAgentDisplay's.
  return () => {
    child.stdin.end();
    setTimeout(() => child.kill(), 5000).unref();
  };
}

// Flag bits of the fragmented-MP4 boxes startsWithKeyframe reads (ISO/IEC
// 14496-12, the `tfhd` and `trun` boxes and their sample flags).
const TFHD_DEFAULT_SAMPLE_FLAGS = 0x20;
const TRUN_DATA_OFFSET = 0x1;
const TRUN_FIRST_SAMPLE_FLAGS = 0x4;
const TRUN_SAMPLE_DURATION = 0x100;
const TRUN_SAMPLE_SIZE = 0x200;
const TRUN_SAMPLE_FLAGS = 0x400;
const SAMPLE_IS_NON_SYNC = 0x10000;
// ffmpeg numbers tracks in -map order, and the capture maps the video first.
const VIDEO_TRACK = 1;

// Splits a fragmented MP4 byte stream, as ffmpeg writes it with
// `-movflags frag_keyframe+empty_moov`, into its init segment (the `ftyp` and
// `moov` boxes) and its media fragments (each `moof` with the `mdat` after
// it), whatever sizes the stream arrives in. Any other top-level box (the
// `mfra` written when ffmpeg exits) is skipped.
export class Mp4Fragmenter {
  declare private onHeader: (header: Buffer) => void;
  declare private onFragment: (fragment: Buffer, keyframe: boolean) => void;
  private pending: Buffer = Buffer.alloc(0);
  private ftyp: Buffer | null = null;
  private moof: Buffer | null = null;

  constructor(onHeader: (header: Buffer) => void, onFragment: (fragment: Buffer, keyframe: boolean) => void) {
    this.onHeader = onHeader;
    this.onFragment = onFragment;
  }

  push(chunk: Buffer): void {
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    while (this.pending.length >= 8) {
      let size = this.pending.readUInt32BE(0);
      if (size === 1) {
        if (this.pending.length < 16) return;
        size = Number(this.pending.readBigUInt64BE(8));
      }
      // A size of 0 means "to the end of the file", which a stream has no
      // end of, and anything under 8 is not a box: nothing after it can be
      // read, so the rest of the stream is dropped.
      if (size < 8) {
        this.pending = Buffer.alloc(0);
        return;
      }
      if (this.pending.length < size) return;
      const box = Buffer.from(this.pending.subarray(0, size));
      this.pending = this.pending.subarray(size);
      const type = box.toString('latin1', 4, 8);
      if (type === 'ftyp') this.ftyp = box;
      else if (type === 'moov') this.onHeader(this.ftyp ? Buffer.concat([this.ftyp, box]) : box);
      else if (type === 'moof') this.moof = box;
      else if (type === 'mdat' && this.moof) {
        this.onFragment(Buffer.concat([this.moof, box]), startsWithKeyframe(this.moof));
        this.moof = null;
      }
    }
  }
}

// The children of the box spanning `start`..`end` of `buf`, as
// [type, start of payload, end].
function children(buf: Buffer, start: number, end: number): [string, number, number][] {
  const out: [string, number, number][] = [];
  for (let at = start; at + 8 <= end; ) {
    const size = buf.readUInt32BE(at);
    if (size < 8 || at + size > end) break;
    out.push([buf.toString('latin1', at + 4, at + 8), at + 8, at + size]);
    at += size;
  }
  return out;
}

// Whether the video track's first sample in a `moof` is a sync sample. Its
// flags come from the `trun`'s first-sample flags, or else its per-sample
// flags, or else the `tfhd`'s default flags.
export function startsWithKeyframe(moof: Buffer): boolean {
  for (const [type, start, end] of children(moof, 8, moof.length)) {
    if (type !== 'traf') continue;
    let track = 0;
    let defaults: number | null = null;
    for (const [t, p] of children(moof, start, end)) {
      const flags = moof.readUInt32BE(p) & 0xffffff;
      if (t === 'tfhd') {
        track = moof.readUInt32BE(p + 4);
        let at = p + 8;
        if (flags & 0x1) at += 8;
        if (flags & 0x2) at += 4;
        if (flags & 0x8) at += 4;
        if (flags & 0x10) at += 4;
        if (flags & TFHD_DEFAULT_SAMPLE_FLAGS) defaults = moof.readUInt32BE(at);
      } else if (t === 'trun' && track === VIDEO_TRACK) {
        let at = p + 8;
        if (flags & TRUN_DATA_OFFSET) at += 4;
        let first: number | null = defaults;
        if (flags & TRUN_FIRST_SAMPLE_FLAGS) first = moof.readUInt32BE(at);
        else if (flags & TRUN_SAMPLE_FLAGS) {
          if (flags & TRUN_SAMPLE_DURATION) at += 4;
          if (flags & TRUN_SAMPLE_SIZE) at += 4;
          first = moof.readUInt32BE(at);
        }
        return first !== null && (first & SAMPLE_IS_NON_SYNC) === 0;
      }
    }
  }
  return false;
}
