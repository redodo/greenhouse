import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { SpeakerIcon } from './icons';
import type { DisplayVideoStream, TaskDisplayVideo } from './env';

// The agent display as live video (the orchestrator's agent-display.ts): a
// fragmented MP4 with H.264 video and Opus sound, sent as an init segment and
// one media fragment every 100ms. The orchestrator records it only while
// someone watches: a player calls `watchDisplayVideo` when it mounts and every
// WATCH_INTERVAL_MS after, and the recording stops a few seconds after the
// last call. A player can only start at a keyframe, so one that starts
// mid-stream starts from the init segment and the fragments since the last
// keyframe, which `taskDisplayVideo` returns, and then appends each
// `task:display_video` fragment as it arrives.
//
// One feed per task holds that state for every player of the task's display,
// so two windows showing it do not each fetch and decode the same stream. The
// feed exists while a player is subscribed to it.

// The codecs the recording writes: x264's baseline profile at level 3.1, and
// Opus.
const MIME = 'video/mp4; codecs="avc1.42E01F,opus"';
// How often a player tells the orchestrator it is still watching. The
// orchestrator keeps recording for six seconds after the last time.
const WATCH_INTERVAL_MS = 2000;
// How far the player may fall behind the newest frame it has before it seeks
// forward to it. A player that starts mid-stream starts at the last keyframe,
// up to two seconds back, and a stalled window falls behind; both catch up here.
const MAX_LAG_S = 0.5;
// How much played video the player keeps buffered behind its position.
const KEEP_BEHIND_S = 5;

type Fragment = { seq: number; data: Uint8Array };

// A player of the stream. `reset` starts it over from an init segment and the
// fragments since a keyframe; `fragment` is the next fragment after those.
type Player = {
  reset: (header: Uint8Array, fragments: Uint8Array[]) => void;
  fragment: (data: Uint8Array) => void;
};

type Feed = {
  stream: number;
  header: Uint8Array | null;
  // The fragments since the last keyframe; empty until one has arrived.
  fragments: Fragment[];
  // The number of the last fragment taken, from the seed or an event.
  lastSeq: number | null;
  // Events that arrived while a read of `taskDisplayVideo` was in flight,
  // applied after it, since they may be newer than what it returns.
  pending: TaskDisplayVideo[] | null;
  players: Set<Player>;
  off: () => void;
};

const feeds = new Map<string, Feed>();

