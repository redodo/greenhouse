import React, { useEffect, useRef, useState } from 'react';
import * as AsciinemaPlayer from 'asciinema-player';
import './vendor/asciinema-player.css';

// The player for a **terminal recording** attachment (mcp-contract.md §7): the
// agent recorded a session with `asciinema rec`, the orchestrator copied the
// `.cast` out of the container into `attachment://cast/<uuid>.cast`, and this
// replays it where it was written in the conversation — one player per reference,
// the same way a clip is a `<video>` where it was written (markdown.tsx).
//
// It is a *replay*, not a video: the file holds the session's own output, so the
// bytes run through a terminal emulator and land as text you can read at any
// zoom and select with the mouse.
//
// **asciinema-player** does that here, which is the same project as the recorder
// on the other end: it owns the asciicast format (both versions, the per-event
// timings, the header's `idle_time_limit`), the transport controls and the
// poster, so what this component does is hand it the bytes and the look. Its VT
// is compiled to WebAssembly, which the renderer's CSP allows with
// `'wasm-unsafe-eval'` (src/renderer/index.html, and WIDGET_CSP for the widget
// frame) — an allowance for WASM compilation alone, where a JS `eval` stays
// refused.

// The frame shown at rest: `npt:` past the end of any demo-length recording,
// which the player clamps to its last frame. That way a request's conversation
// shows what the session achieved before anyone presses play (and a screenshot
// of the review shows it too).
const POSTER_AT_THE_END = 'npt:9:59:59';
// Our own palette, declared in styles.css as `.asciinema-theme-greenhouse`.
const THEME = 'greenhouse';

// The row height a terminal would give this font, as a multiple of the font
// size: the font's own ascent plus descent, which is what `line-height: normal`
// resolves to. A recording was composed for a terminal, whose cells are exactly
// that tall, so a program that draws with block characters expects its rows to
// touch and a program that prints text expects every glyph to fit. The player's
// own default (1.33) opens gaps between the block rows, and a flat 1 is shorter
// than most monospace fonts' glyph box, which the player clips each row to, so
// descenders would be cut off. Undefined, for the player's default, where
// nothing can be measured (a document with no layout).
function naturalLineHeight(host: HTMLElement): number | undefined {
  const probe = document.createElement('span');
  probe.textContent = 'M';
  probe.style.cssText = 'position:absolute;visibility:hidden;line-height:normal;font-size:100px;font-family:inherit';
  host.appendChild(probe);
  const ratio = probe.getBoundingClientRect().height / 100;
  probe.remove();
  return ratio > 0 ? ratio : undefined;
}

export default function CastPlayer({
  url,
  label,
  readText,
}: {
  url: string;
  label?: string;
  // Injected only by the harnesses and tests; the app reads the store over IPC.
  readText?: (url: string) => Promise<string>;
}): React.ReactElement {
  const [cast, setCast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hostRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let live = true;
    const read = readText ?? ((u: string) => window.api.readAttachmentText(u));
    void read(url).then(
      (text) => {
        if (!live) return;
        if (!text || !text.trim()) setError('the recording is empty');
        else setCast(text);
      },
      (e: Error) => live && setError(e?.message || 'the recording could not be read'),
    );
    return () => {
      live = false;
    };
  }, [url, readText]);

  useEffect(() => {
    const host = hostRef.current;
    if (!cast || !host) return;
    let player: { dispose(): void } | null = null;
    try {
      player = AsciinemaPlayer.create(
        // The file's own bytes rather than a URL: the renderer already has them
        // from the attachment store, and a player fetching `attachment://`
        // itself would need that scheme in `connect-src`.
        { data: cast },
        host,
        {
          // Wide enough for the recording, however wide the conversation is: the
          // player scales its font to the width and the rows follow, and a pane
          // shorter than the result scrolls (see .md-cast-box in styles.css).
          fit: 'width',
          poster: POSTER_AT_THE_END,
          preload: true,
          // The bar stays put rather than appearing on hover: in a conversation
          // it is what says this block is a recording you can play.
          controls: true,
          theme: THEME,
          terminalFontFamily: getComputedStyle(host).fontFamily,
          terminalLineHeight: naturalLineHeight(host),
        },
      );
    } catch (e) {
      setError((e as Error)?.message || 'the recording could not be played');
    }
    return () => player?.dispose();
  }, [cast]);

  if (error) {
    return (
      <span className="md-cast md-cast-error">
        <span className="md-broken-img">⚠ {error}</span>
      </span>
    );
  }
  return (
    <span className="md-cast">
      <span className="md-cast-head">
        <span className="md-cast-name">{label || 'Terminal recording'}</span>
      </span>
      {/* Spans throughout, laid out as blocks by the stylesheet: a player sits
          inside a Markdown paragraph, where only inline elements belong. */}
      <span className="md-cast-box">
        <span className="md-cast-screen" ref={hostRef} />
      </span>
    </span>
  );
}

// A message is rendered as an HTML string (markdown.tsx), and a player is a
// React component, so a `.cast` reference becomes an empty placeholder element
// in that string and the player is portalled into it afterwards. These two find
// the placeholders and say what each should play: `castMounts` reads them out of
// a rendered message, `useCastMounts` keeps that list steady across re-renders
// so a playing recording isn't remounted. They live beside the player because
// the placeholder markdown.tsx writes and the attributes read here have to
// agree.
export const CAST_PLACEHOLDER = 'md-cast-mount';
export function castMounts(
  root: HTMLElement | null,
): { el: HTMLElement; url: string; label: string }[] {
  return Array.from(root?.querySelectorAll<HTMLElement>(`.${CAST_PLACEHOLDER}`) ?? [])
    .map((el) => ({ el, url: el.dataset.cast || '', label: el.dataset.castLabel || '' }))
    .filter((m) => !!m.url);
}

export function useCastMounts(
  root: React.RefObject<HTMLElement>,
  html: string,
): { el: HTMLElement; url: string; label: string }[] {
  const [mounts, setMounts] = useState<{ el: HTMLElement; url: string; label: string }[]>([]);
  useEffect(() => {
    const next = castMounts(root.current);
    // Same placeholders as last time (the common re-render) is not a state
    // change: replacing the array would remount every player mid-playback.
    setMounts((prev) =>
      prev.length === next.length && prev.every((p, i) => p.el === next[i].el) ? prev : next,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, root]);
  return mounts;
}
