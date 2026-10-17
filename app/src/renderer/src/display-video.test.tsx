import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import React from 'react';
import { DisplayVideo } from './display-video';
import type { DisplayVideoStream } from './env';

// The agent display's video (display-video.tsx): a player keeps the recording
// going with `watchDisplayVideo` while it is mounted, and one feed per task,
// seeded from `taskDisplayVideo` and followed through `task:display_video`
// events, starts every player from the init segment and the fragments since a
// keyframe and appends what follows. jsdom has no Media Source Extensions, so
// a stand-in records what the player appends, as the text the test encoded in
// it.

const b64 = (s: string): string => btoa(s);
let appended: string[];
let sources: FakeMediaSource[];

class FakeSourceBuffer extends EventTarget {
  updating = false;
  mode = '';
  appendBuffer(data: Uint8Array): void {
    appended.push(new TextDecoder().decode(data));
    this.updating = true;
    queueMicrotask(() => {
      this.updating = false;
      this.dispatchEvent(new Event('updateend'));
    });
  }
  remove(): void {}
}

class FakeMediaSource extends EventTarget {
  constructor() {
    super();
    sources.push(this);
  }
  addSourceBuffer(): FakeSourceBuffer {
    return new FakeSourceBuffer();
  }
  open(): void {
    this.dispatchEvent(new Event('sourceopen'));
  }
}

const listeners = new Set<(e: { name: string; data: unknown }) => void>();
const emit = (name: string, data: unknown): void => act(() => listeners.forEach((cb) => cb({ name, data })));
const video = (stream: number, seq: number, data: string, keyframe = false): void =>
  emit('task:display_video', { taskId: 't1', stream, seq, data: b64(data), keyframe });
let seeds: DisplayVideoStream[];
const taskDisplayVideo = vi.fn(async () => seeds.shift()!);
const watchDisplayVideo = vi.fn(async () => true);

beforeEach(() => {
  appended = [];
  sources = [];
  listeners.clear();
  taskDisplayVideo.mockClear();
  watchDisplayVideo.mockClear();
  vi.stubGlobal('MediaSource', FakeMediaSource);
  URL.createObjectURL = () => 'blob:display';
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  window.api = {
    taskDisplayVideo,
    watchDisplayVideo,
    onEvent: (cb: (e: { name: string; data: unknown }) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  } as unknown as Window['api'];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = (): Promise<void> =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

describe('the agent display video', () => {
  it('says it is watching while mounted, and reads the stream once for every player', async () => {
    vi.useFakeTimers();
    seeds = [{ stream: 1, header: b64('H1'), fragments: [{ seq: 1, data: b64('K1') }] }];
    const { unmount } = render(
      <>
        <DisplayVideo taskId="t1" muted />
        <DisplayVideo taskId="t1" muted />
      </>,
    );
    expect(watchDisplayVideo).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(watchDisplayVideo).toHaveBeenCalledTimes(4);
    expect(taskDisplayVideo).toHaveBeenCalledTimes(1);
    expect(sources).toHaveLength(2);
    unmount();
    expect(listeners.size).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(watchDisplayVideo).toHaveBeenCalledTimes(4);
  });

  it('starts from the seed, appends what follows in order, and starts over after a gap or a new recording', async () => {
    seeds = [
      { stream: 1, header: b64('H1'), fragments: [{ seq: 1, data: b64('K1') }, { seq: 2, data: b64('D2') }] },
      { stream: 1, header: b64('H1'), fragments: [{ seq: 5, data: b64('K5') }] },
      { stream: 2, header: b64('H2'), fragments: [] },
    ];
    const { unmount } = render(<DisplayVideo taskId="t1" muted />);
    await waitFor(() => expect(sources).toHaveLength(1));
    sources[0].open();
    await flush();
    expect(appended).toEqual(['H1', 'K1', 'D2']);

    video(1, 3, 'D3');
    video(1, 3, 'D3'); // already taken
    video(1, 2, 'D2');
    emit('task:display_video', { taskId: 't2', stream: 1, seq: 4, data: b64('other'), keyframe: false });
    await flush();
    expect(appended).toEqual(['H1', 'K1', 'D2', 'D3']);

    // Number 4 went missing: the feed reads the stream again and the player
    // starts over from it.
    video(1, 5, 'K5', true);
    await flush();
    expect(taskDisplayVideo).toHaveBeenCalledTimes(2);
    sources[1].open();
    await flush();
    expect(appended.slice(4)).toEqual(['H1', 'K5']);

    // A new recording: read again, and with no keyframe yet the player has
    // only the init segment until the first one arrives.
    video(2, 1, 'K1b', true);
    await flush();
    expect(taskDisplayVideo).toHaveBeenCalledTimes(3);
    sources[2].open();
    await flush();
    expect(appended.slice(6)).toEqual(['H2']);
    video(2, 2, 'D2b');
    await flush();
    expect(appended.slice(6)).toEqual(['H2']);
    video(2, 3, 'K3b', true);
    await flush();
    sources[3].open();
    await flush();
    expect(appended.slice(7)).toEqual(['H2', 'K3b']);
    unmount();
  });

  it('reads the stream again when a fragment arrives before it had the init segment', async () => {
    // Read as the recording started, before ffmpeg had written anything.
    seeds = [
      { stream: 3, header: null, fragments: [] },
      { stream: 3, header: b64('H3'), fragments: [{ seq: 1, data: b64('K1') }] },
    ];
    const { unmount } = render(<DisplayVideo taskId="t1" muted />);
    await flush();
    expect(sources).toHaveLength(0);
    video(3, 1, 'K1', true);
    await flush();
    expect(taskDisplayVideo).toHaveBeenCalledTimes(2);
    sources[0].open();
    await flush();
    expect(appended).toEqual(['H3', 'K1']);
    unmount();
  });

  it('follows its muted prop', async () => {
    seeds = [{ stream: 0, header: null, fragments: [] }];
    const { container, rerender } = render(<DisplayVideo taskId="t1" muted />);
    const el = container.querySelector('video')!;
    expect(el.muted).toBe(true);
    rerender(<DisplayVideo taskId="t1" muted={false} />);
    expect(el.muted).toBe(false);
    await flush();
  });
});