function decode(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

function resetPlayers(feed: Feed): void {
  if (!feed.header) return;
  for (const p of feed.players) p.reset(feed.header, feed.fragments.map((f) => f.data));
}

// Take one fragment event. A fragment from another recording, or one that
// skips a number, means the feed missed something, and it is read again from
// the orchestrator; so does a fragment that arrives before the feed has the
// init segment, which a read made as the recording started can miss.
function take(taskId: string, feed: Feed, d: TaskDisplayVideo): void {
  if (d.stream !== feed.stream || !feed.header) return seed(taskId, feed);
  if (feed.lastSeq !== null && d.seq <= feed.lastSeq) return;
  if (feed.lastSeq !== null && d.seq !== feed.lastSeq + 1) return seed(taskId, feed);
  feed.lastSeq = d.seq;
  const fragment = { seq: d.seq, data: decode(d.data) };
  if (d.keyframe) {
    const first = feed.fragments.length === 0;
    feed.fragments = [fragment];
    // A player started before any keyframe had arrived has only the init
    // segment, and starts at this one.
    if (first) return resetPlayers(feed);
  } else if (feed.fragments.length > 0) feed.fragments.push(fragment);
  else return;
  for (const p of feed.players) p.fragment(fragment.data);
}

function seed(taskId: string, feed: Feed): void {
  if (feed.pending) return;
  feed.pending = [];
  Promise.resolve(window.api.taskDisplayVideo?.(taskId))
    .then((r?: DisplayVideoStream) => {
      if (feeds.get(taskId) !== feed) return;
      const pending = feed.pending ?? [];
      feed.pending = null;
      feed.stream = r?.stream ?? 0;
      feed.header = r?.header ? decode(r.header) : null;
      feed.fragments = (r?.fragments ?? []).map((f) => ({ seq: f.seq, data: decode(f.data) }));
      feed.lastSeq = r?.fragments.at(-1)?.seq ?? null;
      resetPlayers(feed);
      for (const d of pending) if (d.stream === feed.stream) take(taskId, feed, d);
    })
    .catch(() => {
      feed.pending = null;
    });
}

// Add `player` to the task's feed, creating the feed (and its first read) if
// it is the first; the returned function removes it.
function subscribe(taskId: string, player: Player): () => void {
  let feed = feeds.get(taskId);
  if (!feed) {
    const created: Feed = {
      stream: 0,
      header: null,
      fragments: [],
      lastSeq: null,
      pending: null,
      players: new Set(),
      off: () => {},
    };
    created.off = window.api.onEvent(({ name, data }) => {
      if (name === 'stream:dropped') return seed(taskId, created);
      const d = data as TaskDisplayVideo;
      if (name !== 'task:display_video' || d?.taskId !== taskId) return;
      if (created.pending) created.pending.push(d);
      else take(taskId, created, d);
    });
    feeds.set(taskId, created);
    seed(taskId, created);
    feed = created;
  }
  feed.players.add(player);
  if (feed.header) player.reset(feed.header, feed.fragments.map((f) => f.data));
  const subscribed = feed;
  return () => {
    subscribed.players.delete(player);
    if (subscribed.players.size > 0) return;
    subscribed.off();
    feeds.delete(taskId);
  };
}

// A <video> playing the task's agent display live, which keeps the display
// recorded for as long as it is mounted. `muted` and `volume` (0 to 1, 1 when
// not given) control its sound; the element shows no controls of its own (see
// DisplayPlayer). The other props go to the <video> (a `poster` shows until
// the first frame arrives), and the ref is the <video> itself.
export const DisplayVideo = forwardRef<
  HTMLVideoElement,
  { taskId: string; muted: boolean; volume?: number } & Omit<
    React.VideoHTMLAttributes<HTMLVideoElement>,
    'muted' | 'src'
  >
>(function DisplayVideo({ taskId, muted, volume = 1, ...props }, ref) {
  const videoRef = useRef<HTMLVideoElement>(null);
  useImperativeHandle(ref, () => videoRef.current!, []);

  // React sets `muted` as an attribute only on mount and has no `volume`
  // attribute at all, so both properties are kept in step here.
  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted]);
  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = volume;
  }, [volume]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || typeof MediaSource === 'undefined') return;
    let source: MediaSource | null = null;
    let buffer: SourceBuffer | null = null;
    let url = '';
    let queue: Uint8Array[] = [];

    const stop = (): void => {
      buffer = null;
      queue = [];
      if (url) {
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(url);
        url = '';
      }
      source = null;
    };

    // After each append: seek to the newest frame if the player has fallen
    // behind it, drop what it has played, and keep it playing.
    const settle = (): void => {
      const b = buffer;
      if (!b || b.updating || video.buffered.length === 0) return;
      const end = video.buffered.end(video.buffered.length - 1);
      if (end - video.currentTime > MAX_LAG_S) video.currentTime = end - 0.1;
      const start = video.buffered.start(0);
      if (video.currentTime - start > 2 * KEEP_BEHIND_S) b.remove(start, video.currentTime - KEEP_BEHIND_S);
      if (video.paused) video.play().catch(() => {});
    };

    const pump = (): void => {
      if (!buffer || buffer.updating) return;
      const next = queue.shift();
      if (!next) return settle();
      try {
        buffer.appendBuffer(next as Uint8Array<ArrayBuffer>);
      } catch {
        // The buffer is full or the source has closed: the next reset starts
        // over, and until then fragments are dropped.
        queue = [];
      }
    };

    const player: Player = {
      reset: (header, fragments) => {
        stop();
        const ms = new MediaSource();
        source = ms;
        url = URL.createObjectURL(ms);
        video.src = url;
        ms.addEventListener(
          'sourceopen',
          () => {
            if (source !== ms) return;
            buffer = ms.addSourceBuffer(MIME);
            buffer.mode = 'segments';
            buffer.addEventListener('updateend', pump);
            queue = [header, ...fragments, ...queue];
            pump();
          },
          { once: true },
        );
      },
      fragment: (data) => {
        if (!source) return;
        queue.push(data);
        pump();
      },
    };

    const watch = (): void => {
      Promise.resolve(window.api.watchDisplayVideo?.(taskId)).catch(() => {});
    };
    watch();
    const watching = setInterval(watch, WATCH_INTERVAL_MS);
    const unsubscribe = subscribe(taskId, player);
    return () => {
      clearInterval(watching);
      unsubscribe();
      stop();
    };
  }, [taskId]);

  return <video ref={videoRef} muted={muted} playsInline disablePictureInPicture {...props} />;
});

// The volume the display's player was last set to, for the next one this
// session opens. Each one still opens muted.
let lastVolume = 1;

// The enlarged agent display: DisplayVideo with a control bar along its
// bottom edge, shown while the pointer is over the player or a control has the
// focus, like a video site's player. The bar has a mute button, a volume
// slider and a "Live" badge, and no pause or seek, because the display is
// always the newest frame. The player opens muted, so opening a request never
// makes a sound. Dragging the slider to zero mutes and dragging it up again
// unmutes, and unmuting returns to the volume the slider was at.
//
// The ref and the other props are the player's root <div>, which ImageModal
// measures, animates and zooms as the enlarged media.
export const DisplayPlayer = forwardRef<
  HTMLDivElement,
  { taskId: string; poster: string } & React.HTMLAttributes<HTMLDivElement>
>(function DisplayPlayer({ taskId, poster, className, ...props }, ref) {
  const [muted, setMuted] = useState(true);
  const [volume, setVolume] = useState(lastVolume);
  const shown = muted ? 0 : volume;
  const setLevel = (level: number): void => {
    if (level === 0) return setMuted(true);
    lastVolume = level;
    setVolume(level);
    setMuted(false);
  };
  return (
    <div ref={ref} className={`${className ?? ''} display-player`} {...props}>
      <DisplayVideo taskId={taskId} muted={muted} volume={volume} poster={poster} />
      {/* A press here is a control's, not the start of a pan. */}
      <div className="display-player-bar" onMouseDown={(e) => e.stopPropagation()}>
        <span className="display-player-volume">
          <button
            type="button"
            className="display-player-mute"
            aria-label={muted ? 'Unmute' : 'Mute'}
            title={muted ? 'Unmute' : 'Mute'}
            onClick={() => setMuted((on) => !on)}
          >
            <SpeakerIcon muted={muted} />
          </button>
          <input
            type="range"
            className="display-player-slider"
            aria-label="Volume"
            min={0}
            max={1}
            step={0.05}
            value={shown}
            style={{ ['--level' as string]: `${shown * 100}%` }}
            onChange={(e) => setLevel(Number(e.currentTarget.value))}
          />
        </span>
        <span className="display-player-live">Live</span>
      </div>
    </div>
  );
});
